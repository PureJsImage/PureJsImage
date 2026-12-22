import { crc32, deflateSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { pngCodec } from '../src/codecs/png.ts'
import { defaultImageLimits } from '../src/limits.ts'
import type { ImageSource } from '../src/source.ts'
import { Image } from './image-library.ts'

const chunk = (type: string, data: Uint8Array = new Uint8Array()): Buffer => {
  const output = Buffer.alloc(12 + data.length)
  output.writeUInt32BE(data.length)
  output.write(type, 4, 'latin1')
  output.set(data, 8)
  output.writeUInt32BE(crc32(output.subarray(4, 8 + data.length)), 8 + data.length)
  return output
}

const start = (width: number, height: number): Buffer => {
  const header = Buffer.from([0, 0, 0, 0, 0, 0, 0, 0, 8, 2, 0, 0, 0])
  header.writeUInt32BE(width)
  header.writeUInt32BE(height, 4)
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header)])
}

// Noise does not compress, so the image data is as long as the pixels.
const noise = (width: number, height: number): { pixels: Buffer; data: Buffer } => {
  const pixels = Buffer.alloc(width * height * 3)
  const rows = Buffer.alloc((width * 3 + 1) * height)
  let state = 1
  for (let index = 0; index < pixels.length; index += 1) {
    state = Math.imul(state, 1_103_515_245) + 12_345
    pixels[index] = state >>> 16
  }
  for (let y = 0; y < height; y += 1)
    rows.set(pixels.subarray(y * width * 3, (y + 1) * width * 3), y * (width * 3 + 1) + 1)
  return { pixels, data: deflateSync(rows, { level: 1 }) }
}

const split = (data: Uint8Array, count: number): Buffer[] => {
  const parts: Buffer[] = []
  for (let index = 0; index < count; index += 1) {
    const from = Math.floor((index * data.length) / count)
    parts.push(chunk('IDAT', data.subarray(from, Math.floor(((index + 1) * data.length) / count))))
  }
  return parts
}

const countingSource = (bytes: Uint8Array) => {
  const count = { reads: 0, bytes: 0 }
  const source: ImageSource = {
    size: bytes.length,
    async read(offset, length) {
      const data = bytes.subarray(offset, offset + length)
      count.reads += 1
      count.bytes += data.length
      return data
    },
  }
  return { source, count }
}

const openDecoder = async (source: ImageSource) => {
  if (!pngCodec.createDecoder) throw new Error('Missing PNG decoder')
  return pngCodec.createDecoder(source, defaultImageLimits)
}

const decode = async (source: ImageSource): Promise<Buffer> => {
  const blocks: Uint8Array[] = []
  for await (const block of (await openDecoder(source)).decode())
    blocks.push(block.data.slice(0, block.height * block.stride))
  return Buffer.concat(blocks)
}

describe('PNG files with many chunks', () => {
  it('decodes 10,992 IDAT chunks', async () => {
    const { pixels, data } = noise(1024, 916)
    const input = Buffer.concat([start(1024, 916), ...split(data, 10_992), chunk('IEND')])
    const image = await Image.open(input)
    expect(await image.metadata()).toMatchObject({ width: 1024, height: 916 })
    expect((await decode(countingSource(input).source)).equals(pixels)).toBe(true)
  })

  it('accepts one small IDAT chunk for each row of a tall image', async () => {
    // The blank rows compress to a few bytes, so most of the 12,000 chunks are empty.
    const data = deflateSync(Buffer.alloc(4 * 12_000))
    const parts = [...split(data, 12_000), chunk('IEND')]
    const { source } = countingSource(Buffer.concat([start(1, 12_000), ...parts]))
    expect((await decode(source)).equals(Buffer.alloc(3 * 12_000))).toBe(true)
  })

  it.each([
    ['empty IDAT', chunk('IDAT'), 'LIMIT_EXCEEDED'],
    // An empty stored block is valid deflate data that never produces a pixel.
    ['5-byte IDAT', chunk('IDAT', Uint8Array.of(0, 0, 0, 255, 255)), 'LIMIT_EXCEEDED'],
    ['text', chunk('tEXt', Buffer.from('key\0value')), 'INVALID_INPUT'],
  ])('stops early in a flood of %s chunks', async (_name, piece, code) => {
    const data = deflateSync(Uint8Array.of(0, 1, 2, 3))
    const input = Buffer.concat([
      start(1, 1),
      chunk('IDAT', data.subarray(0, 2)),
      Buffer.alloc(piece.length * 400_000, piece),
      chunk('IDAT', data.subarray(2)),
      chunk('IEND'),
    ])
    const { source, count } = countingSource(input)
    await expect(decode(source)).rejects.toMatchObject({ code })
    expect(count.bytes).toBeLessThan(1024 * 1024)
  })
})
