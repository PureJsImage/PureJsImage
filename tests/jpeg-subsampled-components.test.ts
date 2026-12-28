import { readFile } from 'node:fs/promises'
import sharp from 'sharp'
import { expect, it } from 'vitest'
import { createWasmJpegAcceleratorWithLoaders } from '../src/accelerators/wasm/jpeg.ts'
import type { ImageCodec } from '../src/codec.ts'
import { jpegCodec } from '../src/codecs/jpeg.ts'
import { decodeJpegNative, parseBaselineJpeg } from '../src/codecs/jpeg-baseline.ts'
import { createImageLibrary } from '../src/index.ts'
import { defaultImageLimits } from '../src/limits.ts'
import { MemorySource } from '../src/source.ts'

const width = 37
const height = 23
const whole = { x: 0, y: 0, width, height }

const load = (name: string) => async () => {
  const bytes = await readFile(new URL(`../src/accelerator-entries/${name}`, import.meta.url))
  return new WebAssembly.Instance(new WebAssembly.Module(Uint8Array.from(bytes)))
}
const codecs: readonly ImageCodec[] = [
  jpegCodec,
  createWasmJpegAcceleratorWithLoaders(
    { decoder: load('jpeg-decoder.wasm') },
    { minimumPixels: 1 },
  ).accelerate(jpegCodec),
  createWasmJpegAcceleratorWithLoaders(
    { simdDecoder: load('jpeg-decoder-simd.wasm') },
    { minimumPixels: 1 },
  ).accelerate(jpegCodec),
]

const decode = async (codec: ImageCodec, input: Uint8Array, region = whole) => {
  const decoder = await codec.createDecoder?.(new MemorySource(input), defaultImageLimits)
  if (!decoder) throw new Error('JPEG decoder is unavailable')
  const output = new Uint8Array(region.width * region.height * 3)
  for await (const block of decoder.decode(region)) {
    output.set(block.data.subarray(0, block.height * block.stride), block.y * block.stride)
    block.release?.()
  }
  return output
}

const expectSamePicture = (actual: Uint8Array, expected: Uint8Array, channels: number) => {
  expect(actual).toHaveLength(expected.length)
  const sums = new Float64Array(channels)
  let largest = 0
  for (let i = 0; i < expected.length; i++) {
    const difference = (actual[i] ?? 0) - (expected[i] ?? 0)
    const channel = i % channels
    sums[channel] = (sums[channel] ?? 0) + difference
    largest = Math.max(largest, Math.abs(difference))
  }
  expect(largest).toBeLessThanOrEqual(2)
  for (const sum of sums) expect(Math.abs((sum * channels) / expected.length)).toBeLessThan(0.05)
}

const pixels = new Uint8Array(width * height * 3)
for (let y = 0; y < height; y++)
  for (let x = 0; x < width; x++) {
    const i = (y * width + x) * 3
    pixels[i] = 128 + 100 * Math.sin(x / 5 + y / 9)
    pixels[i + 1] = 128 + 90 * Math.cos(x / 6 - y / 5)
    pixels[i + 2] = 128 + 110 * Math.sin((x + y) / 7)
  }

// An Adobe marker with transform 0 says that the three planes are red, green and blue.
// It takes the place of the JFIF marker, which would say YCbCr.
const asRgb = (jpeg: Uint8Array) => {
  expect([jpeg[2], jpeg[3]]).toEqual([0xff, 0xe0])
  const next = 4 + (jpeg[4] ?? 0) * 256 + (jpeg[5] ?? 0)
  return Buffer.concat([
    jpeg.subarray(0, 2),
    Buffer.from('ffee000e41646f626500640000000000', 'hex'),
    jpeg.subarray(next),
  ])
}

it.each([
  ['420', false],
  ['420', true],
  ['422', false],
  ['422', true],
] as const)(
  'interpolates half-size green and blue of a %s RGB JPEG like libjpeg (progressive: %s)',
  async (chromaSubsampling, progressive) => {
    const input = asRgb(
      await createImageLibrary([jpegCodec])
        .fromRaw(pixels, { width, height, format: 'rgb8' })
        .jpeg({ quality: 90, chromaSubsampling, progressive })
        .toUint8Array(),
    )
    const expected = await sharp(input).raw().toBuffer()
    for (const codec of codecs) expectSamePicture(await decode(codec, input), expected, 3)
  },
)

