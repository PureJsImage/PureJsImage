import { createHash } from 'node:crypto'
import { PNG } from 'pngjs'
import sharp from 'sharp'
import { describe, expect, it, vi } from 'vitest'
import { createWebpEncoder } from '../src/codecs/webp.ts'
import { boundedLosslessWebp, encodeAlphaImageStream } from '../src/codecs/webp-lossless-encode.ts'
import { boundedLossyWebp } from '../src/codecs/webp-lossy-encode.ts'
import { Uint8ArraySink } from '../src/sink.ts'
import { skewedWebpRgba } from './helpers/webp-skewed-rgba.ts'

import { Image } from './image-library.ts'

const sha256 = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex')

const writeRgbaPng = (
  width: number,
  height: number,
  pixel: (x: number, y: number) => readonly [number, number, number, number],
): Uint8Array => {
  const image = new PNG({ width, height })
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const offset = (y * width + x) * 4
      const [red, green, blue, alpha] = pixel(x, y)
      image.data[offset] = red
      image.data[offset + 1] = green
      image.data[offset + 2] = blue
      image.data[offset + 3] = alpha
    }
  }
  return PNG.sync.write(image)
}

const oddRgba = (): Uint8Array =>
  writeRgbaPng(257, 193, (x, y) => [x & 255, y & 255, (x * 17 + y * 31) & 255, (x + y) & 255])

const logoRgba = (width = 240, height = 96): Uint8Array =>
  writeRgbaPng(width, height, (x, y) => {
    const dx = x - width / 2
    const dy = y - height / 2
    const inside = (dx * dx) / (width * width * 0.2) + (dy * dy) / (height * height * 0.12) < 1
    return inside ? [20, 110 + ((x >>> 3) & 63), 210, 220] : [0, 0, 0, 0]
  })

const photoRgb = (): Uint8Array => {
  const width = 160
  const height = 120
  const output = new Uint8Array(width * height * 3)
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const offset = (y * width + x) * 3
      const texture = ((x * 29 + y * 17 + ((x * y) % 97)) & 31) - 16
      output[offset] = Math.max(0, Math.min(255, 40 + (x * 140) / width + texture))
      output[offset + 1] = Math.max(0, Math.min(255, 70 + (y * 110) / height - texture / 2))
      output[offset + 2] = Math.max(0, Math.min(255, 160 - (y * 80) / height + texture / 3))
    }
  }
  return output
}

const photoPng = (): Uint8Array => {
  const width = 160
  const height = 120
  const rgb = photoRgb()
  const image = new PNG({ width, height })
  for (let pixel = 0; pixel < width * height; pixel += 1) {
    image.data[pixel * 4] = rgb[pixel * 3] ?? 0
    image.data[pixel * 4 + 1] = rgb[pixel * 3 + 1] ?? 0
    image.data[pixel * 4 + 2] = rgb[pixel * 3 + 2] ?? 0
    image.data[pixel * 4 + 3] = 255
  }
  return PNG.sync.write(image)
}

const psnr = (expected: Uint8Array, actual: Uint8Array): number => {
  expect(actual.byteLength).toBe(expected.byteLength)
  let squaredError = 0
  for (let index = 0; index < expected.byteLength; index += 1) {
    const difference = (actual[index] ?? 0) - (expected[index] ?? 0)
    squaredError += difference * difference
  }
  if (squaredError === 0) return Number.POSITIVE_INFINITY
  return 10 * Math.log10((255 * 255 * expected.byteLength) / squaredError)
}

const sharpRgba = async (input: Uint8Array): Promise<Uint8Array> => {
  const { data } = await sharp(input).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
  return data
}

const webpChunk = (webp: Uint8Array, type: string): Uint8Array => {
  const view = new DataView(webp.buffer, webp.byteOffset, webp.byteLength)
  let offset = 12
  while (offset + 8 <= webp.byteLength) {
    const id = String.fromCharCode(...webp.subarray(offset, offset + 4))
    const size = view.getUint32(offset + 4, true)
    if (id === type) return webp.subarray(offset + 8, offset + 8 + size)
    offset += 8 + size + (size & 1)
  }
  throw new Error(`WebP has no ${type} chunk`)
}

const sample = (
  pixels: Uint8Array,
  width: number,
  x: number,
  y: number,
): readonly [number, number, number, number] => {
  const offset = (y * width + x) * 4
  return [
    pixels[offset] ?? 0,
    pixels[offset + 1] ?? 0,
    pixels[offset + 2] ?? 0,
    pixels[offset + 3] ?? 0,
  ]
}

