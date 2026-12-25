import { describe, expect, it } from 'vitest'
import { inverseJpegXlRct, iterateJpegXlFrameStructures } from '../src/codecs/jpegxl-decode.ts'
import { JpegXlEncoderMemory } from '../src/codecs/jpegxl-encoder-memory.ts'
import { type JpegXlSpline, readJpegXlFrameFeatures } from '../src/codecs/jpegxl-frame-features.ts'
import { writeDocumentPatchFeatures } from '../src/codecs/jpegxl-modular-encode.ts'
import { applyJpegXlSplines } from '../src/codecs/jpegxl-splines.ts'
import { decodeJpegXlLehmerPermutation } from '../src/codecs/jpegxl-vardct-jpeg.ts'
import { defaultImageLimits } from '../src/limits.ts'
import { MemorySource } from '../src/source.ts'
import { layeredCodestream } from './helpers/jpegxl-layers.ts'

const limitExceeded = expect.objectContaining({ code: 'LIMIT_EXCEEDED' })

const patchFeatures = (count: number, size: number) => {
  const memory = new JpegXlEncoderMemory(1_048_576)
  try {
    const placements = Array.from({ length: count }, () => ({
      x: 0,
      y: 0,
      width: size,
      height: size,
    }))
    const source = placements[0]
    if (!source) throw new Error('Missing patch')
    const encoded = writeDocumentPatchFeatures(
      new Uint8Array(1),
      [{ source, placements, atlasX: 0, atlasY: 0 }],
      memory,
    )
    return readJpegXlFrameFeatures(encoded, 0, 2, 512, 512, 0)
  } finally {
    memory.close()
  }
}

const coefficients = (first: number): number[] => {
  const values = new Array<number>(32).fill(0)
  values[0] = first
  return values
}

const drawSpline = (deltas: readonly (readonly [number, number])[], sigma: number) => {
  const planes = [0, 1, 2].map(() => new Float32Array(64 * 64))
  const spline: JpegXlSpline = {
    startingX: 8,
    startingY: 8,
    controlPointDeltas: deltas,
    colorDct: [coefficients(0), coefficients(20), coefficients(0)],
    sigmaDct: coefficients(sigma),
  }
  applyJpegXlSplines(planes, 64, 64, 64, new Array(40).fill(spline), 0, {
    colorFactor: 84,
    baseCorrelationX: 0,
    baseCorrelationB: 1,
  })
  return planes
}

const countFrames = async (codestream: Uint8Array): Promise<number> => {
  let frames = 0
  for await (const frame of iterateJpegXlFrameStructures(
    new MemorySource(codestream),
    defaultImageLimits,
    {},
    1_048_576,
  )) {
    expect(frame.frameWidth).toBe(1_024)
    frames += 1
  }
  return frames
}

describe('JPEG XL work limits', () => {
  it('bounds the total area of patches', () => {
    expect(patchFeatures(20, 512).patches).toHaveLength(20)
    expect(patchFeatures(16_000, 8).patches).toHaveLength(16_000)
    expect(() => patchFeatures(16_000, 512)).toThrowError(limitExceeded)
  })

  it('bounds the length and width of splines', () => {
    const drawn = drawSpline([[30, 20]], 4)
    expect(Math.max(...(drawn[1] ?? []))).toBeGreaterThan(0)
    expect(() => drawSpline([[8_000_000, 0]], 4)).toThrowError(limitExceeded)
    expect(() => drawSpline(new Array(200).fill([20, -20]), 3_000)).toThrowError(limitExceeded)
  })

  it('bounds hidden frames that hold almost no data', async () => {
    await expect(countFrames(layeredCodestream(4))).resolves.toBe(5)
    await expect(countFrames(layeredCodestream(60))).rejects.toEqual(limitExceeded)
  })

  it('decodes coefficient orders like removal from a list, in bounded time', () => {
    for (const length of [1, 2, 7, 64, 1_000]) {
      const code = Array.from({ length }, (_, index) => (index * 7_919) % (length - index))
      const remaining = Array.from({ length }, (_, index) => index)
      expect([...decodeJpegXlLehmerPermutation(code)]).toEqual(
        code.map((position) => remaining.splice(position, 1)[0]),
      )
    }
    expect(decodeJpegXlLehmerPermutation([])).toHaveLength(0)
    expect(() => decodeJpegXlLehmerPermutation([0, 2, 0])).toThrowError(
      expect.objectContaining({ code: 'INVALID_INPUT' }),
    )
  })

  it('reverses all 42 color transforms, including 32-bit overflow', () => {
    const samples = [
      [5, -7, 9],
      [-300, 41, 40_000],
      [2_147_483_647, 2_147_483_646, 2_147_483_645],
      [-2_147_483_648, 2_147_483_647, -3],
    ]
    const orders = [
      [0, 1, 2],
      [1, 2, 0],
      [2, 0, 1],
      [0, 2, 1],
      [1, 0, 2],
      [2, 1, 0],
    ]
    for (let type = 0; type < 42; type += 1) {
      const order = orders[Math.floor(type / 7)] ?? []
      const forward = samples.map((sample) => {
        const [a = 0, b = 0, c = 0] = order.map((channel) => sample[channel] ?? 0)
        const transform = type % 7
        if (transform === 6) {
          const orange = (a - c) | 0
          const base = (c + (orange >> 1)) | 0
          const green = (b - base) | 0
          return [(base + (green >> 1)) | 0, orange, green]
        }
        const mode = transform >> 1
        const second = mode === 1 ? b - a : mode === 2 ? b - (((a + c) | 0) >> 1) : b
        return [a, second, transform % 2 === 1 ? c - a : c]
      })
      const planes = [0, 1, 2].map((channel) =>
        Int32Array.from(forward, (sample) => sample[channel] ?? 0),
      )
      const [first, second, third] = planes
      if (!first || !second || !third) throw new Error('Missing plane')
      inverseJpegXlRct(first, second, third, type)
      expect(
        samples.map((_, index) => planes.map((plane) => plane[index])),
        `type ${type}`,
      ).toEqual(samples)
    }
  })
})
