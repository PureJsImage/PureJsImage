import { PNG } from 'pngjs'
import sharp from 'sharp'
import { describe, expect, it } from 'vitest'

import { encodeWebpAnimation, openWebpAnimation } from '../src/codec-entries/webp.ts'
import { syntheticAnimatedGif } from './helpers/animated-fixtures.ts'
import { Image } from './image-library.ts'

/** Every composited frame from Sharp/libwebp, the independent decoder. */
const libwebpFrames = async (bytes: Uint8Array): Promise<Uint8Array[]> => {
  const { data, info } = await sharp(bytes, { animated: true })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true })
  const pageHeight = info.pageHeight ?? info.height
  const pageBytes = info.width * pageHeight * 4
  return Array.from({ length: info.height / pageHeight }, (_, index) =>
    Uint8Array.from(data.subarray(index * pageBytes, (index + 1) * pageBytes)),
  )
}

const ourFrames = async (bytes: Uint8Array) => {
  const animation = await openWebpAnimation(bytes)
  const frames: Uint8Array[] = []
  const durations: number[] = []
  for await (const frame of animation.frames()) {
    frames.push(frame.data.slice())
    durations.push(frame.durationMs)
  }
  return { animation, frames, durations }
}

// Compares premultiplied RGBA, the pixels a viewer sees. Lossy WebP may change the hidden color of
// fully transparent pixels, as libwebp does.
const psnr = (reference: Uint8Array, actual: Uint8Array): number => {
  let error = 0
  for (let index = 0; index < reference.byteLength; index += 4) {
    const referenceAlpha = (reference[index + 3] ?? 0) / 255
    const actualAlpha = (actual[index + 3] ?? 0) / 255
    for (let channel = 0; channel < 4; channel += 1) {
      const scaleReference = channel === 3 ? 1 : referenceAlpha
      const scaleActual = channel === 3 ? 1 : actualAlpha
      const difference =
        (reference[index + channel] ?? 0) * scaleReference -
        (actual[index + channel] ?? 0) * scaleActual
      error += difference * difference
    }
  }
  return error === 0
    ? Number.POSITIVE_INFINITY
    : 10 * Math.log10((255 * 255) / (error / reference.byteLength))
}

const same = (a: Uint8Array, b: Uint8Array): boolean => Buffer.from(a).equals(Buffer.from(b))

// Frames with a moving square, a soft half-transparent band, and transparent background.
const syntheticFrames = (width: number, height: number, count: number) =>
  Array.from({ length: count }, (_, frame) => {
    const data = new Uint8Array(width * height * 4)
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const offset = (y * width + x) * 4
        if (y >= 20 && y < 26) data.set([40, 160, 220, 64 + x * 2], offset)
        const inside = x >= frame * 6 && x < frame * 6 + 12 && y >= 4 && y < 16
        if (inside) data.set([230, 60 + frame * 25, 30, 255], offset)
      }
    }
    return { data, durationMs: 40 + frame * 10 }
  })