it.each([
  ['420', false],
  ['420', true],
  ['422', false],
  ['422', true],
] as const)(
  'keeps the padding of the last %s blocks out of the picture (progressive: %s)',
  async (chromaSubsampling, progressive) => {
    // The picture is red. The rest of its last blocks is blue. Only an even size has a chroma
    // sample at the edge that would reach for a neighbor.
    const visible = { x: 0, y: 0, width: 42, height: 26 }
    const padded = new Uint8Array(48 * 32 * 3)
    for (let y = 0; y < 32; y++)
      for (let x = 0; x < 48; x++)
        padded[(y * 48 + x) * 3 + (x < visible.width && y < visible.height ? 0 : 2)] = 200
    const input = await createImageLibrary([jpegCodec])
      .fromRaw(padded, { width: 48, height: 32, format: 'rgb8' })
      .jpeg({ quality: 100, chromaSubsampling, progressive })
      .toUint8Array()
    const frame = input.findIndex(
      (byte, i) => byte === 0xff && input[i + 1] === (progressive ? 0xc2 : 0xc0),
    )
    input[frame + 6] = visible.height
    input[frame + 8] = visible.width
    const expected = await sharp(input).raw().toBuffer()
    for (const codec of codecs) expectSamePicture(await decode(codec, input, visible), expected, 3)
  },
)

// Written by Pillow. Cyan has full size. Magenta, yellow and black have half size.
const cmyk = {
  '4:2:0':
    '/9j/7gAOQWRvYmUAZAAAAAAA/9sAQwAIBgYHBgUIBwcHCQkICgwUDQwLCwwZEhMPFB0aHx4dGhwcICQuJyAiLCMcHCg3KSwwMTQ0NB8nOT04MjwuMzQy/8AAFAgAFwAlBEMiAE0RAFkRAEsRAP/EAB8AAAEFAQEBAQEBAAAAAAAAAAABAgMEBQYHCAkKC//EALUQAAIBAwMCBAMFBQQEAAABfQECAwAEEQUSITFBBhNRYQcicRQygZGhCCNCscEVUtHwJDNicoIJChYXGBkaJSYnKCkqNDU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6g4SFhoeIiYqSk5SVlpeYmZqio6Slpqeoqaqys7S1tre4ubrCw8TFxsfIycrS09TV1tfY2drh4uPk5ebn6Onq8fLz9PX29/j5+v/aAA4EQwBNAFkASwAAPwDzLWr5r28YA5ya6fwbohmmRiveuV0mze9vASM5Ne6eDdEEMKMV7Vy95Yat4K1PzIt/khu1cJ4b8N33inVBNOrFC2eateGvBVppFus90FyBnmur0izSyswSMYFcj4z1wQxOoaus1m9SysyAcYFeEeMdaM8zqG716N4f8U6d4psBaXu3zCMc177pmmaf4R0kO4RXC1F4n8cWulwNBasMgY4rmNT1B57xmzRUNrZvcqz4J5oqlc/DC2luZJI8bGORXFXvxSRL2VVkG0Ngc15dN4r1KaZ5FL4Y5Fd94K0USSIxAr22xgWysgQOgoorqdRs7fVdD33cSu23riu08GaZaWWkrJBEFbb1r0zxxq95bwukUm1fYV59421sojqCa8Wu5mvb0gnqaKK8K1AHR9c/0Jmj+b1rzv4o61fKXiWbCdMCvIYGbUNS/wBJZnyfWu48P6GHsdxA7UUUV6TYeItSNhCTNk7fSvGwDJ87MxJ5PNek2eg6cbSImD+Gv//Z',
  '4:2:2':
    '/9j/7gAOQWRvYmUAZAAAAAAA/9sAQwAIBgYHBgUIBwcHCQkICgwUDQwLCwwZEhMPFB0aHx4dGhwcICQuJyAiLCMcHCg3KSwwMTQ0NB8nOT04MjwuMzQy/8AAFAgAFwAlBEMhAE0RAFkRAEsRAP/EAB8AAAEFAQEBAQEBAAAAAAAAAAABAgMEBQYHCAkKC//EALUQAAIBAwMCBAMFBQQEAAABfQECAwAEEQUSITFBBhNRYQcicRQygZGhCCNCscEVUtHwJDNicoIJChYXGBkaJSYnKCkqNDU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6g4SFhoeIiYqSk5SVlpeYmZqio6Slpqeoqaqys7S1tre4ubrCw8TFxsfIycrS09TV1tfY2drh4uPk5ebn6Onq8fLz9PX29/j5+v/aAA4EQwBNAFkASwAAPwDzLWr5r28YA5ya6fwbohmmRiveuM8N6pNoesCJyQobFeV/vNb1zuwLVi+BfDWSkrp717rpFmllZgkYwK5HxnrghidQ1e2ypD4h0LPDMVr6K8B6GmnaasrKAQua9F1W+i0rTyoIBArw3U9Qee8Zs0V5BfeEpFvplCHAb0q9d+Io47qRN44OK8mu/FLG7lIf+Kl0mze9vASM5Ne6eDdEEMKMV7VP488PPp98biJSBnPFeMfDbw613eJM6Z5zXren2sWk6cCQAQK6nWb1LKzIBxgV4R4x1ozzOobvXQfDrxNuC2sz+3Jr3LV7uPRtEKghSFrzLxz4kLs8SP7da5K1s3uVZ8E80V6LJpNvPIZdo+bmvBtQ8VMb+ch/4j3rzYpNKd/Pzc133grRRJIjECvbbGBbKyBA6CszxFpsWtaMZQBkrnmvX/AOiR6fpqykDOK938Za79ktmjTI4rz7xtrZRHUE14tdzNe3pBPU14ejS6BruFPAbtXL/E/xE0cTwoSO1eKTyyarqWCeCe9dx4f0MPY7iB2or16x8VbrGEnOSo7V4U7SSuXz945rtrTwwptIiQOVr//Z',
} as const

