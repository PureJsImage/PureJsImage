import sharp from 'sharp'
import { expect, it } from 'vitest'
import { deltaE2000 } from '../src/blocks/compare/color.ts'
import { pngCodec } from '../src/codec-entries/png.ts'
import { createImageLibrary, locate, openImage } from '../src/index.ts'
import { encodeGsf } from '../src/scientific/formats/gsf.ts'
import { editedPair } from './helpers/locate.ts'

const width = 176,
  height = 152
const library = createImageLibrary([pngCodec])
const samples = Uint8Array.from(
  { length: width * height * 3 },
  (_, i) => ((i * 97) ^ Math.floor((i * i) / 2347)) & 255,
)
const png = (data: Uint8Array) =>
  library.fromRaw(data, { width, height, format: 'rgb8' }).png().toBuffer({})
it('maps the changed pixel back to both files and draws the aligned image', async () => {
  const before = await png(samples)
  const copy = samples.slice()
  copy[3 * (width * 50 + 70)] = 255 - Number(copy[3 * (width * 50 + 70)])
  const after = await png(copy)
  const comparison = openImage(after)
    .region({ x: 20, y: 18, width: 120, height: 110 })
    .compare({ with: openImage(before), align: 'auto' })
  const [table, picture] = await Promise.all([comparison.table(), comparison.pixels()])
  expect(picture.width).toBeGreaterThan(120)
  expect(table.row(0)).toMatchObject({ shiftX: 20, shiftY: 18, mirrored: 0, variant: 0 })
  expect(table.row(1)).toMatchObject({ x: 70, y: 50, withX: 70, withY: 50, width: 1, withWidth: 1 })
})
it('aligns different versions and explains the result in the report', async () => {
  const { part, whole } = editedPair(160, 30)
  const table = await openImage(part)
    .compare({ with: openImage(whole), align: 'auto' })
    .table()
  expect(table.report).toContain('different versions')
  expect(table.row(0)).toMatchObject({ variant: 1, shiftX: 0, shiftY: 0 })
  expect(table.row(0).different).toBeCloseTo(0.436, 2)
})
it('compares identical flat pictures but cannot locate them or align other colors', async () => {
  const plain = await png(new Uint8Array(samples.length))
  const table = await openImage(plain).compare({ with: plain, align: 'auto' }).table()
  expect(table.row(0)).toMatchObject({ different: 0, same: 1, scale: 1 })
  expect((await locate(plain, { in: plain })).answer).toBe('unclear')
  const solid = (r: number, g: number, a: number, w = 88, h = 76) =>
    library
      .fromRaw(
        Uint8Array.from({ length: w * h * 4 }, (_, i) =>
          i % 4 === 0 ? r : i % 4 === 1 ? g : i % 4 === 3 ? a : 0,
        ),
        { width: w, height: h, format: 'rgba8' },
      )
      .png()
      .toBuffer({})
  const first = openImage(await solid(150, 0, 255))
  for (const other of [
    await solid(0, 77, 255),
    await solid(0, 77, 255, 44, 38),
    await solid(150, 0, 254),
    await solid(150, 0, 255, 70, 76),
  ]) {
    await expect(first.compare({ with: other, align: 'auto' }).table()).rejects.toThrow(
      /Cannot align/,
    )
  }
})
it('maps a resized gradient to the whole picture', async () => {
  const ramp = (w: number, h: number, ends = false) =>
    library
      .fromRaw(
        Uint8Array.from({ length: w * h }, (_, i) =>
          Math.round((255 * ((i % w) + (ends ? 0 : 0.5))) / (ends ? w - 1 : w)),
        ),
        { width: w, height: h, format: 'gray8' },
      )
      .png()
      .toBuffer({})
  for (const ends of [false, true]) {
    const first = await ramp(128, 100, ends),
      second = await ramp(64, 50, ends)
    const table = await openImage(first).compare({ with: second, align: 'auto' }).table()
    expect(table.row(0)).toMatchObject({ same: 1, scale: 0.5, shiftX: 0, shiftY: 0 })
  }
})
it('compares a picture with a smaller copy at the detail that both can hold', async () => {
  const picture = { raw: { width: 320, height: 240, channels: 3 as const } }
  const noise = Buffer.from(
    Array.from({ length: 320 * 240 * 3 }, (_, i) => ((i * 97) ^ Math.floor((i * i) / 2347)) & 255),
  )
  // Shapes with some fine detail.
  const large = await sharp(await sharp(noise, picture).blur(3).normalise().png().toBuffer())
    .composite([{ input: noise, ...picture, blend: 'soft-light' }])
    .png()
    .toBuffer()
  const small = await sharp(large).resize(80, 60, { kernel: 'cubic' }).png().toBuffer()
  const [down, up] = await Promise.all([
    openImage(large).compare({ with: small, align: 'auto' }).table(),
    openImage(small).compare({ with: large, align: 'auto' }).table(),
  ])
  expect(Number(down.row(0).similarity)).toBeGreaterThan(0.95)
  expect(Number(up.row(0).similarity)).toBeGreaterThan(0.95)
  expect(down.report).toContain('"with" is 4 times smaller')
  expect(up.report).not.toContain('times smaller')
})
it('filters by component tolerance and rectangles and measures colors in Lab', async () => {
  const a = new Uint8Array(samples.length),
    b = a.slice()
  a[0] = 255
  b[1] = 255
  a[3] = 2
  const first = openImage(await png(a)),
    other = openImage(await png(b))
  const table = await first.compare({ with: other, tolerance: 2 }).table()
  expect(table.row(1).width).toBe(1)
  expect(table.row(1).ciede2000).toBeCloseTo(86.608, 2)
  const filtered = await first
    .compare({ with: other, ignore: [{ x: 0, y: 0, width: 1, height: 1 }], tolerance: 2 })
    .table()
  expect(filtered.row(0).different).toBe(0)
  expect(() =>
    first.compare({ with: other, ignore: [{ x: 0, y: 0, width: 0, height: 3 }] }),
  ).toThrow(/ignore/)
})
it('finds a height map after a change of units', async () => {
  const gsf = (scale: number) =>
    encodeGsf({
      width,
      height,
      values: Array.from(samples.subarray(0, width * height), (v) => v * scale - 400),
    })
  expect(await locate(gsf(2), { in: gsf(0.125) })).toMatchObject({
    answer: 'yes',
    scale: 1,
    same: 1,
  })
})
it('matches the CIEDE2000 supplemental test data of Sharma, Wu and Dalal', () => {
  const rows = [
    [50, 2.6772, -79.7751, 50, 0, -82.7485, 2.0425],
    [50, 3.1571, -77.2803, 50, 0, -82.7485, 2.8615],
    [50, 2.8361, -74.02, 50, 0, -82.7485, 3.4412],
    [50, -1.3802, -84.2814, 50, 0, -82.7485, 1],
    [50, -1.1848, -84.8006, 50, 0, -82.7485, 1],
    [50, -0.9009, -85.5211, 50, 0, -82.7485, 1],
    [50, 0, 0, 50, -1, 2, 2.3669],
    [50, -1, 2, 50, 0, 0, 2.3669],
    [50, 2.49, -0.001, 50, -2.49, 0.0009, 7.1792],
    [50, 2.49, -0.001, 50, -2.49, 0.001, 7.1792],
    [50, 2.49, -0.001, 50, -2.49, 0.0011, 7.2195],
    [50, 2.49, -0.001, 50, -2.49, 0.0012, 7.2195],
    [50, -0.001, 2.49, 50, 0.0009, -2.49, 4.8045],
    [50, -0.001, 2.49, 50, 0.001, -2.49, 4.8045],
    [50, -0.001, 2.49, 50, 0.0011, -2.49, 4.7461],
    [50, 2.5, 0, 50, 0, -2.5, 4.3065],
    [50, 2.5, 0, 73, 25, -18, 27.1492],
    [50, 2.5, 0, 61, -5, 29, 22.8977],
    [50, 2.5, 0, 56, -27, -3, 31.903],
    [50, 2.5, 0, 58, 24, 15, 19.4535],
    [50, 2.5, 0, 50, 3.1736, 0.5854, 1],
    [50, 2.5, 0, 50, 3.2972, 0, 1],
    [50, 2.5, 0, 50, 1.8634, 0.5757, 1],
    [50, 2.5, 0, 50, 3.2592, 0.335, 1],
    [60.2574, -34.0099, 36.2677, 60.4626, -34.1751, 39.4387, 1.2644],
    [63.0109, -31.0961, -5.8663, 62.8187, -29.7946, -4.0864, 1.263],
    [61.2901, 3.7196, -5.3901, 61.4292, 2.248, -4.962, 1.8731],
    [35.0831, -44.1164, 3.7933, 35.0232, -40.0716, 1.5901, 1.8645],
    [22.7233, 20.0904, -46.694, 23.0331, 14.973, -42.5619, 2.0373],
    [36.4612, 47.858, 18.3852, 36.2715, 50.5065, 21.2231, 1.4146],
    [90.8027, -2.0831, 1.441, 91.1528, -1.6435, 0.0447, 1.4441],
    [90.9257, -0.5406, -0.9208, 88.6381, -0.8985, -0.7239, 1.5381],
    [6.7747, -0.2908, -2.4247, 5.8714, -0.0985, -2.2286, 0.6377],
    [2.0776, 0.0795, -1.135, 0.9033, -0.0636, -0.5514, 0.9082],
  ] as const
  for (const [l, a, b, m, c, d, e] of rows) expect(deltaE2000(l, a, b, m, c, d)).toBeCloseTo(e, 4)
})