describe('WebP encode baselines', { timeout: 30_000 }, () => {
  it('keeps a noisy gradient smooth without coding isolated weak AC levels', async () => {
    const width = 160
    const height = 128
    const pixels = Uint8Array.from({ length: width * height }, (_, i) => {
      const ramp = Math.floor((i % width) * 0.7 + Math.floor(i / width) * 0.4)
      return 30 + ramp + (((i * 17) ^ (i >> 3)) % 11)
    })
    const image = Image.fromRaw(pixels, { width, height, format: 'gray8' })
    for (const effort of [4, 6]) {
      const file = await image.webp({ quality: 80, effort }).toBuffer()
      // Nearest rounding needed 828 and 870 bytes at 37.93 and 37.96 dB.
      expect(file.length).toBeLessThan(650)
      expect(psnr(pixels, await sharp(file).greyscale().raw().toBuffer())).toBeGreaterThan(37.9)
    }
  })

  it('keeps the ordinary lossy bytes across flat and noisy blocks on odd RGB rows', async () => {
    const width = 97
    const height = 65
    const data = Uint8Array.from({ length: width * height * 3 }, (_, i) =>
      i % (width * 3) < 48 * 3 ? 128 : ((i * 19) ^ (i >> 5)) & 255,
    )
    const image = Image.fromRaw(data, { width, height, format: 'rgb8' })
    expect(sha256(await image.webp({ quality: 80 }).toBuffer())).toBe(
      'fdce30121f5d22d1d16d1a49abd91ae385577fcdddbc11e5fa8c45ea15420a4a',
    )
  })

  it('keeps the lossy photo and graphic bitstreams at two quantizer settings', async () => {
    for (const [source, low, high] of [
      [
        photoPng(),
        '1d33c3a0d0283e0d7f3c7d06769122faa0ff6f932824e2d75badf913600a175f',
        'd9a8e3874dc8672c3747e7bc54761faf365ee465a53878e02e5ecb7a0d2e617f',
      ],
      [
        logoRgba(),
        'c2f21b22480d5bb5453b48e06f6e730b8f593884de57f220ccbe1f714b589d64',
        '437f82d09b5dc97f58e3ca83fd1cb69161dd748c2d7614d381be646e992d6e44',
      ],
    ] as const) {
      const image = await Image.open(source)
      expect(sha256(await image.webp({ quality: 40 }).toBuffer())).toBe(low)
      expect(sha256(await image.webp({ quality: 80 }).toBuffer())).toBe(high)
    }
  })

  it('writes identical bounded and ordinary bytes at each lossy effort', async () => {
    for (const format of ['rgba8', 'gray8'] as const) {
      for (const width of [1, 37]) {
        const height = width === 1 ? 1 : 29
        const stride = format === 'rgba8' ? width * 4 : width
        const data = Uint8Array.from({ length: stride * height }, (_, i) => (i * 37) ^ (i >> 3))
        const image = Image.fromRaw(data, { width, height, format })
        const outputs = new Set<string>()
        for (let effort = 0; effort <= 6; effort++) {
          const plan = boundedLossyWebp(width, height, format, effort)
          const sink = new Uint8ArraySink()
          const writer = plan.create(sink, 80)
          await writer.write({ x: 0, y: 0, width, height, format, stride, data })
          await writer.finish()
          const file = await image.webp({ quality: 80, effort }).toBuffer()
          outputs.add(sha256(file))
          expect(file.equals(sink.toUint8Array())).toBe(true)
          expect(file.length).toBeLessThanOrEqual(plan.maxFileBytes)
          const decoded = await sharp(file).ensureAlpha().raw().toBuffer()
          const own = await (await Image.open(file)).toRaw({ format: 'rgba8' })
          expect(own.format === 'rgba8' && decoded.equals(own.data)).toBe(true)
          if (format === 'rgba8')
            expect(
              Buffer.from(decoded.filter((_, i) => i % 4 === 3)).equals(
                data.filter((_, i) => i % 4 === 3),
              ),
            ).toBe(true)
        }
        if (format === 'rgba8' && width === 37) expect(outputs.size).toBe(7)
      }
    }
  })

  it('bounds the size and error of quiet and busy luma texture in one picture', async () => {
    const width = 96
    const height = 64
    const data = Uint8Array.from({ length: width * height }, (_, i) => {
      const x = i % width
      const y = Math.floor(i / width)
      const texture = ((x * 29 + y * 17 + ((x * y) % 97)) & 63) - 32
      return 60 + x + texture * (x < 48 ? 0.25 : 1)
    })
    const image = Image.fromRaw(data, { width, height, format: 'gray8' })
    const file = await image.webp({ quality: 80 }).toBuffer()
    expect(file.length).toBeLessThanOrEqual(1260)
    expect(psnr(data, await sharp(file).greyscale().raw().toBuffer())).toBeGreaterThan(34)
    const refined = await image.webp({ quality: 80, effort: 6 }).toBuffer()
    expect(refined.length).toBeLessThan(1200)
    expect(psnr(data, await sharp(refined).greyscale().raw().toBuffer())).toBeGreaterThan(34.5)
  })

  it('keeps bounded and ordinary bytes equal after a long coefficient prefix', async () => {
    const width = 321
    const height = 257
    const format = 'gray8'
    const data = Uint8Array.from({ length: width * height }, (_, i) => (i * 37) ^ (i >> 3))
    const image = Image.fromRaw(data, { width, height, format })
    for (const quality of [85, 97, 85]) {
      const file = await image.webp({ quality }).toBuffer()
      const sink = new Uint8ArraySink()
      const writer = boundedLossyWebp(width, height, format).create(sink, quality)
      await writer.write({ x: 0, y: 0, width, height, stride: width, format, data })
      await writer.finish()
      expect(file.equals(sink.toUint8Array())).toBe(true)
    }
  })

  it('keeps fast lossy output stable when switching to the high quality search', async () => {
    const width = 97
    const height = 73
    const data = Uint8Array.from({ length: width * height * 3 }, (_, i) => {
      const x = Math.floor(i / 3) % width
      const y = Math.floor(i / (3 * width))
      return x < width / 2 ? 96 + (x >> 1) + ((x + y) % 7) + (i % 3) * 15 : (i * 37) ^ (i >> 3)
    })
    const image = Image.fromRaw(data, { width, height, format: 'rgb8' })
    const fast = await image.webp({ quality: 94, effort: 3 }).toBuffer()
    expect(sha256(fast)).toBe('ceeb2aa3209d864aff3504b312208e8f8260e3ca0ed6c147049da2df1dc28b54')
    const ordinary = await image.webp({ quality: 94 }).toBuffer()
    expect(ordinary.equals(fast)).toBe(false)
    expect(await image.webp({ quality: 94, effort: 3 }).toBuffer()).toEqual(fast)
    expect(await image.webp({ quality: 94, effort: 4 }).toBuffer()).toEqual(ordinary)
  })

  it('preserves fine color detail on a textured ramp at high quality', async () => {
    const width = 97
    const height = 73
    const data = Uint8Array.from({ length: width * height * 3 }, (_, i) => {
      const pixel = Math.floor(i / 3)
      const x = pixel % width
      const y = Math.floor(pixel / width)
      const texture = ((x * 29 + y * 17 + ((x * y) % 97)) & 31) - 16
      return 96 + (x >> 2) + (y >> 2) + texture + (i % 3 === 1 ? (x ^ y) & 14 : 0)
    })
    const image = Image.fromRaw(data, { width, height, format: 'rgb8' })
    const file = await image.webp({ quality: 94 }).toBuffer()
    const decoded = await sharp(file).raw().toBuffer()
    expect(psnr(data, decoded)).toBeGreaterThan(39.7)
    const own = await (await Image.open(file)).toRaw({ format: 'rgba8' })
    expect(
      own.format === 'rgba8' && (await sharp(file).ensureAlpha().raw().toBuffer()).equals(own.data),
    ).toBe(true)
    expect(sha256(file)).toBe('3a66be0a22b122a19f72356f5d1918cf51650c9b53078a39f411df15a69aecc6')
  })

  it('keeps effort 6 isolated from default quantizer caches and preserves alpha across bands', async () => {
    const photo = await Image.open(photoPng())
    const ordinary = await photo.webp({ quality: 80 }).toBuffer()
    const optimized = await photo.webp({ quality: 80, effort: 6 }).toBuffer()
    expect(optimized).not.toEqual(ordinary)
    expect(psnr(photoRgb(), await sharp(optimized).removeAlpha().raw().toBuffer())).toBeGreaterThan(
      27,
    )
    // All efforts share the quantizer cache at the same quality.
    for (const effort of [0, 1, 2, 3, 5]) {
      const file = await photo.webp({ quality: 80, effort }).toBuffer()
      expect(file.equals(ordinary)).toBe(false)
      expect(psnr(photoRgb(), await sharp(file).removeAlpha().raw().toBuffer())).toBeGreaterThan(27)
    }
    expect(await photo.webp({ quality: 80, effort: 4 }).toBuffer()).toEqual(ordinary)
    expect(await photo.webp({ quality: 80, effort: 6 }).toBuffer()).toEqual(optimized)
    expect(await photo.webp({ quality: 80 }).toBuffer()).toEqual(ordinary)
    const source = oddRgba()
    const input = await Image.open(source)
    const alpha = await sharp(source).extractChannel('alpha').raw().toBuffer()
    for (const lowMemory of [false, true]) {
      const encoded = await input.webp({ quality: 75, effort: 6, lowMemory }).toBuffer()
      expect(await sharp(encoded).extractChannel('alpha').raw().toBuffer()).toEqual(alpha)
      expect(await input.encode('webp', { quality: 75, effort: 6, lowMemory }).toBuffer()).toEqual(
        encoded,
      )
    }
    expect(() => photo.webp({ effort: 7 })).toThrow(/effort/)
  })

  it('uses ordinary modes for smooth ramps and uncorrelated noise at effort 6', async () => {
    const width = 128
    const height = 128
    for (const noise of [false, true]) {
      let seed = 54
      const data = Uint8Array.from({ length: width * height * 3 }, (_, i) => {
        const pixel = Math.floor(i / 3)
        seed = (Math.imul(22695477, seed) + 1) >>> 0
        return noise ? seed >>> 24 : (pixel % width) + Math.floor(pixel / width)
      })
      const image = Image.fromRaw(data, { width, height, format: 'rgb8' })
      const ordinary = await image.webp({ quality: 80, effort: 4 }).toBuffer()
      const high = await image.webp({ quality: 80, effort: 6 }).toBuffer()
      expect(Buffer.from(high).equals(ordinary)).toBe(true)
    }
  })

  it('encodes deterministic lossy and lossless bitstreams for the same pixels', async () => {
    const source = oddRgba()
    const image = await Image.open(source)
    const lossyFirst = await image.webp({ quality: 80 }).toBuffer()
    const lossySecond = await image.webp({ quality: 80 }).toBuffer()
    const losslessFirst = await image.webp({ lossless: true }).toBuffer()
    const losslessSecond = await image.webp({ lossless: true }).toBuffer()
    expect(lossyFirst).toEqual(lossySecond)
    expect(losslessFirst).toEqual(losslessSecond)
  })

  it('keeps lossy quality monotonic in size and reconstruction', async () => {
    const image = await Image.open(photoPng())
    const low = await image.webp({ quality: 30 }).toBuffer()
    const mid = await image.webp({ quality: 60 }).toBuffer()
    const high = await image.webp({ quality: 90 }).toBuffer()
    expect(low.byteLength).toBeLessThan(mid.byteLength)
    expect(mid.byteLength).toBeLessThan(high.byteLength)
    const source = photoRgb()
    const lowPsnr = psnr(source, await sharp(low).removeAlpha().raw().toBuffer())
    const highPsnr = psnr(source, await sharp(high).removeAlpha().raw().toBuffer())
    expect(highPsnr).toBeGreaterThan(lowPsnr)
    expect(highPsnr).toBeGreaterThan(28)
  })

  it('preserves thin panel lines without coding extra blocks at a missed sample phase', async () => {
    const source = writeRgbaPng(513, 273, (x, y) => {
      if (x % 32 === 0 || y % 32 === 0) return [245, 245, 245, 255]
      return [((x >> 5) * 23 + (y >> 5) * 27) & 255, 170, (x >> 5) * 12, 255]
    })
    const encoded = await (await Image.open(source)).webp({ quality: 75 }).toBuffer()
    const oracle = await sharp(encoded).removeAlpha().raw().toBuffer()
    const original = await sharp(source).removeAlpha().raw().toBuffer()
    expect(psnr(original, oracle)).toBeGreaterThan(27)
    expect(encoded.length).toBeLessThan(5400)
  })

  it('round-trips lossless RGBA, including odd dimensions and transparent corners', async () => {
    const source = oddRgba()
    const encoded = await (await Image.open(source)).webp({ lossless: true }).toBuffer()
    const ours = PNG.sync.read(await (await Image.open(encoded)).png().toBuffer())
    const oracle = await sharpRgba(encoded)
    expect(ours.data).toEqual(PNG.sync.read(Buffer.from(source)).data)
    expect(oracle).toEqual(ours.data)
    expect(sample(ours.data, 257, 0, 0)).toEqual([0, 0, 0, 0])
    expect(sample(ours.data, 257, 64, 48)).toEqual([64, 48, 16, 112])
    expect(sample(ours.data, 257, 128, 96)).toEqual([128, 96, 32, 224])
    expect(sample(ours.data, 257, 256, 192)).toEqual([0, 192, 64, 192])
  })

  it('keeps skewed lossless histograms compact without changing transparent RGB', async () => {
    const { data, width, height } = skewedWebpRgba()
    const source = Image.fromRaw(data, { width, height, format: 'rgba8' })
    // Fixed-width fallback previously needed 139,478 bytes at effort 0.
    const encoded = await source.webp({ lossless: true, effort: 0 }).toBuffer()
    expect(encoded.byteLength).toBeLessThan(105_000)
    const decoded = await (await Image.open(encoded)).toRaw()
    if (decoded.format !== 'rgba8') throw new Error('Expected straight RGBA8 pixels')
    expect(Buffer.compare(decoded.data, data)).toBe(0)
    expect(Buffer.compare(await sharpRgba(encoded), data)).toBe(0)
  })

  it('keeps pinned lossless bitstreams for the official logo and odd RGBA fixtures', async () => {
    const logo = await (await Image.open(logoRgba(1200, 480))).webp({ lossless: true }).toBuffer()
    expect(logo.byteLength).toBe(1906)
    expect(sha256(logo)).toBe('bc9c860886661a95e30c89819ec968fbdeb3bd835a781b2d2d17a925aa40cfb5')
    const logoPixels = await sharpRgba(logo)
    const logoDecoded = PNG.sync.read(await (await Image.open(logo)).png().toBuffer())
    expect(logoDecoded.data).toEqual(logoPixels)
    expect(sample(logoDecoded.data, 1200, 0, 0)).toEqual([0, 0, 0, 0])

    const odd = await (await Image.open(oddRgba())).webp({ lossless: true }).toBuffer()
    expect(odd.byteLength).toBe(1856)
    expect(sha256(odd)).toBe('05a554feec0420594d81a439ea9ff27ed7f0c2db0493c137d2c5a321ef6bbd36')
    const oddDecoded = PNG.sync.read(await (await Image.open(odd)).png().toBuffer())
    expect(await sharpRgba(odd)).toEqual(oddDecoded.data)
  })

  it('round-trips the production-style logo through lossless WebP exactly', async () => {
    const source = logoRgba()
    const encoded = await (await Image.open(source)).webp({ lossless: true }).toBuffer()
    const decoded = PNG.sync.read(await (await Image.open(encoded)).png().toBuffer())
    expect(decoded.data).toEqual(PNG.sync.read(Buffer.from(source)).data)
    expect(await sharpRgba(encoded)).toEqual(decoded.data)
    expect(sample(decoded.data, 240, 0, 0)).toEqual([0, 0, 0, 0])
    expect(sample(decoded.data, 240, 120, 48)).toEqual([20, 125, 210, 220])
    expect(sample(decoded.data, 240, 100, 40)).toEqual([20, 122, 210, 220])
  })

  it('preserves lossy alpha and stays near the source RGB', async () => {
    const source = logoRgba()
    const encoded = await (await Image.open(source)).webp({ quality: 80 }).toBuffer()
    const decoded = await sharpRgba(encoded)
    const corner = sample(decoded, 240, 0, 0)
    expect(corner[3]).toBe(0)
    expect(corner[0]).toBeLessThanOrEqual(8)
    expect(corner[1]).toBeLessThanOrEqual(8)
    expect(corner[2]).toBeLessThanOrEqual(8)
    const center = sample(decoded, 240, 120, 48)
    expect(Math.abs(center[0] - 20)).toBeLessThanOrEqual(18)
    expect(Math.abs(center[1] - 125)).toBeLessThanOrEqual(18)
    expect(Math.abs(center[2] - 210)).toBeLessThanOrEqual(18)
    expect(center[3]).toBe(220)
  })

  it.each(['repeated tiles', 'noisy fade', 'shaded strip'])(
    'compares alpha searches for %s',
    async (shape) => {
      const strip = shape === 'shaded strip'
      const width = strip ? 480 : 256
      const height = strip ? 48 : 192
      const data = new Uint8Array(width * height * 4)
      let seed = 1
      for (let i = 0; i < width * height; i++) {
        const x = i % (strip ? 48 : 64)
        const y = Math.floor(i / width) % 64
        if (strip) {
          if (x < 16 && y < 16) data[i * 4 + 3] = ((x * y * 37 + 3 * x + y) % 24) + (x + y) * 3
          continue
        }
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
        data[i * 4 + 3] =
          shape === 'noisy fade'
            ? (seed >>> 16) % 17
            : x < 18 && y < 18
              ? x * 17 + y * 73 + x * y * 31
              : 0
      }
      const image = Image.fromRaw(data, { width, height, format: 'rgba8' })
      const file = await image.webp({ quality: 80 }).toBuffer()
      const chunk = webpChunk(file, 'ALPH')
      expect(chunk.length).toBeLessThan(shape === 'noisy fade' ? 26000 : 500)
      const alpha = data.filter((_, i) => i % 4 === 3)
      const bounded = encodeAlphaImageStream(alpha, width, height, undefined, true)
      expect(chunk[0]).toBe(bounded.header)
      expect(Buffer.from(chunk.subarray(1)).equals(bounded.data)).toBe(true)
      const decoded = await sharpRgba(file)
      const own = await (await Image.open(file)).toRaw({ format: 'rgba8' })
      for (let i = 3; i < data.length; i += 4)
        if (decoded[i] !== data[i] || own.data[i] !== data[i]) throw Error('alpha mismatch')
    },
  )

  it('compresses lossy alpha losslessly with VP8L', async () => {
    const source = logoRgba(1200, 480)
    const encoded = await (await Image.open(source)).webp({ quality: 80 }).toBuffer()
    const alpha = webpChunk(encoded, 'ALPH')
    expect(alpha[0]).toBe(1)
    expect(alpha.byteLength).toBeLessThan(4096)
    const expected = PNG.sync.read(Buffer.from(source)).data
    const fromLibwebp = await sharpRgba(encoded)
    const fromPureJsImage = PNG.sync.read(
      Buffer.from(await (await Image.open(encoded)).png().toBuffer()),
    ).data
    for (let pixel = 0; pixel < 1200 * 480; pixel += 1) {
      const offset = pixel * 4 + 3
      if (fromLibwebp[offset] !== expected[offset] || fromPureJsImage[offset] !== expected[offset])
        throw new Error(`alpha differs at pixel ${pixel}`)
    }
  })

  it('preserves smooth and hard alpha edges across odd rows in large masks', async () => {
    const width = 513
    const height = 385
    for (const smooth of [true, false]) {
      const data = new Uint8Array(width * height * 4)
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          data[(y * width + x) * 4 + 3] = smooth ? (x + y * 3) & 255 : x > y ? 255 : 0
        }
      }
      const image = Image.fromRaw(data, { width, height, format: 'rgba8' })
      const encoded = await image.webp({ quality: 80 }).toBuffer()
      expect(webpChunk(encoded, 'ALPH')[0]).toBe(smooth ? 5 : 1)
      const decoded = await (await Image.open(encoded)).toRaw({ format: 'rgba8' })
      const reference = await sharpRgba(encoded)
      for (let i = 3; i < data.length; i += 4) {
        if (reference[i] !== data[i] || decoded.data[i] !== data[i]) throw new Error('alpha')
      }
    }
  })

  it('packs diagonal and radial fades without changing their alpha', async () => {
    const width = 300
    const height = 200
    for (const radial of [false, true]) {
      const data = new Uint8Array(width * height * 4).fill(200)
      for (let y = 0; y < height; y++)
        for (let x = 0; x < width; x++) {
          const level = radial ? Math.min(1, Math.hypot(x - 150, y - 100) / 150) : (x + y) / 500
          data[4 * (y * width + x) + 3] = Math.round(255 * level)
        }
      const file = await Image.fromRaw(data, { width, height, format: 'rgba8' })
        .webp({ quality: 80 })
        .toBuffer()
      expect(webpChunk(file, 'ALPH').length).toBeLessThan(radial ? 4400 : 100)
      const own = await (await Image.open(file)).toRaw({ format: 'rgba8' })
      const reference = await sharpRgba(file)
      for (let i = 3; i < data.length; i += 4)
        if (reference[i] !== data[i] || own.data[i] !== data[i]) throw Error('alpha mismatch')
    }
  })

  it('predicts before building the lossless palette for a fade with hidden color', async () => {
    const width = 300
    const height = 200
    const data = new Uint8Array(width * height * 4).fill(200)
    for (let i = 0; i < width * height; i++)
      data[i * 4 + 3] = Math.round((255 * ((i % width) + Math.floor(i / width))) / (width + height))
    const image = Image.fromRaw(data, { width, height, format: 'rgba8' })
    for (const effort of [4, 6]) {
      const file = await image.webp({ lossless: true, effort }).toBuffer()
      expect(file.length).toBeLessThan(160)
      expect(Buffer.from(await sharpRgba(file)).equals(data)).toBe(true)
      expect(
        Buffer.from((await (await Image.open(file)).toRaw({ format: 'rgba8' })).data).equals(data),
      ).toBe(true)
    }
  })

  it('keeps repeated screen colors in the wide cache with a bounded writer', async () => {
    const width = 320
    const height = 240
    const data = new Uint8Array(width * height * 3)
    let seed = 1
    for (let y = 0; y < height; y += 4) {
      for (let x = 0; x < width; x += 4) {
        seed = (Math.imul(1664525, seed) + 1013904223) >>> 0
        const color = seed >>> 23
        for (let j = y; j < y + 4; j++)
          for (let i = x; i < x + 4; i++)
            data.set([color, color >>> 1, color * 37], (j * width + i) * 3)
      }
    }
    const sink = new Uint8ArraySink()
    const plan = boundedLosslessWebp(width, height, 'rgb8')
    const writer = plan.create(sink)
    await writer.write({ x: 0, y: 0, width, height, format: 'rgb8', stride: width * 3, data })
    await writer.finish()
    const file = sink.toUint8Array()
    expect(file.length).toBeLessThan(10500)
    expect(file.length).toBeLessThanOrEqual(plan.maxFileBytes)
    const ordinary = await Image.fromRaw(data, { width, height, format: 'rgb8' })
      .webp({ lossless: true })
      .toBuffer()
    expect(Buffer.from(file).equals(ordinary)).toBe(true)
    expect((await sharp(file).removeAlpha().raw().toBuffer()).equals(data)).toBe(true)
  })

  it('predicts changing rows in a translucent icon with long horizontal runs', async () => {
    const source = writeRgbaPng(128, 128, (x, y) => [
      y + (x < 3 ? 30 : x < 64 ? 60 : 0),
      y + 30,
      220 - y,
      160,
    ])
    const input = await Image.open(source)
    const expected = PNG.sync.read(Buffer.from(source)).data
    for (const effort of [4, 6]) {
      const file = await input.webp({ lossless: true, effort }).toBuffer()
      expect(file.length).toBeLessThan(128)
      expect(Buffer.from(await sharpRgba(file)).equals(expected)).toBe(true)
    }
  })

  it('keeps prediction when rare colors exceed a gray palette', async () => {
    const width = 257
    const height = 127
    const data = Buffer.alloc(width * height * 4)
    for (let i = 0; i < width * height; i++) {
      const x = i % width
      const level = ((x >> 3) * 7 + (Math.floor(i / width) >> 2) * 17) & 255
      data.set([level, level, x === 0 ? 99 : level, 255], i * 4)
    }
    for (const effort of [4, 6]) {
      const file = await Image.fromRaw(data, { width, height, format: 'rgba8' })
        .webp({ lossless: true, effort })
        .toBuffer()
      expect(file.length).toBeLessThanOrEqual(230)
      expect(Buffer.from(await sharpRgba(file)).equals(data)).toBe(true)
    }
  })

  it('losslessly encodes repeated pixels across the VP8L match length limit', async () => {
    for (const width of [4096, 4097, 4098, 8195]) {
      const source = writeRgbaPng(width, 2, (x, y) =>
        x === width - 1 ? [31, 179, 240, 255] : [70, 40 + y, 25, 255],
      )
      const expected = PNG.sync.read(Buffer.from(source)).data
      const encoded = await (await Image.open(source))
        .webp({ lossless: true, effort: 0 })
        .toBuffer()
      expect(sha256(await sharpRgba(encoded))).toBe(sha256(expected))
    }
  })

  it('prices the complete token stream of a small icon without changing its pixels', async () => {
    const width = 64
    const data = new Uint8Array(width * width * 4)
    for (let y = 0; y < width; y++)
      for (let x = 0; x < width; x++) data.set([x * 8, y * 8, x * y, 128], (y * width + x) * 4)
    const image = Image.fromRaw(data, { width, height: width, format: 'rgba8' })
    const file = await image.webp({ quality: 80 }).toBuffer()
    // The unmodified opaque color plane has the same quantizers and modes.
    const rgb = data.filter((_, index) => index % 4 !== 3)
    const opaque = await Image.fromRaw(rgb, { width, height: width, format: 'rgb8' })
      .webp({ quality: 80 })
      .toBuffer()
    expect(webpChunk(file, 'VP8 ').length).toBeLessThan(webpChunk(opaque, 'VP8 ').length)
    const expected = await sharpRgba(opaque)
    for (let i = 3; i < expected.length; i += 4) expected[i] = 128
    expect(Buffer.from(await sharpRgba(file)).equals(expected)).toBe(true)
  })

  it('uses short code tables for a two-color 16 pixel icon', async () => {
    const source = writeRgbaPng(16, 16, (x, y) => [200, 200, 200, x > y ? 255 : 0])
    const image = await Image.open(source)
    const expected = PNG.sync.read(Buffer.from(source)).data
    const lossless = await image.webp({ lossless: true }).toBuffer()
    expect(lossless.length).toBeLessThanOrEqual(48)
    expect(Buffer.from(await sharpRgba(lossless)).equals(expected)).toBe(true)
    const lossy = await image.webp({ quality: 80 }).toBuffer()
    expect(webpChunk(lossy, 'ALPH').length).toBeLessThanOrEqual(21)
    const raw = await (await Image.open(lossy)).toRaw({ format: 'rgba8' })
    if (raw.format !== 'rgba8') throw Error('Expected RGBA8 icon')
    expect(Buffer.from(await sharpRgba(lossy)).equals(raw.data)).toBe(true)
    for (let i = 3; i < expected.length; i += 4)
      if (raw.data[i] !== expected[i]) throw Error('alpha mismatch')
  })

  it('keeps tiled prediction exact along a curved edge in the bounded writer', async () => {
    const width = 151
    const height = 137
    const data = new Uint8Array(width * height * 4).fill(90)
    for (let y = 0; y < height; y++)
      for (let x = 0; x < width; x++) {
        const radius = Math.hypot(x - 75, y - 68)
        data[(y * width + x) * 4 + 3] = Math.round(Math.max(0, Math.min(255, (55 - radius) * 22)))
      }
    const sink = new Uint8ArraySink()
    const writer = boundedLossyWebp(width, height, 'rgba8').create(sink)
    await writer.write({ x: 0, y: 0, width, height, format: 'rgba8', stride: 4 * width, data })
    await writer.finish()
    const file = sink.toUint8Array()
    const chunk = webpChunk(file, 'ALPH')
    expect(chunk[0]).toBe(1)
    expect((chunk[1] ?? 0) & 7).toBe(1)
    const expected = await Image.fromRaw(data, { width, height, format: 'rgba8' })
      .webp({ quality: 80 })
      .toBuffer()
    expect(Buffer.from(file).equals(expected)).toBe(true)
    const decoded = await sharpRgba(file)
    for (let i = 3; i < data.length; i += 4)
      if (decoded[i] !== data[i]) throw Error('alpha mismatch')
  })

  it('skips the large match table for a tiny alpha palette', () => {
    const alpha = Uint8Array.from({ length: 256 }, (_, i) => (i % 16 > i >> 4 ? 255 : 0))
    const fills = vi.spyOn(Int32Array.prototype, 'fill')
    try {
      const stream = encodeAlphaImageStream(alpha, 16, 16)
      expect(stream.data.length).toBeLessThanOrEqual(20)
      expect(
        fills.mock.contexts.some((table) => table instanceof Int32Array && table.length >= 65536),
      ).toBe(false)
    } finally {
      fills.mockRestore()
    }
  })

  it('packs repeated alpha steps that wrap past 255', async () => {
    const width = 2048
    const height = 8
    const data = new Uint8Array(width * height * 4).fill(90)
    for (let y = 0; y < height; y++)
      for (let x = 0; x < width; x++)
        data[(y * width + x) * 4 + 3] = (y % 5) * 19 + Math.floor(x / 3) * 139
    for (const lossless of [true, false]) {
      const file = await Image.fromRaw(data, { width, height, format: 'rgba8' })
        .webp({ lossless, effort: 4 })
        .toBuffer()
      expect(file.length).toBeLessThan(300)
      const decoded = await sharpRgba(file)
      if (lossless) expect(Buffer.from(decoded).equals(data)).toBe(true)
      else
        for (let i = 3; i < data.length; i += 4)
          if (decoded[i] !== data[i]) throw Error('alpha mismatch')
    }
  })

  it('keeps a flat color with a changing angular gradient compact', async () => {
    const width = 151
    const height = 155
    const data = new Uint8Array(width * height * 4).fill(90)
    for (let y = 0; y < height; y++)
      for (let x = 0; x < width; x++) {
        const angle = Math.atan2(Math.abs(y - height * 0.55), Math.abs(x - width * 0.43))
        data[(y * width + x) * 4 + 3] = 120 + 113 * Math.sin(8 * angle)
      }
    const fills = vi.spyOn(Int32Array.prototype, 'fill')
    try {
      const file = await Image.fromRaw(data, { width, height, format: 'rgba8' })
        .webp({ lossless: true, effort: 4 })
        .toBuffer()
      expect(file.length).toBeLessThan(7800)
      expect(
        fills.mock.contexts.some((table) => table instanceof Int32Array && table.length > 65536),
      ).toBe(false)
      expect(Buffer.from(await sharpRgba(file)).equals(data)).toBe(true)
    } finally {
      fills.mockRestore()
    }
  })

  it('follows a soft shadow around corners without changing opacity', async () => {
    const source = writeRgbaPng(300, 200, (x, y) => {
      const d = Math.max(Math.abs(x - 150) - 100, Math.abs(y - 100) - 200 / 3, 0)
      return [200, 200, 200, Math.round(255 * Math.exp((-d * d) / 800))]
    })
    const file = await (await Image.open(source)).webp({ quality: 80 }).toBuffer()
    expect(webpChunk(file, 'ALPH').length).toBeLessThanOrEqual(312)
    const expected = PNG.sync.read(Buffer.from(source)).data
    const decoded = await sharpRgba(file)
    const own = await (await Image.open(file)).toRaw({ format: 'rgba8' })
    for (let i = 3; i < expected.length; i += 4)
      if (decoded[i] !== expected[i] || own.data[i] !== expected[i]) throw Error('alpha mismatch')
  })

  it('encodes row boundaries in compressed alpha like an effort-zero gray VP8L stream', async () => {
    for (const [width, height] of [
      [1, 161],
      [35, 21],
      [129, 65],
    ] as const) {
      const alpha = (x: number, y: number): number => ((x >>> 2) * 51 + y * 13 + 71) & 255
      const source = writeRgbaPng(width, height, (x, y) => [90, 120, 150, alpha(x, y)])
      const gray = writeRgbaPng(width, height, (x, y) => {
        const value = alpha(x, y)
        return [value, value, value, 255]
      })
      const lossy = await (await Image.open(source)).webp({ quality: 80 }).toBuffer()
      const reference = await (await Image.open(gray))
        .webp({ lossless: true, effort: 0 })
        .toBuffer()
      const chunk = webpChunk(lossy, 'ALPH')
      expect(chunk[0]).toBe(1)
      expect(chunk.subarray(1)).toEqual(webpChunk(reference, 'VP8L').subarray(5))
    }
  })

  it('keeps raw lossy alpha when compression would not shrink it', async () => {
    let state = 0x12345678
    const noise = (): number => {
      state = (Math.imul(state, 1_103_515_245) + 12_345) >>> 0
      return state >>> 24
    }
    const source = writeRgbaPng(64, 64, () => [90, 120, 150, noise()])
    const encoded = await (await Image.open(source)).webp({ quality: 80 }).toBuffer()
    const alpha = webpChunk(encoded, 'ALPH')
    expect(alpha[0]).toBe(0)
    expect(alpha.byteLength).toBe(1 + 64 * 64)
    const expected = PNG.sync.read(Buffer.from(source)).data
    const decoded = await sharpRgba(encoded)
    for (let pixel = 0; pixel < 64 * 64; pixel += 1) {
      expect(decoded[pixel * 4 + 3]).toBe(expected[pixel * 4 + 3])
    }
  })

  it('encodes a resized photograph with stable samples', async () => {
    const photograph = writeRgbaPng(640, 480, (x, y) => {
      const texture = ((x * 29 + y * 17 + ((x * y) % 97)) & 31) - 16
      return [
        Math.max(0, Math.min(255, Math.round(40 + (x * 140) / 640 + texture))),
        Math.max(0, Math.min(255, Math.round(70 + (y * 110) / 480 - texture / 2))),
        Math.max(0, Math.min(255, Math.round(160 - (y * 80) / 480 + texture / 3))),
        255,
      ]
    })
    const jpeg = await (await Image.open(photograph)).jpeg({ quality: 90 }).toBuffer()
    const encoded = await (await Image.open(jpeg))
      .resize({ width: 320 })
      .webp({ quality: 80 })
      .toBuffer()
    const decoded = await sharpRgba(encoded)
    const points = [
      { x: 0, y: 0, rgb: [42, 69, 156] },
      { x: 80, y: 60, rgb: [76, 97, 140] },
      { x: 160, y: 120, rgb: [110, 125, 120] },
      { x: 240, y: 180, rgb: [144, 153, 102] },
      { x: 319, y: 239, rgb: [178, 178, 78] },
    ]
    for (const point of points) {
      const actual = sample(decoded, 320, point.x, point.y)
      for (let channel = 0; channel < 3; channel += 1) {
        expect(Math.abs((actual[channel] ?? 0) - (point.rgb[channel] ?? 0))).toBeLessThanOrEqual(20)
      }
      expect(actual[3]).toBe(255)
    }
    const ours = PNG.sync.read(await (await Image.open(encoded)).png().toBuffer())
    expect(psnr(decoded, ours.data)).toBeGreaterThan(35)
  })
})

