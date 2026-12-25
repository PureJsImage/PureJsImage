import { throwIfAborted } from './abort.ts'
import { ImageError, invalidInput, limitExceeded, unsupportedOperation } from './errors.ts'

/**
 * Wait until a compression stream has handed over the output it still holds.
 * Node throws an error that nobody can catch, and stops the process, when such a stream is
 * cancelled right after a read.
 */
export const outputSettled = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

/** Stop reading early. The error that made the caller stop is the one to report, so none is thrown. */
export const cancelReader = async (
  reader: { cancel(reason?: unknown): Promise<void> } | undefined,
  reason?: unknown,
): Promise<void> => {
  await outputSettled()
  await reader?.cancel(reason).catch(() => undefined)
}

/** Pass every chunk to `write`, like `pipeTo()`, but stop safely after an error or an abort. */
export const drainStream = async (
  stream: ReadableStream<Uint8Array>,
  write: (chunk: Uint8Array) => void | Promise<void>,
  signal?: AbortSignal,
): Promise<void> => {
  const reader = stream.getReader()
  try {
    for (;;) {
      const next = await reader.read()
      throwIfAborted(signal)
      if (next.done) return
      await write(next.value)
    }
  } catch (error) {
    await cancelReader(reader, error)
    throw error
  }
}

/** Decompress data that is already in memory, up to `maximum` bytes. */
export const inflateBytes = async (
  encoded: Uint8Array,
  format: CompressionFormat,
  maximum: number,
  label: string,
  signal?: AbortSignal,
): Promise<Uint8Array<ArrayBuffer>> => {
  if (typeof DecompressionStream !== 'function')
    throw unsupportedOperation(`${label} requires DecompressionStream`)
  const chunks: BlobPart[] = []
  let left = maximum
  try {
    await drainStream(
      new Blob([Uint8Array.from(encoded)]).stream().pipeThrough(new DecompressionStream(format)),
      (chunk) => {
        left -= chunk.length
        if (left < 0) throw limitExceeded(`${label} output exceeds ${maximum} bytes`)
        chunks.push(chunk as BlobPart)
      },
      signal,
    )
  } catch (error) {
    throwIfAborted(signal)
    throw error instanceof ImageError ? error : invalidInput(`${label} stream is invalid`)
  }
  return new Uint8Array(await new Blob(chunks).arrayBuffer())
}
