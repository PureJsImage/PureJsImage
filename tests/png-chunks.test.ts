import { crc32, deflateSync } from 'node:zlib'
import { describe, expect, it, vi } from 'vitest'
import { openImage } from '../src/blocks/node.ts'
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
  it('names the PNG header read limit', async () => {
    const data = deflateSync(Uint8Array.of(0, 1, 2, 3))
    const ancillary = chunk('tEXt', Buffer.from('key\0value'))
    const header = Buffer.concat([
      start(1, 1),
      Buffer.alloc(11000 * ancillary.length, ancillary),
      chunk('IDAT', data),
      chunk('IEND'),
    ])
    await expect(openImage(header).pixels()).rejects.toThrow(/PNG.*maxMetadataReads/u)
  })

  it('gives the fixed chunk count instead of a memory limit', async () => {
    const data = deflateSync(Uint8Array.of(0, 1, 2, 3))
    const many = Buffer.concat([start(1, 1), ...split(data, 16000), chunk('IEND')])
    await expect(openImage(many).pixels()).rejects.toThrow(
      /^(?!.*maxWorkingBytes).*PNG.*10,000.*256/u,
    )
  })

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

describe('PNG source reads', () => {
  it('feeds a compact picture to the web inflater in small writes', async () => {
    const rows = Buffer.alloc(4201 * 1000)
    const data = deflateSync(rows, { level: 1 })
    expect(data.length).toBeGreaterThan(8192)
    const input = Buffer.concat([start(1400, 1000), chunk('IDAT', data), chunk('IEND')])
    const writes = vi.spyOn(WritableStreamDefaultWriter.prototype, 'write')
    try {
      const pixels = await decode(countingSource(input).source)
      expect(pixels.equals(Buffer.alloc(4200 * 1000))).toBe(true)
      expect(writes.mock.calls.length).toBeGreaterThan(1)
      for (const [part] of writes.mock.calls) {
        if (!(part instanceof Uint8Array)) throw new Error('Expected a compressed byte array')
        expect(part.length).toBeLessThanOrEqual(8192)
      }
    } finally {
      writes.mockRestore()
    }
  })

  it('opens a still PNG at its first IDAT chunk and reads the image data once', async () => {
    const { pixels, data } = noise(1024, 916)
    const input = Buffer.concat([
      start(1024, 916),
      ...split(data, Math.ceil(data.length / 8192)),
      chunk('IEND'),
    ])
    const { source, count } = countingSource(input)
    const decoder = await openDecoder(source)
    expect(count.reads).toBeLessThanOrEqual(2)

    const blocks: Uint8Array[] = []
    for await (const block of decoder.decode())
      blocks.push(block.data.slice(0, block.height * block.stride))
    expect(Buffer.concat(blocks).equals(pixels)).toBe(true)
    expect(count.reads).toBeLessThanOrEqual(2 + Math.ceil(input.length / 262_144))
    expect(count.bytes).toBeLessThan(input.length + 1024)
  })

  it('reads chunk headers and checksums at every position around the end of a window', async () => {
    const { pixels, data } = noise(300, 320)
    const pieces = split(data, Math.ceil(data.length / 4096))
    const before = Buffer.concat(pieces.slice(0, 63))
    for (let shift = -13; shift <= 13; shift += 1) {
      // Pad so that the header of chunk 64 starts `shift` bytes after the first 256 KiB.
      const padding = 262_144 + shift - before.length - 33 - 12
      const input = Buffer.concat([
        start(300, 320),
        chunk('tEXt', Buffer.alloc(padding, 'a')),
        ...pieces,
        chunk('IEND'),
      ])
      // This source reuses one buffer, so a view is valid only until the next read.
      const reused = Buffer.alloc(300_000)
      const decoded = await decode({
        size: input.length,
        async read(offset, length) {
          reused.fill(0)
          return reused.subarray(0, input.copy(reused, 0, offset, offset + length))
        },
      })
      expect(decoded.equals(pixels), `shift ${shift}`).toBe(true)
    }
  })

  it('still checks the chunks after the image data', async () => {
    const data = chunk('IDAT', deflateSync(Uint8Array.of(0, 1, 2, 3)))
    const exif = chunk('eXIf', Buffer.from('MM\0*\0\0\0\b\0\0\0\0\0\0', 'latin1'))
    const file = (...parts: Buffer[]) => countingSource(Buffer.concat([start(1, 1), ...parts]))
    await expect(decode(file(data).source)).rejects.toMatchObject({ code: 'TRUNCATED_INPUT' })
    for (const parts of [
      [exif, data, exif, chunk('IEND')],
      [data, chunk('gAMA', Uint8Array.of(0, 0, 177, 143)), chunk('IEND')],
      [data, chunk('ABCD'), chunk('IEND')],
      [data, chunk('fcTL', Buffer.alloc(26)), chunk('IEND')],
      [data, chunk('IEND', Uint8Array.of(1))],
    ])
      await expect(decode(file(...parts).source)).rejects.toMatchObject({ code: 'INVALID_INPUT' })

    const { source } = file(data, exif, chunk('IEND'))
    expect(await decode(source)).toEqual(Buffer.of(1, 2, 3))
    // EXIF data after the pixels is still found when it has to be kept.
    const kept = await pngCodec.preservedMetadata?.(source, defaultImageLimits)
    expect(kept?.exif).toEqual(new Uint8Array(exif.subarray(8, 22)))
  })

  it('keeps an APNG frame together when another chunk stands between its fdAT chunks', async () => {
    const number = (value: number) => {
      const bytes = Buffer.alloc(4)
      bytes.writeUInt32BE(value)
      return bytes
    }
    const control = (sequence: number) =>
      chunk(
        'fcTL',
        Buffer.concat([...[sequence, 1, 1, 0, 0].map(number), Buffer.from([0, 1, 0, 1, 0, 0])]),
      )
    const second = deflateSync(Uint8Array.of(0, 4, 5, 6))
    const input = Buffer.concat([
      start(1, 1),
      chunk('acTL', Buffer.concat([number(2), number(0)])),
      control(0),
      chunk('IDAT', deflateSync(Uint8Array.of(0, 1, 2, 3))),
      control(1),
      chunk('fdAT', Buffer.concat([number(2), second.subarray(0, 5)])),
      chunk('tEXt', Buffer.from('key\0value')),
      chunk('fdAT', Buffer.concat([number(3), second.subarray(5)])),
      chunk('IEND'),
    ])
    for (const [frame, pixel] of [
      [0, [1, 2, 3, 255]],
      [1, [4, 5, 6, 255]],
    ] as const) {
      const raw = await (await Image.open(input, { frame })).toRaw()
      expect([...raw.data]).toEqual(pixel)
    }
  })
})
