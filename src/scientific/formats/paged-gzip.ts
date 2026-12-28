import { throwIfAborted } from '../../abort.ts'
import { ImageError, invalidInput, limitExceeded, truncatedInput } from '../../errors.ts'
import { portable } from '../../host-globals.ts'
import type { ImageLimits } from '../../limits.ts'
import { type ImageSource, readExactly } from '../../source.ts'
import { drainStream } from '../../stream-inflate.ts'

const maxArrayBytes = 0xffff_ffff
// Whole-file gzip has no tile index. Feed bounded compressed ranges to the
// inflater and retain fixed-size decoded pages for subsequent range reads.
// This avoids allocating a second copy of the entire file at either end.
export const openPagedGzip = async (
  source: ImageSource,
  limits: Readonly<ImageLimits>,
  signal?: AbortSignal,
  format: 'FITS' | 'ENVI' = 'FITS',
): Promise<ImageSource> => {
  throwIfAborted(signal)
  if (source.size > Math.min(maxArrayBytes, limits.maxInputBytes))
    throw limitExceeded(`${format} gzip exceeds maxInputBytes`)
  const options = signal === undefined ? {} : { signal }
  const maximum = Math.min(maxArrayBytes, limits.maxDecodedBytes)
  const pageSize = 256 * 1024
  const pages: Uint8Array[] = []
  let size = 0
  let offset = 0
  const write = (chunk: Uint8Array) => {
    if (size + chunk.length > maximum) throw limitExceeded(`${format} gzip exceeds maxDecodedBytes`)
    for (let i = 0; i < chunk.length; ) {
      const start = size % pageSize
      if (start === 0) pages.push(new Uint8Array(Math.min(maximum - size, pageSize)))
      const count = Math.min(pageSize - start, chunk.length - i)
      pages[pages.length - 1]?.set(chunk.subarray(i, i + count), start)
      i += count
      size += count
    }
  }
  const missing = (['DecompressionStream', 'ReadableStream'] as const).find(
    (name) => !globalThis[name],
  )
  if (missing) {
    // The fallback of a complete entry takes the whole compressed file.
    const data = await readExactly(source, 0, source.size, options)
    const label = `${format} gzip`
    await portable.inflate(missing, data, 'gzip', maximum, label, write, signal)
  } else {
    let readError: unknown
    const compressed = new ReadableStream<Uint8Array<ArrayBuffer>>({
      async pull(controller) {
        throwIfAborted(signal)
        if (offset === source.size) {
          controller.close()
          return
        }
        const count = Math.min(65536, source.size - offset)
        try {
          const data = await readExactly(source, offset, count, options)
          offset += count
          controller.enqueue(Uint8Array.from(data))
        } catch (error) {
          readError = error
          throw error
        }
      },
    })
    const inflater = new DecompressionStream('gzip')
    try {
      await drainStream(compressed.pipeThrough(inflater), write, signal)
    } catch (error) {
      throwIfAborted(signal)
      if (readError !== undefined) throw readError
      if (error instanceof ImageError) throw error
      throw invalidInput(`${format} gzip stream is invalid or truncated`)
    }
  }
  return {
    size,
    async read(start, length, request) {
      throwIfAborted(request?.signal)
      if (!Number.isSafeInteger(start) || start < 0 || !Number.isSafeInteger(length) || length < 0)
        throw invalidInput(`Invalid ${format} gzip read range`)
      const count = Math.max(0, Math.min(length, size - start))
      const page = pages[Math.floor(start / pageSize)]
      const local = start % pageSize
      if (page && local + count <= pageSize) return page.subarray(local, local + count)
      const result = new Uint8Array(count)
      for (let i = 0; i < count; ) {
        const pos = start + i
        const from = pos % pageSize
        const bytes = Math.min(pageSize - from, count - i)
        const part = pages[Math.floor(pos / pageSize)]
        if (!part) throw truncatedInput(`Missing ${format} gzip page`)
        result.set(part.subarray(from, from + bytes), i)
        i += bytes
      }
      return result
    },
  }
}