const readInks = (input: Uint8Array) =>
  sharp(input).pipelineColourspace('cmyk').toColourspace('cmyk').raw().toBuffer()

it.each([
  ['4:2:0', 'CMYK', 0],
  ['4:2:2', 'CMYK', 0],
  ['4:2:0', 'YCCK', 2],
  ['4:2:2', 'YCCK', 2],
] as const)(
  'interpolates half-size components of a %s %s JPEG like libjpeg',
  async (sampling, _, transform) => {
    const input = Buffer.from(cmyk[sampling], 'base64')
    // The last byte of the Adobe marker selects the conversion of the same samples.
    input[17] = transform
    const inks = await readInks(input)
    const expected = new Uint8Array(width * height * 3)
    for (let i = 0; i < expected.length; i++) {
      const pixel = Math.floor(i / 3) * 4
      const ink = inks[pixel + (i % 3)] ?? 0
      expected[i] = Math.round(((255 - ink) * (255 - (inks[pixel + 3] ?? 0))) / 255)
    }
    for (const codec of codecs) expectSamePicture(await decode(codec, input), expected, 3)

    const picture = await decode(jpegCodec, input)
    const region = { x: 5, y: 3, width: 20, height: 17 }
    const part = await decode(jpegCodec, input, region)
    for (let y = 0; y < region.height; y++) {
      const start = ((region.y + y) * width + region.x) * 3
      expect(part.subarray(y * region.width * 3, (y + 1) * region.width * 3)).toEqual(
        picture.subarray(start, start + region.width * 3),
      )
    }
  },
)

it.each(['4:2:0', '4:2:2'] as const)(
  'interpolates half-size %s components that a TIFF reads without color conversion',
  async (sampling) => {
    const input = Buffer.from(cmyk[sampling], 'base64')
    const jpeg = parseBaselineJpeg(input, false, true)
    if (!jpeg) throw new Error('Expected a baseline JPEG')
    // Adobe files store inverted inks. libvips turns them around.
    const expected = (await readInks(input)).map((ink) => 255 - ink)
    expectSamePicture(await decodeJpegNative(jpeg, whole), expected, 4)
  },
)
