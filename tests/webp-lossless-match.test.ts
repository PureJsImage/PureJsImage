import assert from 'node:assert/strict'
import sharp from 'sharp'
import { describe, expect, it } from 'vitest'
import { boundedLosslessWebp, createMatchBudget } from '../src/codecs/webp-lossless-encode.ts'
import { Uint8ArraySink } from '../src/sink.ts'
import { Image } from './image-library.ts'

const randomBytes = (size: number, seed: number): Uint8Array =>
  Uint8Array.from({ length: size }, () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed >>> 24
  })

// An intentionally unbounded oracle. Materialize each pixel's symbols first,
// then price them from independent counts without replaying the cache.
const referencePrices = (pixels: Uint32Array, bits: number) => {
  const cache = new Map<number, number>()
  const counts = new Map<number, number>()
  let misses = 0
  const symbols = Array.from(pixels, (color) => {
    const key = Math.imul(color, 0x1e35a7bd) >>> (32 - bits)
    if (bits && (cache.get(key) ?? 0) === color) return [1024 + key]
    cache.set(key, color)
    misses++
    return [0, 1, 2, 3].map((i) => 256 * i + ((color >>> (8 * i)) & 255))
  })
  for (const row of symbols) for (const id of row) counts.set(id, (counts.get(id) ?? 0) + 1)
  return Float32Array.from(symbols, (row) =>
    Math.max(
      1,
      row.reduce((sum, id) => {
        const total = id >= 1024 || (id >= 256 && id < 512) ? pixels.length : misses
        return sum + Math.fround(Math.log2(total / (counts.get(id) ?? 1)))
      }, 0),
    ),
  )
}

const roundTrip = async (data: Uint8Array, width: number, effort: number, nearLossless = 100) => {
  const height = data.length / (4 * width)
  const image = Image.fromRaw(data, { width, height, format: 'rgba8' })
  const encoded = await image.webp({ lossless: true, effort, nearLossless }).toBuffer()
  const decoded = await (await Image.open(encoded)).toRaw({ format: 'rgba8' })
  assert.ok(decoded.data instanceof Uint8Array)
  // VP8L stores dimension minus one in 14 bits. Sharp rejects the last
  // legal size, so check both decoders at 16383 and ours at 16384.
  if (width === 16384 || height === 16384) {
    assert.equal(Buffer.compare(decoded.data, data), 0)
    return encoded
  }
  const native = await sharp(encoded).ensureAlpha().raw().toBuffer()
  assert.ok(native.equals(decoded.data))
  if (nearLossless === 100) assert.ok(native.equals(data))
  else {
    for (let i = 3; i < data.length; i += 4) assert.equal(native[i], data[i])
  }
  return encoded
}