describe('Animated WebP decoding', () => {
  it('enforces the Huffman budget in both frame selection and direct iteration', async () => {
    const frames = syntheticFrames(64, 32, 2)
    const input = await sharp(Buffer.concat(frames.map((frame) => frame.data)), {
      raw: { width: 64, height: 64, channels: 4, pageHeight: 32 },
    })
      .webp({ lossless: true, delay: [40, 50] })
      .toBuffer()
    const limits = { maxWebpHuffmanBytes: 1 }
    const blocked = {
      code: 'LIMIT_EXCEEDED',
      message: expect.stringContaining('maxWebpHuffmanBytes'),
    }
    await expect(
      openWebpAnimation(input, { limits: { maxInputBytes: input.byteLength - 1 } }),
    ).rejects.toMatchObject({
      code: 'LIMIT_EXCEEDED',
      message: expect.stringContaining('maxInputBytes'),
    })
    const animated = await openWebpAnimation(input, {
      limits: { ...limits, maxInputBytes: input.byteLength },
    })
    await expect(animated.frames()[Symbol.asyncIterator]().next()).rejects.toMatchObject(blocked)
    const selected = await Image.open(input, { frame: 1, limits })
    await expect(selected.toRaw()).rejects.toMatchObject(blocked)
  })

  it('matches libwebp exactly for lossless frames, including partial-alpha blending', async () => {
    const frames = syntheticFrames(64, 32, 6)
    const strip = Buffer.concat(frames.map((frame) => Buffer.from(frame.data)))
    const input = await sharp(strip, {
      raw: { width: 64, height: 32 * 6, channels: 4, pageHeight: 32 },
    })
      .webp({ lossless: true, loop: 2, delay: frames.map((frame) => frame.durationMs) })
      .toBuffer()
    const reference = await libwebpFrames(input)
    const decoded = await ourFrames(input)

    expect(decoded.animation.loop).toBe(2)
    const animated = await Image.open(input, { animated: true })
    const apng = await animated.png().toBuffer()
    expect(apng.readUInt32BE(apng.indexOf('acTL') + 8)).toBe(2)
    const gif = await animated.gif().toBuffer()
    expect((await sharp(gif, { animated: true }).metadata()).loop).toBe(2)
    expect(decoded.durations).toEqual(frames.map((frame) => frame.durationMs))
    expect(decoded.frames).toHaveLength(reference.length)
    for (const [index, frame] of reference.entries()) {
      expect(same(decoded.frames[index] ?? new Uint8Array(), frame)).toBe(true)
    }
  })

  it('keeps the exact colors of a partly transparent frame that has nothing under it', async () => {
    const width = 85
    const data = new Uint8Array(width * 3 * 4)
    for (let index = 0; index < 255; index += 1) data.set([182, 90, 7, index + 1], index * 4)
    const still = await sharp(data, { raw: { width, height: 3, channels: 4 } })
      .webp({ lossless: true, exact: true })
      .toBuffer()
    const chunk = (type: string, body: Uint8Array) => {
      const header = Buffer.alloc(8)
      header.write(type, 'latin1')
      header.writeUInt32LE(body.byteLength, 4)
      return Buffer.concat([header, body, Buffer.alloc(body.byteLength % 2)])
    }
    // Blend with the canvas, then clear it.
    const frame = Buffer.from([0, 0, 0, 0, 0, 0, width - 1, 0, 0, 2, 0, 0, 40, 0, 0, 1])
    const bitstream = still.subarray(still.indexOf('VP8L'))
    const chunks = [
      chunk('VP8X', Buffer.from([0x12, 0, 0, 0, width - 1, 0, 0, 2, 0, 0])),
      chunk('ANIM', Buffer.alloc(6)),
      ...[0, 1].map(() => chunk('ANMF', Buffer.concat([frame, bitstream]))),
    ]
    const input = chunk('RIFF', Buffer.concat([Buffer.from('WEBP'), ...chunks]))
    const { frames } = await ourFrames(input)
    expect(frames).toHaveLength(2)
    for (const actual of frames) expect(same(actual, data)).toBe(true)
    // Sharp is one level low in the second frame.
    const [reference] = await libwebpFrames(input)
    expect(same(reference ?? new Uint8Array(), data)).toBe(true)
  })

  it('stays within the lossy WebP tolerance for lossy frames', async () => {
    const input = await sharp(Buffer.from(syntheticAnimatedGif()), { animated: true })
      .webp({ quality: 75 })
      .toBuffer()
    const reference = await libwebpFrames(input)
    const decoded = await ourFrames(input)
    expect(decoded.frames).toHaveLength(12)
    for (const [index, frame] of reference.entries()) {
      expect(psnr(frame, decoded.frames[index] ?? new Uint8Array())).toBeGreaterThan(30)
    }
  })

  it('selects one composited frame and keeps animation requests explicit', async () => {
    const frames = syntheticFrames(64, 32, 12)
    const strip = Buffer.concat(frames.map((frame) => Buffer.from(frame.data)))
    const input = await sharp(strip, {
      raw: { width: 64, height: 32 * 12, channels: 4, pageHeight: 32 },
    })
      .webp({ lossless: true })
      .toBuffer()
    const reference = await libwebpFrames(input)
    const tenth = await (await Image.open(input, { frame: 10 })).png().toBuffer()
    expect(same(PNG.sync.read(tenth).data, reference[10] ?? new Uint8Array())).toBe(true)

    await expect((await Image.open(input)).png().toBuffer()).rejects.toThrow(/animated: true/)
    await expect((await Image.open(input, { frame: 12 })).png().toBuffer()).rejects.toThrow(
      /does not exist/,
    )
    const apng = await (await Image.open(input, { animated: true })).png().toBuffer()
    expect((await (await Image.open(apng)).metadata()).frames).toBe(12)
    const selected = await (await Image.open(apng, { frame: 10 })).png().toBuffer()
    expect(same(PNG.sync.read(selected).data, reference[10] ?? new Uint8Array())).toBe(true)
  })

  it('treats a still WebP as one frame', async () => {
    const still = await sharp({
      create: { width: 9, height: 7, channels: 4, background: { r: 10, g: 200, b: 30, alpha: 1 } },
    })
      .webp({ lossless: true })
      .toBuffer()
    const png = await (await Image.open(still, { animated: true })).png().toBuffer()
    expect(PNG.sync.read(png).width).toBe(9)
    const webp = await (await Image.open(still, { animated: true }))
      .webp({ lossless: true })
      .toBuffer()
    const decoded = await ourFrames(webp)
    expect(decoded.frames).toHaveLength(1)
  })
})

