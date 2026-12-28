import { throwIfAborted } from '../../abort.ts'
import { missingGlobal, portable } from '../../host-globals.ts'
import { drainStream } from '../../stream-inflate.ts'

/**
 * The first `length` decoded bytes of a gzip file, or all of a shorter one. `input` can end in the
 * middle of the stream. Nothing when the data is damaged before that.
 */
export async function gzipPrefix(input: Uint8Array, length: number, signal?: AbortSignal) {
  throwIfAborted(signal)
  const output = new Uint8Array(length)
  let filled = 0
  const write = (chunk: Uint8Array) => {
    const part = chunk.subarray(0, length - filled)
    output.set(part, filled)
    filled += part.length
    // This stops the stream.
    if (filled === length) throw new Error()
  }
  const missing =
    typeof DecompressionStream !== 'function'
      ? 'DecompressionStream'
      : typeof Blob !== 'function'
        ? 'Blob'
        : undefined
  try {
    if (missing) await portable.inflate(missing, input, 'gzip', 2 ** 31, 'Gzip', write, signal)
    else
      await drainStream(
        new Blob([Uint8Array.from(input)]).stream().pipeThrough(new DecompressionStream('gzip')),
        write,
        signal,
      )
  } catch {
    throwIfAborted(signal)
    if (filled < length) {
      // A fallback can lose the bytes before a cut. Only the host can tell if the file is damaged.
      if (missing) missingGlobal(missing)
      return
    }
  }
  return output.subarray(0, filled)
}
