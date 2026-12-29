import sharp from 'sharp'
import { expect, it } from 'vitest'
import { jpegCodec } from '../src/codecs/jpeg.ts'
import { decodeJpegCoefficientImage } from '../src/codecs/jpeg-baseline.ts'
import { defaultImageLimits } from '../src/limits.ts'
import { MemorySource } from '../src/source.ts'

// Evaluate the two cosine sums independently. The small extra term covers the
// binary64 error, so that every exact half rounds up as in libjpeg.
function referenceBlock(coefficients: Int16Array, table: Int32Array, side = 8) {
  const basis = (k: number, x: number) =>
    0.5 * (k === 0 ? Math.SQRT1_2 : 1) * Math.cos(((2 * x + 1) * k * Math.PI) / (2 * side))
  const pixels = new Uint8Array(64)
  for (let y = 0; y < side; y++) {
    for (let x = 0; x < side; x++) {
      let value = 0
      for (let v = 0; v < side; v++) {
        let sum = 0
        for (let u = 0; u < side; u++) {
          const i = 8 * v + u
          sum += (coefficients[i] ?? 0) * (table[i] ?? 0) * basis(u, x)
        }
        value += sum * basis(v, y)
      }
      pixels[side * y + x] = Math.max(0, Math.min(255, Math.floor(value + 128.5 + 1e-9)))
    }
  }
  return pixels
}

it('matches the cosine sums on both grids of random 4:2:0 blocks', async () => {
  let seed = 47
  const quantization = Int32Array.from({ length: 64 }, (_, i) => 1 + (i % 5))
  const components = [2, 1, 1].map((sampling) => ({
    horizontalSampling: sampling,
    verticalSampling: sampling,
    blocksPerLineForMcu: 8 * sampling,
    coefficients: Int16Array.from({ length: 8 * sampling * sampling * 64 }, () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
      return (seed >>> 25) - 64
    }),
    quantization,
  }))
  // Read the planes as RGB to check samples before any color conversion.
  const jpeg = {
    width: 128,
    height: 16,
    components,
    colorTransform: 'rgb' as const,
    maximumHorizontalSampling: 2,
    maximumVerticalSampling: 2,
    mcusPerLine: 8,
    mcusPerColumn: 1,
    matchChroma: true,
  }
  for (const scale of [2, 4, 8] as const) {
    const width = jpeg.width / scale
    const height = jpeg.height / scale
    const expected = new Uint8Array(width * height * 3)
    for (const [channel, component] of components.entries()) {
      const side = height / component.verticalSampling
      for (let i = 0; i < component.coefficients.length / 64; i++) {
        const block = component.coefficients.subarray(i * 64, i * 64 + 64)
        const pixels = referenceBlock(block, quantization, side)
        const left = (i * side) % width
        const top = Math.floor(i / component.blocksPerLineForMcu) * side
        for (let y = 0; y < side; y++)
          for (let x = 0; x < side; x++)
            expected[((top + y) * width + left + x) * 3 + channel] = pixels[y * side + x] ?? 0
      }
    }
    const region = { x: 0, y: 0, width, height }
    const actual = new Uint8Array(expected.length)
    for await (const block of decodeJpegCoefficientImage(jpeg, region, scale)) {
      actual.set(block.data, block.y * block.stride)
      block.release?.()
    }
    expect(actual).toEqual(expected)
  }
})

it('matches full JPEG reconstruction at every frequency, including ties and saturation', async () => {
  const width = 64
  const height = 80
  const quantization = Int32Array.from({ length: 64 }, (_, i) => 1 + (i % 4))
  const coefficients = new Int16Array(width * height)
  const expected = new Uint8Array(width * height * 3)
  for (let i = 0; i < 80; i++) {
    const block = coefficients.subarray(64 * i, 64 * (i + 1))
    if (i < 64) block[i] = i % 2 ? -383 : 383
    else if (i === 64) {
      // Every bright sample is exactly 128.5. In binary64 some sums land just below it.
      block[0] = -1019
      block[36] = -1023
    } else if (i === 65) {
      block[63] = 32767
      block[0] = -32768
    } else {
      for (let j = 0; j < 64; j++) block[j] = ((j * (i + 11) + i) % 73) - 36
    }
    const pixels = referenceBlock(block, quantization)
    for (let y = 0; y < 8; y++) {
      const start = ((i >> 3) * 8 + y) * width + (i % 8) * 8
      for (let x = 0; x < 8; x++) {
        const offset = (start + x) * 3
        expected.fill(pixels[y * 8 + x] ?? 0, offset, offset + 3)
      }
    }
  }
  const component = {
    horizontalSampling: 1,
    verticalSampling: 1,
    blocksPerLineForMcu: 8,
    coefficients,
    quantization,
  }
  const jpeg = {
    width,
    height,
    components: [component],
    colorTransform: 'gray' as const,
    maximumHorizontalSampling: 1,
    maximumVerticalSampling: 1,
    mcusPerLine: 8,
    mcusPerColumn: 10,
  }
  const actual = new Uint8Array(expected.length)
  for await (const block of decodeJpegCoefficientImage(jpeg, { x: 0, y: 0, width, height })) {
    actual.set(block.data.subarray(0, block.height * block.stride), block.y * block.stride)
    block.release?.()
  }
  expect(actual).toEqual(expected)
})

it.each([80, 90])(
  'rounds half levels in flat blocks up like libjpeg at quality %i',
  async (quality) => {
    // One block for every gray level. Every other column is one level brighter, so the
    // average is a half and only the first coefficient survives quantization.
    const gray = Uint8Array.from(
      { length: 128 * 128 },
      (_, i) => Math.min(254, (i >> 10) * 16 + ((i & 127) >> 3)) + (i & 1),
    )
    const input = await sharp(gray, { raw: { width: 128, height: 128, channels: 1 } })
      .jpeg({ quality })
      .toBuffer()
    const { data: expected, info } = await sharp(input).raw().toBuffer({ resolveWithObject: true })
    const decoder = await jpegCodec.createDecoder?.(new MemorySource(input), defaultImageLimits)
    if (!decoder) throw new Error('JPEG decoder is unavailable')
    const actual = new Uint8Array(expected.length)
    for await (const block of decoder.decode()) {
      expect(block.stride).toBe(128 * info.channels)
      actual.set(block.data.subarray(0, block.height * block.stride), block.y * block.stride)
      block.release?.()
    }
    expect(Buffer.compare(actual, expected)).toBe(0)
  },
)