it('keeps exact pixels across tiles when a mirror crop uses a smaller overview', async () => {
  const w = 1000,
    h = 208,
    side = 360,
    offset = 134
  let seed = 51
  const grid = Uint8Array.from({ length: (w * h) / 16 }, () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed >>> 24
  })
  const whole = Uint8Array.from({ length: w * h }, (_, i) =>
    Number(grid[Math.floor(i / (w * 4)) * 250 + Math.floor((i % w) / 4)]),
  )
  const part = Uint8Array.from({ length: side * h }, (_, i) =>
    Number(whole[Math.floor(i / side) * w + offset + side - 1 - (i % side)]),
  )
  const file = (data: Uint8Array, width: number) =>
    library.fromRaw(data, { width, height: h, format: 'gray8' }).png().toBuffer({})
  const before = openImage(await file(whole, w))
  const after = openImage(await file(part, side))
  const table = await after.compare({ with: before, align: 'auto' }).table()
  expect(table.row(0)).toMatchObject({ mirrored: 1, withX: offset, withWidth: side, different: 0 })
})

it('measures similarity before tolerance and refuses an empty comparison', async () => {
  const black = openImage(await png(new Uint8Array(samples.length)))
  const white = await png(new Uint8Array(samples.length).fill(255))
  const table = await black.compare({ with: white, tolerance: 255 }).table()
  expect(table.row(0).different).toBe(0)
  // scikit-image structural_similarity with data_range=255 and a 7 by 7 window.
  expect(table.row(0).similarity).toBeCloseTo(0.000099990001, 12)
  const ignore = [{ x: 0, y: 0, width, height }]
  await expect(black.compare({ with: white, ignore }).table()).rejects.toThrow(/ignore/)
})

