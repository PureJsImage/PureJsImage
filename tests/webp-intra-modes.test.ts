import { PNG } from 'pngjs'
import sharp from 'sharp'
import { expect, it } from 'vitest'
import { createWasmWebpAccelerator } from '../src/accelerator-entries/wasm-webp-node.ts'
import { pngCodec } from '../src/codecs/png.ts'
import {
  coefficientUpdateProbabilities,
  keyframeBlockModeProbabilities,
} from '../src/codecs/vp8-tables.ts'
import { webpCodec } from '../src/codecs/webp.ts'
import { createNodeImageLibrary } from '../src/node-image.ts'
import { Image } from './image-library.ts'

// Read the actual RFC 6386 prediction records. Pixel comparisons alone can
// pass even if the encoder only ever selects one macroblock partition.
const predictionModes = (bytes: Uint8Array, width: number, height: number) => {
  expect(String.fromCharCode(...bytes.subarray(12, 16))).toBe('VP8 ')
  let position = 31 * 8
  let value = bytes[30] ?? 0
  let range = 255
  const bit = (probability = 128): number => {
    const split = 1 + (((range - 1) * probability) >> 8)
    const one = Number(value >= split)
    if (one) {
      value -= split
      range -= split
    } else range = split
    while (range < 128) {
      range *= 2
      value = value * 2 + (((bytes[position >> 3] ?? 0) >> (7 - (position & 7))) & 1)
      position++
    }
    return one
  }
  const uint = (n: number): number => {
    let result = 0
    for (let i = 0; i < n; i++) result = 2 * result + bit()
    return result
  }
  expect(uint(2)).toBe(0) // color and clamp
  const segmentProbabilities = new Uint8Array(3).fill(255)
  let segmentMap = false
  const segmentQuantizers = new Int16Array(4)
  const signed = (bits: number): number => {
    if (!bit()) return 0
    const magnitude = uint(bits)
    return bit() ? -magnitude : magnitude
  }
  if (bit()) {
    segmentMap = bit() === 1
    if (bit()) {
      expect(bit()).toBe(0) // deltas relative to the frame quantizer
      for (let i = 0; i < 4; i++) segmentQuantizers[i] = signed(7)
      for (let i = 0; i < 4; i++) signed(6)
    }
    if (segmentMap) for (let i = 0; i < 3; i++) if (bit()) segmentProbabilities[i] = uint(8)
  }
  expect(bit()).toBe(0) // normal filter
  const filterLevel = uint(6)
  expect(uint(4)).toBe(0) // sharpness and filter delta flag
  expect(uint(2)).toBe(0) // one token partition
  const baseQuantizer = uint(7)
  const deltas = Array.from({ length: 5 }, () => signed(4))
  expect(deltas).toEqual([0, 0, 0, -2, 0])
  bit()
  let updates = 0
  for (const p of coefficientUpdateProbabilities)
    if (bit(p)) {
      uint(8)
      updates++
    }
  const segments = new Set<number>()
  let skipped = 0
  const skip = bit()
  const skipProb = skip ? uint(8) : 0
  const luma = new Set<number>()
  const chroma = new Set<number>()
  const sub = new Set<number>()
  const above = new Uint8Array(Math.ceil(width / 16) * 4)
  const left = new Uint8Array(4)
  for (let y = 0; y < height; y += 16) {
    left.fill(0)
    for (let x = 0; x < width; x += 16) {
      if (segmentMap) {
        const high = bit(segmentProbabilities[0])
        segments.add(high * 2 + bit(segmentProbabilities[1 + high]))
      }
      if (skip) skipped += bit(skipProb)
      const macro = bit(145) === 0 ? 4 : bit(156) === 0 ? bit(163) : 2 + bit(128)
      luma.add(macro)
      for (let b = 0; b < 16; b++) {
        const ax = (x >> 2) + (b & 3)
        const ly = b >> 2
        let mode = macro === 0 ? 0 : macro === 3 ? 1 : macro + 1
        if (macro === 4) {
          const offset = ((above[ax] ?? 0) * 10 + (left[ly] ?? 0)) * 9
          const read = (node: number) => bit(keyframeBlockModeProbabilities[offset + node])
          mode =
            read(0) === 0
              ? 0
              : read(1) === 0
                ? 1
                : read(2) === 0
                  ? 2
                  : read(3) === 0
                    ? read(4) === 0
                      ? 3
                      : 5 + read(5)
                    : read(6) === 0
                      ? 4
                      : read(7) === 0
                        ? 7
                        : 8 + read(8)
          sub.add(mode)
        }
        left[ly] = above[ax] = mode
      }
      chroma.add(bit(142) === 0 ? 0 : bit(114) === 0 ? 1 : 2 + bit(183))
    }
  }
  return {
    luma,
    chroma,
    sub,
    updates,
    filterLevel,
    baseQuantizer,
    segmentQuantizers,
    segments,
    skipped,
  }
}