describe('lossy WebP band storage', () => {
  it('fills opaque bands after a translucent first band', async () => {
    const width = 17
    const height = 49
    const data = new Uint8Array(width * height * 4).fill(255)
    for (let i = 3; i < width * 16 * 4; i += 4) data[i] = 87
    const encoded = await Image.fromRaw(data, { width, height, format: 'rgba8' })
      .webp({ quality: 80 })
      .toBuffer()
    const rgba = await sharpRgba(encoded)
    expect(rgba.filter((_, i) => i % 4 === 3)).toEqual(
      Buffer.from(data.filter((_, i) => i % 4 === 3)),
    )
  })

  it.each(['rgb8', 'rgba8', 'gray8'] as const)(
    'handles odd block splits and independent %s streams',
    async (format) => {
      const width = 33
      const height = 417
      const channels = format === 'gray8' ? 1 : format === 'rgb8' ? 3 : 4
      const stride = width * channels + 7
      const encode = async (quality: number, step: number) => {
        const sink = new Uint8ArraySink()
        const encoder = await createWebpEncoder(sink, {
          width,
          height,
          pixelFormat: format,
          options: { quality, lowMemory: true },
        })
        const data = new Uint8Array(stride * step)
        for (let y = 0; y < height; y += step) {
          const count = Math.min(height - y, step)
          for (let row = 0; row < count; row++)
            for (let x = 0; x < width; x++) {
              const offset = row * stride + x * channels
              for (let c = 0; c < channels; c++)
                data[offset + c] =
                  c === 3 ? (row + y < 300 ? 255 : 99) : ((row + y) >>> 2) + x + c * 16
            }
          await encoder.write({ x: 0, y, width, height: count, format, stride, data })
          data.fill(0)
        }
        await encoder.finish()
        return sink.toUint8Array()
      }
      const [a, b] = await Promise.all([encode(80, 13), encode(60, 1)])
      expect(a).toEqual(await encode(80, height))
      expect(b).toEqual(await encode(60, 143))
      const pixels = await sharpRgba(a)
      expect(pixels.length).toBe(width * height * 4)
      for (const y of [0, 127, 128, 143, 144, 255, 256, 299, 300, 416]) {
        const i = y * width * 4
        expect(Math.abs((pixels[i] ?? 0) - (y >>> 2))).toBeLessThan(14)
        expect(pixels[i + 3]).toBe(format === 'rgba8' && y >= 300 ? 99 : 255)
      }
    },
  )
  it('accepts lowMemory only for lossy WebP and preserves alpha across bands', async () => {
    const png = oddRgba()
    const image = await Image.open(png)
    expect(() => image.webp({ lowMemory: true, lossless: true })).toThrow(/lossy/)
    expect(() => image.encode('webp', { lowMemory: true, lossless: true })).toThrow(/lossy/)
    const output = await image.webp({ lowMemory: true }).toBuffer()
    expect(sha256(await image.encode('webp', { lowMemory: true }).toBuffer())).toBe(sha256(output))
    const rgba = await sharpRgba(output)
    expect(rgba.filter((_, i) => i % 4 === 3)).toEqual(
      PNG.sync.read(Buffer.from(png)).data.filter((_, i) => i % 4 === 3),
    )
  })
})

