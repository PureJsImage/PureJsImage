import { ImageError, invalidInput, limitExceeded } from '../errors.ts'
import { cancelReader } from '../stream-cancel.ts'
import { missingStream, portable } from '../stream-inflate.ts'

export const inflateWebPng = async function* (
  compressed: AsyncIterable<Uint8Array<ArrayBuffer>>,
  maximumDecodedBytes: number,
): AsyncGenerator<Uint8Array> {
  if (typeof DecompressionStream !== 'function') {
    if (!portable.png) missingStream('DecompressionStream')
    return yield* portable.png(compressed, maximumDecodedBytes)
  }
  const decompressor = new DecompressionStream('deflate')
  const writer = decompressor.writable.getWriter()
  const reader = decompressor.readable.getReader()
  let feedError: unknown
  let open = true
  const feeding = (async () => {
    try {
      for await (const chunk of compressed) {
        await writer.write(chunk)
        // Do not fetch more of the file when the caller already stopped.
        if (!open) return
      }
      await writer.close()
    } catch (error) {
      feedError = error
      // The stored feed error is reported after the readable side settles.
      await writer.abort(error).catch(() => undefined)
    }
  })()
  let readError: unknown
  let left = maximumDecodedBytes
  try {
    for (;;) {
      const next = await reader.read()
      if (next.done) {
        open = false
        break
      }
      left -= next.value.length
      if (left < 0)
        throw limitExceeded(`PNG decompressed data exceeds maxDecodedBytes ${maximumDecodedBytes}`)
      yield next.value
    }
  } catch (error) {
    readError = error
  } finally {
    if (open) {
      open = false
      await cancelReader(reader, readError)
    }
    // Do not release the lock of the reader. Safari can freeze in that call, and nobody else reads.
    await feeding
  }
  const error = readError instanceof ImageError ? readError : (feedError ?? readError)
  if (error instanceof ImageError) throw error
  if (error !== undefined) throw invalidInput('PNG image data could not be decompressed')
}
