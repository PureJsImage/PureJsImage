import { crc32 } from '../codecs/crc32.ts'
import type { Gray } from './marks.ts'

/** Bytes that go to the compression at once. */
const bandBytes = 2 ** 18

/**
 * One gray byte for each pixel as a PNG file. The PNG codec has much more, and an app that passes no
 * function would load a part of it.
 */
export const grayPng = (gray: Gray) => pagePng(gray, 1)

/** The same rows in color for sheets of marked words. */
export async function pagePng({ data, width, height }: Gray, channels: 1 | 3): Promise<Uint8Array> {
  const header = new Uint8Array(13)
  const view = new DataView(header.buffer)
  view.setUint32(0, width)
  view.setUint32(4, height)
  // Eight bits per channel.
  header[8] = 8
  header[9] = channels === 3 ? 2 : 0
  const pixels = await packed(data, width * channels, height)
  const parts = [
    Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10),
    ...chunk('IHDR', header),
    ...chunk('IDAT', pixels),
    ...chunk('IEND', new Uint8Array()),
  ]
  const file = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0))
  let at = 0
  for (const part of parts) {
    file.set(part, at)
    at += part.length
  }
  return file
}

function chunk(name: string, data: Uint8Array) {
  const head = new Uint8Array(8)
  const sum = new Uint8Array(4)
  new DataView(head.buffer).setUint32(0, data.length)
  for (let i = 0; i < 4; i++) head[4 + i] = name.charCodeAt(i)
  new DataView(sum.buffer).setUint32(0, crc32(head.subarray(4), data))
  return [head, data, sum]
}

/** Every row starts with a byte that names its filter. Zero is no filter, which suits printed pages. */
function rows(data: Uint8Array, width: number, from: number, to: number) {
  const band = new Uint8Array((to - from) * (width + 1))
  for (let y = from; y < to; y++)
    band.set(data.subarray(y * width, (y + 1) * width), (y - from) * (width + 1) + 1)
  return band
}

async function packed(data: Uint8Array, width: number, height: number): Promise<Uint8Array> {
  if (typeof CompressionStream !== 'function')
    return (await import('../compression/deflate.ts')).zlibDeflate(rows(data, width, 0, height))
  const step = Math.ceil(bandBytes / (width + 1))
  let y = 0
  const bands = new ReadableStream<Uint8Array<ArrayBuffer>>({
    pull(stream) {
      if (y >= height) return stream.close()
      stream.enqueue(rows(data, width, y, Math.min(height, y + step)))
      y += step
    },
  })
  const file = new Response(bands.pipeThrough(new CompressionStream('deflate')))
  return new Uint8Array(await file.arrayBuffer())
}