describe('VP8L match selection', () => {
  it('keeps a clear index and nearby colors together on a sparse frame', async () => {
    const width = 94
    for (const colors of [17, 18, 256]) {
      const data = new Uint8Array(width * 67 * 4)
      for (let i = 0; i < data.length / 4; i++) {
        const j = ((Math.imul(i, 0x9e3779b1) >>> 15) ^ i) % colors
        if (j && i % width < 47) data.set([j, j * 31, j ^ 103, 255], 4 * i)
      }
      const encoded = await roundTrip(data, width, 4)
      // Short accidental matches took 2,090 bytes with 17 colors.
      if (colors === 17) expect(encoded.length).toBeLessThan(2000)
      // The old 256-color stream occupied 4,150 bytes.
      if (colors === 256) expect(encoded.length).toBeLessThan(3300)
    }
  })

  it('groups palette indices by the colors used in each dithered region', async () => {
    const width = 160
    const data = new Uint8Array(width * width * 4)
    const noise = randomBytes(width * width, 1)
    for (let i = 0; i < noise.length; i++) {
      const tile = ((i % width) >>> 5) + 3 * Math.floor(i / (32 * width))
      const index = (tile * 16 + ((noise[i] ?? 0) >>> 4)) & 255
      data.set([index, index * 17, index * 31, 255], 4 * i)
    }
    // The sparse frame search took 19,464 bytes.
    expect((await roundTrip(data, width, 4)).length).toBeLessThan(16000)
  })

  it('groups dithered regions when the palette has few colors', async () => {
    const width = 256
    const height = 192
    const noise = randomBytes(width * height, 9)
    // The ordinary search took 14,390 bytes with 12 colors and 14,896 with 48.
    for (const [colors, limit] of [
      [12, 14000],
      [48, 14200],
    ] as const) {
      const data = new Uint8Array(width * height * 4)
      for (let i = 0; i < noise.length; i++) {
        const tile = ((i % width) >>> 5) + Math.floor(i / (32 * width))
        const index = (tile % (colors - 2)) + Math.floor((3 * (noise[i] ?? 0)) / 256)
        data.set(
          [(index * 73) & 255, (index * 41 + 60) & 255, (index * 151 + 20) & 255, 255],
          4 * i,
        )
      }
      expect((await roundTrip(data, width, 4)).length).toBeLessThan(limit)
    }
  })

  it('limits cache overhead on scattered palette indices', async () => {
    const width = 96
    const data = new Uint8Array(width * width * 4)
    const indices = randomBytes(width * width, 1)
    for (let i = 0; i < indices.length; i++) {
      const index = indices[i] ?? 0
      data.set([index, index * 17, index * 31, 255], 4 * i)
    }
    // A four-entry cache took 9,562 bytes.
    expect((await roundTrip(data, width, 4)).length).toBeLessThan(9550)
  })

  it('tries prediction when a plot mixes vertical and horizontal gradients', async () => {
    const width = 512
    const data = new Uint8Array(width * 256 * 4).fill(255)
    for (let y = 0; y < 256; y++) {
      for (let x = 0; x < width; x++) {
        const offset = 4 * (y * width + x)
        if (x % 100 < 10) data.set([y, y >> 1, x >= 200 ? y + 10 : y], offset)
        if (y < 2 && x < 120) data.set([x >> 1, x, x >> 4], offset)
      }
    }
    // Direct coding took 3,606 bytes.
    expect((await roundTrip(data, width, 4)).length).toBeLessThan(300)
  })

  it('prices the palette itself on a tiny gradient', async () => {
    const data = new Uint8Array(16 * 16 * 4)
    for (let y = 0; y < 16; y++) {
      for (let x = 0; x < 16; x++) {
        if ((x - 8) ** 2 + (y - 8) ** 2 >= 256 / 5) continue
        data.set([x * y, y * 5 + x, x * x + y, (x * x + y * y) % 251], 4 * (16 * y + x))
      }
    }
    // Taking the palette without a comparison used 704 bytes.
    expect((await roundTrip(data, 16, 4)).length).toBeLessThan(400)
  })

  it('groups similar colors across a large dithered gradient', async () => {
    const width = 1024
    const data = new Uint8Array(width * width * 4)
    let seed = 3
    for (let i = 0; i < width * width; i++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
      const color = ((i % width) >>> 6) + (i >>> 16) * 16
      const step = seed >>> 29 ? 0 : 1
      data[4 * i] = color
      data[4 * i + 1] = color + step
      data[4 * i + 2] = color + step
      data[4 * i + 3] = 255 - step
    }
    // The previous search used 205,572 bytes.
    const encoded = await roundTrip(data, width, 4)
    expect(encoded.length).toBeLessThan(195000)
  })

  it('compares diagonal matches on a small shaded icon', async () => {
    const width = 112
    const data = new Uint8Array(width * width * 4)
    for (let y = 0; y < width; y++) {
      for (let x = 0; x < width; x++) {
        if ((x - 56) ** 2 + (y - 56) ** 2 >= (width / 3) ** 2) continue
        data.set([x * 3, y * 5, x + y, 2 * x + y], (x + y * width) * 4)
      }
    }
    // The previous default used 866 bytes.
    expect((await roundTrip(data, width, 4)).length).toBeLessThan(800)
  })

  it('uses changing pixels to predict a shaded icon with an empty border', async () => {
    const width = 385
    const data = new Uint8Array(width * 321 * 4)
    for (let y = 0; y < 321; y++) {
      for (let x = 0; x < width; x++) {
        if ((x - 190) ** 2 + (y - 160) ** 2 > 90 ** 2) continue
        data.set([x * 2, y * 3, x + y, y * 3], (y * width + x) * 4)
      }
    }
    // Left prediction alone took 2,468 bytes.
    const normal = await roundTrip(data, width, 4)
    expect(normal.length).toBeLessThan(2100)
    const small = await roundTrip(data, width, 6)
    expect(small.length).toBeLessThanOrEqual(normal.length)
  })

  it('keeps the smaller stream for a white page with a noisy gradient', async () => {
    const width = 385
    const height = 321
    const data = new Uint8Array(width * height * 4).fill(255)
    let seed = 13
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
        if (x < 280) continue
        const v = (x + y + (seed >>> 24)) & 255
        data.set([v, v + (seed >>> 29), v + (seed >>> 27), 255], (y * width + x) * 4)
      }
    }
    // The previous search used 66,398 bytes at effort 4.
    const normal = await roundTrip(data, width, 4)
    expect(normal.length).toBeLessThan(60000)
    const small = await roundTrip(data, width, 6)
    expect(small.length).toBeLessThanOrEqual(normal.length)
    const plan = boundedLosslessWebp(width, height, 'rgba8')
    const sink = new Uint8ArraySink()
    const writer = plan.create(sink)
    await writer.write({ x: 0, y: 0, width, height, stride: width * 4, format: 'rgba8', data })
    await writer.finish()
    assert.ok(normal.equals(sink.toUint8Array()))
    expect(normal.length).toBeLessThanOrEqual(plan.maxFileBytes)
  })

  it('prices literals and cache hits separately across a photo', async () => {
    const { data, info } = await sharp(
      'benchmark/jpegxl/production-program/visual-contrast-20260929/original-im26-1009-center.png',
    )
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true })
    // The hash search took 268,126 bytes at default effort on this crop.
    const normal = await roundTrip(data, info.width, 4)
    expect(normal.length).toBeLessThan(263000)
    const small = await roundTrip(data, info.width, 6)
    expect(small.length).toBeLessThanOrEqual(normal.length)
  })

  it('keeps distant matches for repeated tiles with few equal neighbors', async () => {
    const data = new Uint8Array(385 * 321 * 4)
    const tile = randomBytes(4096, 19)
    for (let i = 3; i < tile.length; i += 4) tile[i] = 255
    for (let i = 0; i < data.length; i += tile.length)
      data.set(tile.subarray(0, data.length - i), i)
    const file = await roundTrip(data, 385, 4)
    expect(file.length).toBeLessThan(16000)
  })

  it('keeps the ordinary search for opaque noise', async () => {
    const width = 513
    const data = new Uint8Array(width * 257 * 4)
    let seed = 994254619
    for (let i = 0; i < data.length; i += 4) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
      data.set([seed >>> 8, seed >>> 16, seed >>> 24, 255], i)
    }
    // The photo search spent 396,010 bytes on this incompressible input.
    const file = await roundTrip(data, width, 4)
    expect(file.length).toBeLessThanOrEqual(395984)
  })

  it('keeps the hash search when only horizontal neighbors repeat', async () => {
    const width = 400
    const data = new Uint8Array(width * 320 * 4)
    let seed = 23
    for (let y = 0; y < 320; y++) {
      for (let x = 0; x < width; x++) {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
        const i = (y * width + x) * 4
        if (x & 1) data.copyWithin(i, i - 4, i)
        else {
          const shade = x + y + (seed >>> 31)
          data.set([shade + ((seed >>> 8) & 31), shade, shade + ((seed >>> 16) & 31), 255], i)
        }
      }
    }
    // Checking only the mean of both directions gave 127,052 bytes.
    const file = await roundTrip(data, width, 4)
    expect(file.length).toBeLessThanOrEqual(123268)
  })

  // Byte counts from encoding each page both ways at effort 4.
  it.each([
    { width: 512, height: 384, photo: 24, prediction: 28204, direct: 32704 },
    { width: 512, height: 384, photo: 8, prediction: 21394, direct: 17216 },
    { width: 384, height: 288, photo: 16, prediction: 19430, direct: 19818 },
  ])(
    'prices a $width pixel page with a $photo pixel photo strip',
    async ({ width, height, photo, prediction, direct }) => {
      // Repeated letter strokes on white next to a noisy color gradient.
      const data = new Uint8Array(width * height * 4)
      let seed = 19
      for (let y = 0; y < height; y++)
        for (let x = 0; x < width; x++) {
          seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
          const shade = (x + y + (seed >>> 28)) & 255
          const stroke = y % 15 < 8 && (x % 9 < 2 || y % 15 === 3) && x % 64 < 54
          const color = stroke ? (x * 131 + y * 17) % 300 : 0
          const offset = 4 * (y * width + x)
          if (x < photo) data.set([shade, (shade + 2 * y) & 255, shade >> 1, 255], offset)
          else if (stroke) data.set([color, color >> 1, color * 37, 255], offset)
          else data.fill(255, offset, offset + 4)
        }

      const normal = await roundTrip(data, width, 4)
      expect(normal.length).toBeLessThanOrEqual(Math.min(prediction, direct) * 1.005)
      const small = await roundTrip(data, width, 6)
      expect(small.length).toBeLessThanOrEqual(normal.length)
    },
  )

  it('predicts short gray runs without matching rows', async () => {
    const data = new Uint8Array(128 * 128 * 4)
    const noise = randomBytes(data.length / 4, 3401)
    for (let i = 0; i < noise.length; i++) {
      const value = noise[Math.floor(i / 3)] ?? 0
      data.fill(value, 4 * i, 4 * i + 3)
      data[4 * i + 3] = value < 16 && i % 2 ? 0 : 255
    }
    const file = await roundTrip(data, 128, 4)
    // After the 5-byte VP8L header, transform type 0 means prediction.
    expect((file[25] ?? 0) & 7).toBe(1)
    await roundTrip(data, 128, 6)
  })

  it('tries subtract-green at effort 6 for repeated runs with many colors', async () => {
    const data = new Uint8Array(128 * 128 * 4)
    const noise = randomBytes(data.length, 28)
    for (let i = 0; i < data.length; i += 16) {
      for (let j = i; j < i + 16; j += 4) {
        data.set(noise.subarray(i, i + 3), j)
        data[j + 3] = 255
      }
    }
    const normal = await roundTrip(data, 128, 4)
    const small = await roundTrip(data, 128, 6)
    expect((normal[25] ?? 0) & 7).toBe(1)
    expect((small[25] ?? 0) & 7).toBe(5)
    expect(small.byteLength).toBeLessThan(normal.byteLength)
  })

  it('preserves repeated grayscale and colored tiles beyond the palette limit', async () => {
    for (const gray of [true, false]) {
      const data = new Uint8Array(256 * 128 * 4)
      for (let i = 0; i < data.length / 4; i++) {
        const v = Math.floor(i / 3) & 255
        data[i * 4] = gray ? v : 128
        data[i * 4 + 1] = v
        data[i * 4 + 2] = v
        data[i * 4 + 3] = i < 256 ? 0 : 255
      }
      await roundTrip(data, 256, 4)
    }
  })

  it('keeps copy and cache positions across tiles with different symbol costs', async () => {
    const data = randomBytes(128 * 96 * 4, 351)
    for (let y = 0; y < 96; y++) {
      const start = y * 128 * 4
      data.copyWithin(start + 28 * 4, start, start + 24 * 4)
      for (let x = 52; x < 128; x++) {
        const color = ((x * y) % 13) * 4
        data.copyWithin(start + x * 4, color, color + 4)
      }
    }
    await roundTrip(data, 128, 4)
    await roundTrip(data, 128, 6)
  })

  it('defers a short copy only when the next distance and tail pay for the literal', () => {
    const pixels = Uint32Array.from(randomBytes(1024, 7), (byte) => 0xff000000 | (byte << 8))
    const worth = createMatchBudget(pixels, 2, new Map([[32, 1]]))
    // A cheap row copy can replace a distant one of the same length.
    // One more pixel does not justify the reverse trade.
    for (const position of [128, 511, 992]) {
      expect(worth(position, 4, 65536, 4, 32, true)).toBe(true)
      expect(worth(position, 4, 32, 5, 65536, true)).toBe(false)
    }
  })

  it('prices cache hits and extensions across collisions, wrapped batches and skipped runs', () => {
    const pixels = Uint32Array.from(randomBytes(12000, 91), (byte, i) =>
      i % 7 === 0 ? byte * 0x01010101 : byte % 5,
    )
    // Guarantee a collision even with ten cache bits, including a hit on initial zero.
    let collision = 1
    while (Math.imul(collision, 0x1e35a7bd) >>> 22 !== 0) collision++
    pixels.set([0, collision, 0, 0, collision, collision])
    pixels.set([collision, collision, 0], 4999)
    const codes = new Map([
      [1, 2],
      [113, 1],
    ])
    for (const bits of [0, 8, 9, 10]) {
      const worth = createMatchBudget(pixels, bits, codes)
      const prices = referencePrices(pixels, bits)
      for (const position of [0, 1, 224, 225, 255, 511, 512, 513, 5000, 5001, 11968]) {
        for (const length of [0, 1, 2, 4]) {
          for (const distance of [113, 700, 80000]) {
            for (let next = Math.max(2, length + 1); next <= 32; next++) {
              let cost = 11 + Math.floor(Math.log2(codes.get(distance) ?? distance + 120))
              if (length >= 2) cost -= 6
              const start = position + (length >= 2 ? length : 0)
              const saved = prices.slice(start, position + next).reduce((sum, p) => sum + p, 0)
              assert.equal(worth(position, length, 1, next, distance), next === 32 || saved >= cost)
            }
          }
        }
      }
    }
    const flat = createMatchBudget(new Uint32Array(4096), 10, new Map())
    assert.equal(flat(0, 0, 1, 30, 1_048_456), false)
    assert.equal(flat(0, 0, 1, 31, 1_048_456), true)
    assert.equal(flat(0, 0, 1, 32, 1_048_456), true)
  })

  it('preserves seeded RGBA and invisible colors around the cache and search thresholds', async () => {
    for (const [width, height] of [
      [63, 65],
      [64, 64],
      [17, 241],
      [127, 129],
      [128, 128],
      [145, 113],
    ] as const) {
      const data = randomBytes(width * height * 4, width)
      for (let i = 0; i < data.length; i += 12) data[i + 3] = 0
      for (let i = 1000; i < data.length - 96; i += 268) data.copyWithin(i, i - 600, i - 512)
      await roundTrip(data, width, 4)
      await roundTrip(data, width, 6)
    }
  })

  it('round-trips packed palette boundaries and long distance-one runs at maximum effort', async () => {
    for (const colors of [2, 4, 16, 17, 256]) {
      const palette = randomBytes(colors * 4, colors)
      const indices = randomBytes(259 * 131, 43)
      const data = new Uint8Array(indices.length * 4)
      for (const [i, index] of indices.entries()) {
        const offset = (index % colors) * 4
        data.set(palette.subarray(offset, offset + 4), 4 * i)
      }
      await roundTrip(data, 259, 6)
    }
    for (const width of [1, 16384]) {
      const data = randomBytes(16384 * 4, 77)
      data.fill(0, 4 * 500, 4 * (500 + 4095))
      data.fill(255, 4 * 4700, 4 * (4700 + 4097))
      data.fill(0, 4 * 9000, 4 * (9000 + 4096))
      await roundTrip(data, width, 6)
      await roundTrip(data.subarray(4), width === 1 ? 1 : 16383, 6)
    }
  })

  it('keeps alpha exact with near-lossless RGB and encodes deterministically', async () => {
    const data = randomBytes(113 * 83 * 4, 42)
    const first = await roundTrip(data, 113, 6, 40)
    assert.deepEqual(await roundTrip(data, 113, 6, 40), first)
  })

  it('saves at least 5% on a photographic crop at default effort', async () => {
    const data = await sharp(
      'benchmark/jpegxl/production-program/visual-contrast-20260929/original-im26-1221-center.png',
    )
      .extract({ left: 0, top: 0, width: 256, height: 256 })
      .ensureAlpha()
      .raw()
      .toBuffer()
    // 69,768 bytes with longest-match selection on 5331995d.
    const bytes = await roundTrip(data, 256, 4)
    expect(bytes.byteLength).toBeLessThan(69_768 * 0.95)
  })
})