it('compares an exact turned crop in both directions across brightness ranges', async () => {
  let seed = 7
  const grid = Uint8Array.from({ length: 256 * 192 }, () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed >>> 24
  })
  const encode = (data: Uint8Array, width: number) =>
    library
      .fromRaw(data, { width, height: data.length / width, format: 'gray8' })
      .png()
      .toBuffer({})
  for (const step of [1, 5]) {
    const page = Uint8Array.from({ length: grid.length }, (_, i) => {
      const value = Number(grid[Math.floor(i / 256 / step) * 256 + Math.floor((i % 256) / step)])
      return Math.round(step === 1 ? 40 + 0.6 * value : 85 + 0.25 * value)
    })
    page[0] = 0
    page[1] = 255
    const part = Uint8Array.from({ length: 128 * 96 }, (_, i) =>
      Number(page[(150 - (i % 96)) * 256 + Math.floor(i / 96) + 45]),
    )
    const whole = await encode(page, 256)
    const crop = await encode(part, 96)
    const compare = async (a: Uint8Array, b: Uint8Array) =>
      (await openImage(a).compare({ with: b, align: 'auto', tolerance: 0 }).table()).row(0)
    expect(await compare(crop, whole)).toMatchObject({
      turn: -90,
      withX: 45,
      withY: 55,
      withWidth: 128,
      withHeight: 96,
      different: 0,
    })
    expect(await compare(whole, crop)).toMatchObject({
      turn: 90,
      shiftX: 151,
      shiftY: -45,
      different: 0,
    })
  }
})

async function scans(marks: number) {
  const width = 272
  const height = 384
  const raw = { width, height, channels: 1 as const }
  const page = new Uint8Array(width * height).fill(248)
  const spots = [
    [16, 16],
    [81, 141],
    [175, 286],
    [69, 112],
    [222, 294],
    [174, 158],
    [155, 41],
    [165, 279],
    [205, 199],
    [43, 138],
    [141, 95],
    [38, 72],
    [194, 67],
    [150, 80],
    [134, 112],
    [148, 163],
    [191, 233],
    [33, 322],
  ] as const
  for (const [i, [x, y]] of spots.slice(0, marks).entries()) {
    for (let v = 0; v < 3 + (i % 3); v++)
      for (let u = 0; u < 3 + (i % 3); u++)
        if ((i * 77 + u * 27 + v * v * 53) % 13 < 7) page[(y + v) * width + x + u] = 20
  }
  for (let i = 0; i < page.length; i++)
    page[i] = Number(page[i]) - ((Math.imul(i, i + 773) >>> 8) % 4)
  const before = await sharp(page, { raw }).png().toBuffer()
  const after = await sharp(page, { raw })
    .rotate(1.5, { background: '#f8f8f8' })
    .linear(0.76, 13)
    .jpeg({ quality: 85 })
    .toBuffer()
  return openImage(before).compare({ with: after, align: 'auto' }).table()
}

it('aligns scattered marks on otherwise blank paper', async () => {
  const table = await scans(18)
  expect(table.report).toContain('Scattered marks')
  expect(table.row(0).turn).toBeCloseTo(1.5, 1)
  expect(table.row(0).scale).toBeCloseTo(1, 2)
  expect(table.rowCount).toBe(1)
})

it('asks for more detail when one mark cannot fix the position', async () => {
  await expect(scans(1)).rejects.toThrow(/same size.*omit align/)
})