const chart = (width: number, height: number, color: boolean): Buffer => {
  const png = new PNG({ width, height })
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const panel = ((x >> 5) + 3 * (y >> 5)) % 7
      const base =
        panel === 0
          ? 100
          : panel === 1
            ? x
            : panel === 2
              ? y
              : panel === 3
                ? x + y
                : panel === 4
                  ? 2 * y - x
                  : panel === 5
                    ? 2 * x + y
                    : (x * 17 + y * 31) ^ (y * x)
      const i = 4 * (y * width + x)
      png.data[i] = base & 255
      png.data[i + 1] = (base + (color ? (panel === 0 ? (y & ~31) >> 1 : y >> 1) : 0)) & 255
      png.data[i + 2] = (base + (color ? (panel === 0 ? (x & ~31) >> 1 : x >> 1) : 0)) & 255
      png.data[i + 3] = 255
    }
  return PNG.sync.write(png)
}

it('averages chroma in linear light on both RGB and RGBA rows', async () => {
  const width = 17
  const height = 17
  const rgb = new Uint8Array(width * height * 3)
  const rgba = new Uint8Array(width * height * 4)
  for (let i = 0; i < width * height; i++) {
    rgb[i * 3] = rgba[i * 4] = (i & 1) * 255
    rgba[i * 4 + 3] = 255
  }
  const image = Image.fromRaw(rgb, { width, height, format: 'rgb8' })
  const opaque = Image.fromRaw(rgba, { width, height, format: 'rgba8' })
  const file = await image.webp({ quality: 100 }).toBuffer()
  expect(await opaque.webp({ quality: 100 }).toBuffer()).toEqual(file)
  // Equal parts black and red give sRGB red 188 before chroma conversion.
  // With the bright pixel's luma, its decoded red is about 208 (formerly 166).
  const decoded = await sharp(file).raw().toBuffer()
  expect(Math.abs((decoded[3] ?? 0) - 208)).toBeLessThan(5)
})

it('avoids early rounding of chroma on solid colors', async () => {
  let seed = 927
  const colors = Uint8Array.from({ length: 256 * 3 }, () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed >>> 24
  })
  const data = new Uint8Array(256 * 256 * 3)
  for (let y = 0; y < 256; y++)
    for (let x = 0; x < 256; x++) {
      const offset = 3 * ((y >> 4) * 16 + (x >> 4))
      for (let c = 0; c < 3; c++) data[3 * (256 * y + x) + c] = colors[offset + c] ?? 0
    }
  const image = Image.fromRaw(data, { width: 256, height: 256, format: 'rgb8' })
  const file = await image.webp({ quality: 100 }).toBuffer()
  const rgb = await sharp(file).raw().toBuffer()
  // Compare only patch centers, away from upsampling across boundaries.
  let error = 0
  for (let y = 8; y < 256; y += 16)
    for (let x = 8; x < 256; x += 16)
      for (let c = 0; c < 3; c++) {
        const i = 3 * (256 * y + x) + c
        error += ((rgb[i] ?? 0) - (data[i] ?? 0)) ** 2
      }
  expect(error).toBeLessThan(350) // Previously 397.
})

it('preserves thin red strokes on both black and white', async () => {
  const width = 64
  const height = 32
  const data = new Uint8Array(width * height * 3)
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 3
      data.fill(x >= 32 ? 255 : 0, i, i + 3)
      if (x % 4 === 2 || y % 16 === 6) data.set([255, 32, 32], i)
    }
  const image = Image.fromRaw(data, { width, height, format: 'rgb8' })
  const file = await image.webp({ quality: 75 }).toBuffer()
  const rgb = await sharp(file).raw().toBuffer()
  for (const left of [0, 32]) {
    let contrast = 0
    let count = 0
    for (let y = 0; y < height; y++)
      for (let x = left; x < left + 32; x++) {
        const i = (y * width + x) * 3
        if (data[i + 1] !== 32) continue
        contrast += (rgb[i] ?? 0) - (rgb[i + 1] ?? 0)
        count++
      }
    // Red minus green averaged 135 on black and only 59 on white.
    expect(contrast / count).toBeGreaterThan(120)
  }
})

it('filters a soft ramp and leaves sharp stripes alone', async () => {
  const width = 256
  const height = 192
  for (const ramp of [true, false]) {
    const pixels = Uint8Array.from({ length: width * height }, (_, i) => {
      const x = i % width
      const y = Math.floor(i / width)
      return ramp ? 32 + Math.floor((x + y) / 3) : 50 + ((x >> 4) & 1) * 150
    })
    const image = Image.fromRaw(pixels, { width, height, format: 'gray8' })
    const file = await image.webp({ quality: 75 }).toBuffer()
    expect(predictionModes(file, width, height).filterLevel).toBe(ramp ? 8 : 0)
    const decoded = await sharp(file).removeAlpha().raw().toBuffer()
    // The unfiltered ramp had a squared error of 39,900 on red.
    if (ramp) {
      const error = pixels.reduce((sum, v, i) => sum + (v - (decoded[i * 3] ?? 0)) ** 2, 0)
      expect(error).toBeLessThan(32_000)
    }
  }
})

