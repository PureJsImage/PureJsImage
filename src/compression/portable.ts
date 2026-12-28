import { ImageError, invalidInput } from '../errors.ts'
import { portable } from '../host-globals.ts'
import type { DeflateEncoder } from '../runtime.ts'
import { drainStream } from '../stream-inflate.ts'

// A host may supply DecompressionStream without Blob. Keep its decompressor in that case.
const inflate: typeof portable.inflate = async (
  missing,
  encoded,
  format,
  maximum,
  label,
  write,
  signal,
) => {
  if (missing === 'DecompressionStream')
    return (await import('./inflate.ts')).inflateBuffer(
      encoded,
      format,
      maximum,
      label,
      write,
      signal,
    )
  try {
    const stream = new DecompressionStream(format)
    const writer = stream.writable.getWriter()
    const bytes = Uint8Array.from(encoded)
    const feed = async () => {
      for (let i = 0; i < bytes.length; i += 65536) await writer.write(bytes.subarray(i, i + 65536))
      await writer.close()
    }
    await Promise.all([drainStream(stream.readable, write, signal), feed()])
  } catch (error) {
    signal?.throwIfAborted()
    if (error instanceof ImageError || error instanceof RangeError) throw error
    throw invalidInput(`${label} stream is invalid`)
  }
}

async function* png(input: AsyncIterable<Uint8Array>, maximum: number) {
  const { inflateChunks } = await import('./inflate.ts')
  yield* inflateChunks(input, 'deflate', maximum, 'PNG')
}

function deflate(onData: (chunk: Uint8Array) => Promise<void>): DeflateEncoder {
  const ready = import('./deflate-stream.ts').then((m) => m.createDeflateEncoder(onData))
  return {
    write: async (data) => (await ready).write(data),
    finish: async () => (await ready).finish(),
    abort: async (reason) => (await ready).abort(reason),
  }
}

// Call in a module that supplies an entry's exports. Bundlers can drop a side-effect import.
export function enableCompression() {
  portable.inflate = inflate
  portable.png = png
  portable.deflate = deflate
}
