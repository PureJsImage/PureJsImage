import { deflateSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { inspectJpegXlStructure } from '../src/codec-entries/jpegxl.ts'
import { crc32 } from '../src/codecs/crc32.ts'
import { ImageError } from '../src/errors.ts'
import type { ImageSource } from '../src/index.ts'
import {
  canvasLimits,
  defaultImageLimits,
  resolveLimits,
  validateImageDimensions,
} from '../src/limits.ts'
import { Image } from './image-library.ts'

const pngSignature = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10)

const pngChunk = (type: string, payload: Uint8Array): Buffer => {
  const encodedType = Buffer.from(type, 'ascii')
  const length = Buffer.alloc(4)
  length.writeUInt32BE(payload.byteLength)
  const checksum = Buffer.alloc(4)
  checksum.writeUInt32BE(crc32(encodedType, payload))
  return Buffer.concat([length, encodedType, payload, checksum])
}

const pngHeader = (width: number, height: number): Buffer => {
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  header.set([8, 6, 0, 0, 0], 8)
  return Buffer.concat([pngSignature, pngChunk('IHDR', header)])
}

class SparsePngSource implements ImageSource {
  readonly size: number
  readonly #prefix: Uint8Array
  reads = 0

  constructor(idatBytes: number) {
    const idatHeader = Buffer.alloc(8)
    idatHeader.writeUInt32BE(idatBytes)
    idatHeader.write('IDAT', 4, 'ascii')
    this.#prefix = Buffer.concat([pngHeader(1, 1), idatHeader])
    this.size = this.#prefix.byteLength + idatBytes + 4 + 12
  }

  async read(offset: number, length: number): Promise<Uint8Array> {
    this.reads += 1
    const available = offset >= this.size ? 0 : Math.min(length, this.size - offset)
    const output = new Uint8Array(available)
    if (offset < this.#prefix.byteLength) {
      output.set(
        this.#prefix.subarray(offset, Math.min(this.#prefix.byteLength, offset + available)),
      )
    }
    return output
  }
}

const streamingPngBomb = (): Buffer => {
  const inflated = new Uint8Array(4 * 1_024 * 1_024)
  return Buffer.concat([
    pngHeader(1, 1),
    pngChunk('IDAT', deflateSync(inflated)),
    pngChunk('IEND', new Uint8Array()),
  ])
}

const expandingGif = (): Uint8Array =>
  Uint8Array.of(
    0x47,
    0x49,
    0x46,
    0x38,
    0x39,
    0x61,
    1,
    0,
    1,
    0,
    0x80,
    0,
    0,
    0,
    0,
    0,
    0xff,
    0xff,
    0xff,
    0x2c,
    0,
    0,
    0,
    0,
    1,
    0,
    1,
    0,
    0,
    2,
    2,
    0x04,
    0x0a,
    0,
    0x3b,
  )