describe('Animated WebP encoding', () => {
  it('keeps soft alpha and follows 100 one-level changes without accumulating error', async () => {
    const width = 96
    const height = 16
    function* frames() {
      for (let step = 0; step < 100; step++) {
        const data = new Uint8Array(width * height * 4)
        for (let i = 0; i < width * height; i++) {
          const value = i % 4 < 2 ? 64 + step : 108
          data.set([value, value, value, 255], i * 4)
        }
        data[15] = 124
        yield { data, durationMs: 40 }
      }
    }
    const chunks: Uint8Array[] = []
    for await (const chunk of encodeWebpAnimation(frames(), { width, height, quality: 75 })) {
      chunks.push(chunk)
    }
    const decoded = await libwebpFrames(Buffer.concat(chunks))
    expect(decoded).toHaveLength(100)
    let maximum = 0
    for (const [index, frame] of decoded.entries()) {
      expect(frame[15]).toBe(124)
      for (let i = 0; i < frame.length; i += 16) {
        maximum = Math.max(maximum, Math.abs((frame[i] ?? 0) - (64 + index)))
      }
    }
    expect(maximum).toBeLessThanOrEqual(6)
  })

  it('leaves fully unchanged blocks alone between two lossy updates', async () => {
    const width = 64
    const height = 32
    const data = Uint8Array.from({ length: width * height * 4 }, (_, i) => (i % 4 === 3 ? 255 : 64))
    for (let y = 0; y < height; y++) {
      data.set([16, 32, 64, 112], (y * width + 9) * 4)
    }
    const changed = data.slice()
    for (let y = 0; y < height; y++) {
      for (const x of [0, 2, 4, 60, 62, 63]) changed[(y * width + x) * 4] = 255 - x
    }
    const frames = [data, changed].map((data) => ({ data, durationMs: 50 }))
    const chunks: Uint8Array[] = []
    for await (const chunk of encodeWebpAnimation(frames, { width, height, quality: 75 }))
      chunks.push(chunk)
    const [first, second] = await libwebpFrames(Buffer.concat(chunks))
    if (!first || !second) throw new Error('Missing frames')
    for (let y = 0; y < height; y++) {
      expect(second[(y * width + 9) * 4 + 3]).toBe(112)
      const left = (y * width + 16) * 4
      expect(second.subarray(left, left + 128)).toEqual(first.subarray(left, left + 128))
    }
  })

  it('writes a small update as a full rectangle or a lossless frame when that is smaller', async () => {
    const width = 64
    const height = 64
    const base = new Uint8Array(width * height * 4)
    for (let i = 0; i < width * height; i++) base.set([200, 205, 210, 255], i * 4)
    // Scattered changes on a flat background need an expensive mask.
    const scattered = base.slice()
    for (let y = 0; y < 24; y++) {
      for (let x = 0; x < 24; x++) {
        if (Math.imul(x * 31 + y * 17, 0x9e3779b1) >>> 28 < 6)
          scattered.set([190, 196, 200, 255], (y * width + x) * 4)
      }
    }
    // Two exact colors in a small square fit in a palette.
    const palette = scattered.slice()
    for (let y = 40; y < 56; y++) {
      for (let x = 40; x < 56; x++) {
        palette.set((x ^ y) & 4 ? [255, 0, 0, 255] : [0, 0, 255, 255], (y * width + x) * 4)
      }
    }
    const inputs = [base, scattered, palette]
    const chunks: Uint8Array[] = []
    for await (const chunk of encodeWebpAnimation(
      inputs.map((data) => ({ data, durationMs: 50 })),
      { width, height, quality: 75 },
    ))
      chunks.push(chunk)
    const file = Buffer.concat(chunks)
    const types: string[][] = []
    for (let offset = 12; offset < file.length; ) {
      const length = file.readUInt32LE(offset + 4)
      if (file.toString('latin1', offset, offset + 4) === 'ANMF') {
        const frame: string[] = []
        for (let inner = offset + 24; inner < offset + 8 + length; ) {
          frame.push(file.toString('latin1', inner, inner + 4))
          const size = file.readUInt32LE(inner + 4)
          inner += 8 + size + (size & 1)
        }
        types.push(frame)
      }
      offset += 8 + length + (length & 1)
    }
    expect(types).toHaveLength(3)
    expect(types[1]).toHaveLength(1)
    expect(types[2]).toEqual(['VP8L'])
    const decoded = await libwebpFrames(file)
    for (const [index, data] of inputs.entries())
      expect(psnr(data, decoded[index] ?? new Uint8Array(data.length))).toBeGreaterThan(34)
    const last = decoded[2] ?? new Uint8Array()
    for (let y = 40; y < 56; y++) {
      const row = (y * width + 40) * 4
      expect(last.subarray(row, row + 64)).toEqual(palette.subarray(row, row + 64))
    }
  })

  it('skips tiny gray changes around sparse motion without drifting', async () => {
    const width = 128
    const height = 96
    const count = 30
    const frames = Array.from({ length: count }, (_, step) => {
      const data = new Uint8Array(width * height * 4)
      for (let i = 0; i < width * height; i++) {
        // Half of the columns get one level brighter in every other frame.
        const value = 90 + (i % 32 < 16 ? step >> 1 : 0)
        data.set([value, value, value, 255], i * 4)
      }
      for (let y = 40; y < 56; y++) {
        for (let x = 0; x < 16; x++) data.set([250, 240, 20, 255], (y * width + x + 2 * step) * 4)
      }
      return { data, durationMs: 40 }
    })
    const encode = async (lossless: boolean) => {
      const chunks: Uint8Array[] = []
      const options = { width, height, quality: 75, lossless }
      for await (const chunk of encodeWebpAnimation(frames, options)) chunks.push(chunk)
      return libwebpFrames(Buffer.concat(chunks))
    }
    const lossy = await encode(false)
    expect(lossy).toHaveLength(count)
    for (const [index, frame] of lossy.entries()) {
      const source = frames[index]?.data ?? new Uint8Array()
      let maximum = 0
      for (let i = 0; i < 32 * width; i++)
        maximum = Math.max(maximum, Math.abs((frame[i * 4] ?? 0) - (source[i * 4] ?? 0)))
      expect(maximum).toBeLessThanOrEqual(5)
    }
    const exact = await encode(true)
    for (const [index, frame] of exact.entries())
      expect(same(frame, frames[index]?.data ?? new Uint8Array())).toBe(true)
  })

  it('passes lossy effort to the frame encoder', async () => {
    const width = 47
    const height = 33
    const data = Uint8Array.from({ length: width * height * 4 }, (_, i) =>
      i % 4 === 3 ? 255 : (i * 73) ^ (i >> 4),
    )
    const image = Image.fromRaw(data, { width, height, format: 'rgba8' })
    for (const effort of [0, 5]) {
      const chunks: Uint8Array[] = []
      for await (const chunk of encodeWebpAnimation([{ data, durationMs: 40 }], {
        width,
        height,
        quality: 80,
        lossless: false,
        effort,
      }))
        chunks.push(chunk)
      const animated = Buffer.concat(chunks)
      const still = await image.webp({ quality: 80, effort }).toBuffer()
      expect(animated.includes(still.subarray(12))).toBe(true)
      expect(await libwebpFrames(animated)).toHaveLength(1)
    }
  })

  it('supports lowMemory on lossy animation frames', async () => {
    const frames = syntheticFrames(64, 192, 3)
    const encode = async (lossless: boolean) => {
      const chunks: Uint8Array[] = []
      for await (const chunk of encodeWebpAnimation(frames, {
        width: 64,
        height: 192,
        lowMemory: true,
        lossless,
      }))
        chunks.push(chunk)
      return Buffer.concat(chunks)
    }
    await expect(encode(true)).rejects.toThrow(/requires lossy/)
    const output = await encode(false)
    expect(await libwebpFrames(output)).toHaveLength(3)
    const image = await Image.open(output, { animated: true })
    expect(await libwebpFrames(await image.webp({ lowMemory: true }).toBuffer())).toHaveLength(3)
  })

  it('writes lossless frames that libwebp decodes exactly', async () => {
    const frames = syntheticFrames(64, 32, 6)
    const chunks: Uint8Array[] = []
    for await (const chunk of encodeWebpAnimation(frames, {
      width: 64,
      height: 32,
      lossless: true,
      loop: 3,
    })) {
      chunks.push(chunk)
    }
    const output = Buffer.concat(chunks)
    const reference = await libwebpFrames(output)
    expect(reference).toHaveLength(6)
    for (const [index, frame] of frames.entries()) {
      expect(same(reference[index] ?? new Uint8Array(), frame.data)).toBe(true)
    }
    const decoded = await ourFrames(output)
    expect(decoded.animation.loop).toBe(3)
    expect(decoded.durations).toEqual(frames.map((frame) => frame.durationMs))
  })

  it('replaces dense changes without losing unchanged soft alpha or an odd edge', async () => {
    const width = 37
    const height = 31
    const frames = [0, 1, 2].map((step) => {
      const data = new Uint8Array(width * height * 4)
      for (let i = 0; i < width * height; i++) {
        const keep = i % 17 === 1
        data.set([keep ? 40 : 50 * step, i & 255, 90, keep ? 125 : 255], i * 4)
      }
      return { data, durationMs: 40 + step }
    })
    const chunks: Uint8Array[] = []
    for await (const chunk of encodeWebpAnimation(frames, { width, height, lossless: true })) {
      chunks.push(chunk)
    }
    const output = Buffer.concat(chunks)
    const expected = frames.map((frame) => Buffer.from(frame.data))
    expect((await libwebpFrames(output)).map((frame) => Buffer.from(frame))).toEqual(expected)
    expect((await ourFrames(output)).frames.map((frame) => Buffer.from(frame))).toEqual(expected)
  })

  it('converts an animated GIF to lossy WebP and back', async () => {
    const input = syntheticAnimatedGif()
    const webp = await (await Image.open(input, { animated: true }))
      .webp({ quality: 85 })
      .toBuffer()
    const source = await libwebpFrames(input)
    const reference = await libwebpFrames(webp)
    expect(reference).toHaveLength(12)
    for (const [index, frame] of source.entries()) {
      // Lossy VP8 subsamples chroma, which costs most on saturated flat-color edges.
      expect(psnr(frame, reference[index] ?? new Uint8Array())).toBeGreaterThan(26)
    }
    const gif = await (await Image.open(webp, { animated: true }))
      .resize({ width: 50 })
      .gif()
      .toBuffer()
    const metadata = await (await Image.open(gif)).metadata()
    expect({ frames: metadata.frames, width: metadata.width }).toEqual({ frames: 12, width: 50 })
  })

  it('rejects frames of the wrong size and invalid loop counts', async () => {
    const encode = async (data: Uint8Array) => {
      for await (const _chunk of encodeWebpAnimation([{ data, durationMs: 10 }], {
        width: 4,
        height: 4,
      })) {
        // Drain the generator.
      }
    }
    await expect(encode(new Uint8Array(10))).rejects.toThrow(/RGBA8 bytes/)
    const image = await Image.open(syntheticAnimatedGif(), { animated: true })
    expect(() => image.webp({ loop: -1 })).toThrow(/loop/)
  })
})