describe('bounded WebP writers', () => {
  it('writes the ordinary partition bytes across pages and refuses a short cap before writing', async () => {
    const width = 289
    const height = 193
    let seed = 344
    const data = Uint8Array.from({ length: width * height * 3 }, () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
      return seed >>> 24
    })
    const plan = boundedLossyWebp(width, height, 'rgb8', 4)
    const chunks: Uint8Array[] = []
    const sink = {
      async write(chunk: Uint8Array) {
        chunks.push(chunk)
      },
      async close() {},
      async abort() {},
    }
    const ordinary = new Uint8ArraySink()
    const reference = await createWebpEncoder(ordinary, {
      width,
      height,
      pixelFormat: 'rgb8',
      options: { quality: 100 },
    })
    const writer = plan.create(sink, 100)
    const short = boundedLossyWebp(width, height, 'rgb8', 4, 1).create(sink, 100)
    for (const encoder of [reference, writer, short]) {
      for (let y = 0; y < height; y += 13) {
        await encoder.write({
          x: 0,
          y,
          width,
          height: Math.min(13, height - y),
          format: 'rgb8',
          stride: 3 * width,
          data: data.subarray(3 * width * y),
        })
      }
    }
    await expect(short.finish()).rejects.toMatchObject({
      code: 'LIMIT_EXCEEDED',
      details: { stage: 'encode', bytesWritten: 0 },
    })
    expect(chunks).toHaveLength(0)
    await reference.finish()
    await writer.finish()
    const file = Buffer.concat(chunks)
    expect(chunks.some((c) => c.byteLength === 65536)).toBe(true)
    expect(file.byteLength).toBeLessThanOrEqual(plan.maxFileBytes)
    expect(file.equals(ordinary.toUint8Array())).toBe(true)
  })

  it('keeps raw and compressed alpha and both lossless candidates byte exact', async () => {
    const width = 131
    const height = 145
    let seed = 34
    for (const raw of [true, false]) {
      const data = Uint8Array.from({ length: width * height * 4 }, (_, i) => {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
        if (i % 4 === 3) return raw ? seed >>> 24 : i < 128 * width * 4 ? 255 : 0
        return Math.floor(i / 16) + (i % 4)
      })
      for (const lossless of [false, true]) {
        const plan = lossless
          ? boundedLosslessWebp(width, height, 'rgba8', 6)
          : boundedLossyWebp(width, height, 'rgba8', 6)
        const sink = new Uint8ArraySink()
        const writer = plan.create(sink)
        await writer.write({ x: 0, y: 0, width, height, format: 'rgba8', stride: 4 * width, data })
        await writer.finish()
        const file = Buffer.from(sink.toUint8Array())
        const ordinary = await Image.fromRaw(data, { width, height, format: 'rgba8' })
          .webp({ lossless, effort: 6 })
          .toBuffer()
        expect(file.equals(ordinary)).toBe(true)
        expect(file.byteLength).toBeLessThanOrEqual(plan.maxFileBytes)
        const decoded = await sharp(file).ensureAlpha().raw().toBuffer()
        if (lossless) expect(decoded.equals(data)).toBe(true)
        else expect(file[38]).toBe(raw ? 0 : 5)
      }
    }
  })

  it('keeps the gray level of small pictures with one color', async () => {
    for (const effort of [0, 4]) {
      let bytes = 0
      for (let gray = 0; gray < 256; gray++) {
        const data = new Uint8Array(20 * 20 * 4).fill(gray)
        for (let i = 3; i < data.length; i += 4) data[i] = 255
        const file = await Image.fromRaw(data, { width: 20, height: 20, format: 'rgba8' })
          .webp({ lossless: false, effort })
          .toBuffer()
        bytes += file.byteLength
        const decoded = await sharp(file).ensureAlpha().raw().toBuffer()
        // The first block was off by up to two levels.
        expect(decoded.every((v, i) => Math.abs(v - (data[i] ?? 0)) <= 1)).toBe(true)
      }
      // 256 files took 11,726 bytes with 4x4 prediction.
      expect(bytes).toBeLessThan(11400)
    }
  })
})