it('round-trips the four 16×16 luma modes and ten submodes on odd frame edges', async () => {
  const width = 257
  const height = 193
  const src = chart(width, height, false)
  const encoded = await (await Image.open(src)).webp({ quality: 75 }).toBuffer()
  const { luma, sub, updates, filterLevel, baseQuantizer, segmentQuantizers, segments } =
    predictionModes(encoded, width, height)
  expect(updates).toBeGreaterThan(0)
  expect(filterLevel).toBeGreaterThan(0)
  expect(baseQuantizer).toBe(32)
  expect(segmentQuantizers[1]).toBeLessThan(0)
  expect([...segments].sort()).toEqual([0, 1])
  expect([...luma].sort()).toEqual([0, 1, 2, 3, 4])
  expect([...sub].sort()).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9])
  const our = PNG.sync.read(await (await Image.open(encoded)).png().toBuffer())
  const oracle = await sharp(encoded).ensureAlpha().raw().toBuffer()
  let maxError = 0
  for (let i = 0; i < oracle.length; i++)
    maxError = Math.max(maxError, Math.abs((our.data[i] ?? 0) - (oracle[i] ?? 0)))
  // Neutral chroma removes differences from nearest versus fancy upsampling.
  expect(maxError).toBeLessThanOrEqual(1)
})

it('sends the same four chroma modes through the reference and accelerated encoders', async () => {
  const width = 257
  const height = 193
  const src = chart(width, height, true)
  const accelerated = createNodeImageLibrary([
    pngCodec,
    createWasmWebpAccelerator({ minimumEncodePixels: 1 }).accelerate(webpCodec),
  ])
  const encoded = await (await Image.open(src)).webp({ quality: 75 }).toBuffer()
  const wasm = await (await accelerated.open(src)).webp({ quality: 75 }).toBuffer()
  expect(Buffer.compare(encoded, wasm)).toBe(0)
  expect([...predictionModes(encoded, width, height).chroma].sort()).toEqual([0, 1, 2, 3])
  const ours = PNG.sync.read(await (await Image.open(encoded)).png().toBuffer())
  const oracle = await sharp(wasm).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
  expect([ours.width, ours.height]).toEqual([oracle.info.width, oracle.info.height])
  // Each 32×32 flat patch has constant source chroma over its interior.
  for (let y = 16; y < height - 16; y += 32)
    for (let x = 16; x < width - 16; x += 32) {
      if (((x >> 5) + 3 * (y >> 5)) % 7 !== 0) continue
      const offset = 4 * (y * width + x)
      for (let c = 0; c < 3; c++)
        expect(
          Math.abs((ours.data[offset + c] ?? 0) - (oracle.data[offset + c] ?? 0)),
        ).toBeLessThanOrEqual(4)
    }
})

it('enforces the 14-bit VP8 dimension at the public encode boundary', async () => {
  const largest = await (await Image.open(chart(16383, 1, false))).webp().toBuffer()
  expect((await sharp(largest).metadata()).width).toBe(16383)
  await expect((await Image.open(chart(16384, 1, false))).webp().toBuffer()).rejects.toThrow(
    '14 bits',
  )
})

it('signals profitable skip flags in a mostly flat frame and decodes exactly', async () => {
  const width = 512
  const height = 480
  const png = new PNG({ width, height })
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const value = x < 32 && y < 24 && (((x >> 2) ^ (y >> 2)) & 1) === 0 ? 20 : 180
      const i = 4 * (y * width + x)
      png.data.fill(value, i, i + 3)
      png.data[i + 3] = 255
    }
  const encoded = await (await Image.open(PNG.sync.write(png))).webp({ quality: 75 }).toBuffer()
  const { skipped, filterLevel } = predictionModes(encoded, width, height)
  expect(skipped).toBeGreaterThan(0)
  expect(skipped).toBeLessThan((width * height) / 256)
  expect(filterLevel).toBe(0)
  const oracle = await sharp(encoded).ensureAlpha().raw().toBuffer()
  const ours = PNG.sync.read(await (await Image.open(encoded)).png().toBuffer())
  expect(Buffer.compare(oracle, ours.data)).toBe(0)
})

it('signals skip on sparse frames larger than 65,536 individual EOB records', async () => {
  const width = 881
  const height = 801
  const png = new PNG({ width, height })
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const mark = y > 500 && y < 519 && x > 404 && x < 443
      const i = 4 * (y * width + x)
      png.data.fill(mark ? 32 : 180, i, i + 3)
      png.data[i + 3] = 255
    }
  }
  const encoded = await (await Image.open(PNG.sync.write(png))).webp({ quality: 75 }).toBuffer()
  expect(predictionModes(encoded, width, height).skipped).toBeGreaterThan(2600)
  const ours = PNG.sync.read(await (await Image.open(encoded)).png().toBuffer()).data
  expect(Buffer.compare(ours, await sharp(encoded).ensureAlpha().raw().toBuffer())).toBe(0)
})
