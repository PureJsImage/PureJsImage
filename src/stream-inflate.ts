import { throwIfAborted, waitForPromise } from './abort.ts'
import { ImageError, invalidInput, limitExceeded } from './errors.ts'
import { cancelReader } from './stream-cancel.ts'

export function missingStream(missing: string): never {
  throw new ImageError('UNSUPPORTED_OPERATION', `Provide ${missing}.`, { details: { missing } })
}

export const portable: {
  inflate: (
    missing: 'Blob' | 'DecompressionStream',
    ...args: Parameters<typeof import('./compression/inflate.ts').inflateBuffer>
  ) => Promise<void>
  png?: (input: AsyncIterable<Uint8Array>, maximum: number) => AsyncIterable<Uint8Array>
  deflate?: (onData: (chunk: Uint8Array) => Promise<void>) => import('./runtime.ts').DeflateEncoder
} = { inflate: missingStream }

/** Pass every chunk to `write`, like `pipeTo()`, but stop safely after an error or an abort. */
export const drainStream = async (
  stream: ReadableStream<Uint8Array>,
  write: (chunk: Uint8Array) => void | Promise<void>,
  signal?: AbortSignal,
): Promise<void> => {
  const reader = stream.getReader()
  try {
    for (;;) {
      const next = await waitForPromise(reader.read(), signal)
      if (next.done) return
      await write(next.value)
    }
  } catch (error) {
    await cancelReader(reader, error)
    throw error
  }
}

/**
 * Decompress data that is already in memory, up to `maximum` bytes. With the `expected` size of the
 * output, valid data needs no second copy.
 */
export const inflateBytes = async (
  encoded: Uint8Array,
  format: CompressionFormat,
  maximum: number,
  label: string,
  signal?: AbortSignal,
  expected = 0,
): Promise<Uint8Array<ArrayBuffer>> => {
  throwIfAborted(signal)
  const check = (n: number) => {
    if (n > maximum) throw limitExceeded(`${label} output exceeds ${maximum} bytes`)
  }
  check(expected)
  const known = new Uint8Array(expected)
  const extra: Uint8Array[] = []
  let filled = 0
  let length = 0
  const write = (chunk: Uint8Array) => {
    length += chunk.length
    check(length)
    if (length > expected) extra.push(chunk)
    else {
      known.set(chunk, filled)
      filled = length
    }
  }
  const missing =
    typeof DecompressionStream !== 'function'
      ? 'DecompressionStream'
      : typeof Blob !== 'function'
        ? 'Blob'
        : undefined
  if (missing) {
    await portable.inflate(missing, encoded, format, maximum, label, write, signal)
  } else {
    try {
      await drainStream(
        new Blob([Uint8Array.from(encoded)]).stream().pipeThrough(new DecompressionStream(format)),
        write,
        signal,
      )
    } catch (error) {
      throwIfAborted(signal)
      if (error instanceof RangeError) throw error
      throw error instanceof ImageError ? error : invalidInput(`${label} stream is invalid`)
    }
  }
  if (length === expected) return known
  const output = new Uint8Array(length)
  output.set(known.subarray(0, filled))
  for (const chunk of extra) {
    output.set(chunk, filled)
    filled += chunk.length
  }
  return output
}
