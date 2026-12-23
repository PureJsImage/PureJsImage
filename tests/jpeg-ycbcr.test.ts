import { readFile } from 'node:fs/promises'
import sharp from 'sharp'
import { expect, it } from 'vitest'
import { jpegCodec } from '../src/codecs/jpeg.ts'
import { writeYcbcrPixel } from '../src/codecs/jpeg-baseline.ts'
import { createImageLibrary } from '../src/index.ts'
import { defaultImageLimits } from '../src/limits.ts'
import { MemorySource } from '../src/source.ts'

// Sharp decodes with the same integer IDCT, chroma interpolation and color
// conversion as libjpeg-turbo.
const decodeBoth = async (input: Uint8Array) => {
  const decoder = await jpegCodec.createDecoder?.(new MemorySource(input), defaultImageLimits)
  if (!decoder) throw new Error('JPEG decoder is unavailable')
  const actual = new Uint8Array(decoder.width * decoder.height * 3)
  for await (const block of decoder.decode()) {
    actual.set(block.data.subarray(0, block.height * block.stride), block.y * block.stride)
    block.release?.()
  }
  const expected = new Uint8Array(await sharp(input).raw().toBuffer())
  expect(expected).toHaveLength(actual.length)
  return { actual, expected }
}

it('rounds every chroma pair to the nearest level', () => {
  const pixel = new Uint8ClampedArray(3)
  let bias = 0
  for (let cb = -128; cb < 128; cb++) {
    for (let cr = -128; cr < 128; cr++) {
      // Offsets of the exact JFIF equations. Pick Y so that the result fits in a byte.
      const offsets = [1.402 * cr, (-0.202008 * cb - 0.419198 * cr) / 0.587, 1.772 * cb]
      for (let channel = 0; channel < 3; channel++) {
        const offset = offsets[channel] ?? 0
        const y = offset < 0 ? 255 : 0
        writeYcbcrPixel(pixel, 0, y, cb + 128, cr + 128)
        const error = (pixel[channel] ?? 0) - y - offset
        // The 16-bit coefficients may move an exact half by up to 0.002.
        if (Math.abs(error) > 0.502) throw new Error(`${cb}, ${cr}: ${channel} is ${error} off`)
        bias += error
      }
    }
  }
  expect(Math.abs(bias / (3 * 65_536))).toBeLessThan(0.005)
})

it('saturates at black and white', () => {
  const pixel = new Uint8ClampedArray(3)
  writeYcbcrPixel(pixel, 0, 255, 255, 255)
  expect([...pixel]).toEqual([255, 121, 255])
  writeYcbcrPixel(pixel, 0, 0, 0, 0)
  expect([...pixel]).toEqual([0, 135, 0])
})

it('decodes a flat 200, 100, 50 image to the exact color', async () => {
  const input = await sharp({
    create: { width: 16, height: 16, channels: 3, background: { r: 200, g: 100, b: 50 } },
  })
    .jpeg({ quality: 100, chromaSubsampling: '4:4:4' })
    .toBuffer()
  const { actual, expected } = await decodeBoth(input)
  expect([...actual.subarray(0, 3)]).toEqual([200, 100, 50])
  expect(actual).toEqual(expected)
})

// Flat 16 x 16 tiles leave only DC coefficients. Quality 76 has a DC step of 8 for
// luma and chroma, so every decoded sample is a whole number and the IDCTs agree.
// What remains is chroma interpolation at the tile edges and the color conversion.
it.each([
  ['444', false],
  ['422', false],
  ['420', false],
  ['420', true],
] as const)(
  'matches libjpeg-turbo on colored tiles at %s (progressive=%s)',
  async (chromaSubsampling, progressive) => {
    const size = 256
    const pixels = new Uint8Array(size * size * 3)
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const tile = (y >> 4) * 16 + (x >> 4)
        const target = (y * size + x) * 3
        pixels[target] = tile * 73
        pixels[target + 1] = tile * 151 + 40
        pixels[target + 2] = tile * 199 + 90
      }
    }
    const input = await createImageLibrary([jpegCodec])
      .fromRaw(pixels, { width: size, height: size, format: 'rgb8' })
      .jpeg({ quality: 76, chromaSubsampling, progressive })
      .toBuffer()
    const { actual, expected } = await decodeBoth(input)
    expect(Buffer.compare(actual, expected)).toBe(0)
  },
)

it.each(['generated-yuv440.jpg', 'generated-yuv411.jpg', 'generated-progressive.jpg'])(
  'has no average color shift against libjpeg-turbo on %s',
  async (file) => {
    const url = new URL(`../benchmark/corpus/files/jpeg-reference/${file}`, import.meta.url)
    const { actual, expected } = await decodeBoth(await readFile(url))
    let difference = 0
    for (let i = 0; i < actual.length; i++) difference += (actual[i] ?? 0) - (expected[i] ?? 0)
    expect(Math.abs(difference / actual.length)).toBeLessThan(0.05)
  },
)