describe('decompression bomb limits', () => {
  it.each([
    ['maxWidth', 'pixels', 3],
    ['maxHeight', 'pixels', 2],
    ['maxFrames', 'frames', 5],
    ['maxPixels', 'pixels', 6],
    ['maxDecodedBytes', 'bytes', 24],
  ] as const)('reports the exact %s boundary', (limit, unit, required) => {
    const check = (allowed: number) =>
      validateImageDimensions(3, 2, 5, { ...defaultImageLimits, [limit]: allowed })
    expect(() => check(required)).not.toThrow()
    expect(() => check(required - 1)).toThrow(
      expect.objectContaining({
        code: 'LIMIT_EXCEEDED',
        details: { stage: 'decode', limit, unit, allowed: required - 1, required },
      }),
    )
  })

  it('reports a used up budget of an inner step as an exceeded limit', () => {
    for (const maxDecodedBytes of [0, -5])
      expect(() =>
        validateImageDimensions(3, 2, 1, { ...defaultImageLimits, maxDecodedBytes }),
      ).toThrow(expect.objectContaining({ code: 'LIMIT_EXCEEDED' }))
  })

  it('rejects a missing pixel limit on a direct call', () => {
    const limits = { ...defaultImageLimits }
    Reflect.deleteProperty(limits, 'maxPixels')
    expect(() => validateImageDimensions(3, 2, 1, limits)).toThrow(
      'maxPixels must be a positive safe integer',
    )
  })

  it('keeps an unsafe pixel count exact in the message and out of JSON numbers', () => {
    const check = () =>
      validateImageDimensions(100000001, 100000001, 1, {
        ...defaultImageLimits,
        maxWidth: 100000001,
        maxHeight: 100000001,
      })
    expect(check).toThrow(
      expect.objectContaining({
        message: expect.stringContaining('10000000200000001'),
        details: {
          stage: 'decode',
          limit: 'maxPixels',
          unit: 'pixels',
          allowed: defaultImageLimits.maxPixels,
        },
      }),
    )
  })

  it('accepts a large image source without reading its payload and honors a lower byte limit', async () => {
    const source = new SparsePngSource(144_000_000)
    await expect(
      Image.open(source, { limits: { maxInputBytes: 128 * 1024 * 1024 } }),
    ).rejects.toMatchObject({
      code: 'LIMIT_EXCEEDED',
      details: {
        stage: 'open',
        limit: 'maxInputBytes',
        allowed: 128 * 1024 * 1024,
        required: source.size,
        unit: 'bytes',
      },
    })
    expect(source.reads).toBe(0)
    await Image.open(source)
    expect(source.reads).toBe(1)

    const prefix = new Uint8Array(256 * 1024)
    prefix.set([0xff, 0x0a])
    const raw = {
      size: source.size,
      async read(offset: number, length: number) {
        return prefix.subarray(offset, offset + length)
      },
    }
    expect((await inspectJpegXlStructure(raw)).codestreamBytes).toBe(raw.size)
    await expect(
      inspectJpegXlStructure(raw, { jpegXlLimits: { maxCodestreamBytes: raw.size - 1 } }),
    ).rejects.toThrow('maxCodestreamBytes')
  })

  it('rejects a virtual 1x1 PNG with a 500 MiB IDAT before reading it', async () => {
    const source = new SparsePngSource(500 * 1_024 * 1_024)

    await expect(Image.open(source)).rejects.toMatchObject({
      code: 'LIMIT_EXCEEDED',
      message: expect.stringContaining('maxInputBytes'),
    })
    expect(source.reads).toBe(0)
  })

  it('enforces maxDecodedBytes against streamed PNG expansion', async () => {
    const image = await Image.open(streamingPngBomb(), { limits: { maxDecodedBytes: 1_024 } })

    await expect(image.png().toBuffer()).rejects.toMatchObject({
      code: 'LIMIT_EXCEEDED',
      message: expect.stringContaining('maxDecodedBytes'),
    })
  })

  it('stops GIF LZW expansion at the declared pixel count', async () => {
    await expect((await Image.open(expandingGif())).png().toBuffer()).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      message: expect.stringContaining('too many pixels'),
    })
  })
})

it('names the canvas limit of the caller and still keeps a tighter limit of a decoder', () => {
  const canvas = { maxPixels: 100, maxWorkingBytes: 200 }
  const limits = resolveLimits({ maxPixels: 50, maxDecodedBytes: 200, [canvasLimits]: canvas })
  const problem = (width: number, given = limits) => {
    try {
      validateImageDimensions(width, 1, 1, given)
    } catch (error) {
      if (error instanceof ImageError) return error.details
      throw error
    }
  }
  expect(problem(50)).toBeUndefined()
  expect(problem(51)).toMatchObject({ limit: 'maxWorkingBytes', allowed: 200, required: 204 })
  expect(problem(101)).toMatchObject({ limit: 'maxPixels', allowed: 100 })
  expect(problem(11, { ...limits, maxPixels: 10 })).toMatchObject({
    limit: 'maxPixels',
    allowed: 10,
  })
  expect(problem(11, resolveLimits({ ...limits, maxDecodedBytes: 40 }))).toMatchObject({
    limit: 'maxDecodedBytes',
    allowed: 40,
  })
})
