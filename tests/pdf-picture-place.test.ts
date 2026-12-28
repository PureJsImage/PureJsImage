import { readFileSync } from 'node:fs'
import sharp from 'sharp'
import { describe, expect, it } from 'vitest'
import { openPdfPages } from '../src/pdf-pages/index.ts'
import { streamObject } from './helpers/pdf.ts'
import { pageFile } from './helpers/pdf-page.ts'
import { drawn } from './helpers/pdf-read.ts'

/** A gray value for each sample, with row 0 at the top as in the file. */
interface Gray {
  width: number
  height: number
  at(x: number, y: number): number
}
/** Columns and rows of the picture on a page, in pixels from the top left. */
type Place = readonly [number, number, number, number, number, number]

let seed = 7
const random = () => {
  seed = (seed * 16807) % 2147483647
  return seed / 2147483647
}
function noise(width: number, height: number, levels = 256): Gray {
  const data = Array.from(
    { length: width * height },
    () => (Math.floor(random() * levels) * 255) / (levels - 1),
  )
  return { width, height, at: (x, y) => Number(data[y * width + x]) }
}
function pixels({ width, height, at }: Gray, bits = 8) {
  const row = Math.ceil((width * bits) / 8)
  const data = new Uint8Array(row * height)
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++)
      if (bits === 8) data[y * row + x] = at(x, y)
      else if (at(x, y))
        data[y * row + (x >> 3)] = Number(data[y * row + (x >> 3)]) | (128 >> (x & 7))
  return Buffer.from(data).toString('latin1')
}
const picture = (src: Gray, dict = '/ColorSpace/DeviceGray', bits = 8, data = pixels(src, bits)) =>
  streamObject(
    `/Subtype/Image/Width ${src.width}/Height ${src.height}/BitsPerComponent ${bits}${dict}`,
    data,
  )
const side = 60
/** A PDF matrix counts from the bottom, and its unit square runs up. */
const paint = ([a, b, c, d, e, f]: Place) =>
  `q ${[a, -b, -c, d, c + e, side - d - f].map((v) => v.toFixed(5)).join(' ')} cm /X Do Q `
const page = (code: string, objects: string[], resources = '') =>
  pageFile(code, `/XObject<</X 5 0 R/Y 6 0 R>>${resources}`, objects, '', '', `${side} ${side}`)

/** The mean of the samples under one pixel, or undefined if it does not lie in the picture. */
function mean({ width, height, at }: Gray, [a, b, c, d, e, f]: Place, x: number, y: number) {
  const det = a * d - b * c
  const samples = (px: number, py: number) => [
    ((d * (px - e) - c * (py - f)) / det) * width,
    ((a * (py - f) - b * (px - e)) / det) * height,
  ]
  const [u0 = 0, v0 = 0] = samples(x, y),
    [u1 = 0, v1 = 0] = samples(x + 1, y + 1)
  const left = Math.min(u0, u1),
    right = Math.max(u0, u1),
    top = Math.min(v0, v1),
    bottom = Math.max(v0, v1)
  if (left < -1e-6 || top < -1e-6 || right > width + 1e-6 || bottom > height + 1e-6) return
  let sum = 0,
    size = 0
  for (let j = Math.max(0, Math.floor(top)); j < Math.min(height, bottom); j++)
    for (let i = Math.max(0, Math.floor(left)); i < Math.min(width, right); i++) {
      const part =
        Math.max(0, Math.min(i + 1, right) - Math.max(i, left)) *
        Math.max(0, Math.min(j + 1, bottom) - Math.max(j, top))
      sum += part * at(i, j)
      size += part
    }
  return sum / size
}
/** The largest difference between a drawn page and the truth, over all pixels that have one. */
async function worst(file: Uint8Array, truth: (x: number, y: number) => number | undefined) {
  const { at, notes } = await drawn(file)
  expect(notes).toEqual([])
  let most = 0,
    seen = 0
  for (let y = 0; y < side; y++)
    for (let x = 0; x < side; x++) {
      const value = truth(x, y)
      if (value === undefined) continue
      most = Math.max(most, Math.abs((at(x, y) & 255) - value))
      seen++
    }
  expect(seen).toBeGreaterThan(150)
  return most
}

/** The sides `w` and `h` of a picture at `x`, `y`, in each way that a page can hold it. */
const turns = (w: number, h: number, x: number, y: number): [string, Place][] => [
  ['upright', [w, 0, 0, h, x, y]],
  ['mirrored', [-w, 0, 0, h, x + w, y]],
  ['upside down', [w, 0, 0, -h, x, y + h]],
  ['turned by 180 degrees', [-w, 0, 0, -h, x + w, y + h]],
  ['turned by 90 degrees', [0, w, -h, 0, x + h, y]],
  ['turned by 270 degrees', [0, -w, h, 0, x, y + w]],
  ['turned and mirrored', [0, w, h, 0, x, y]],
]

describe.each(turns(41.3, 27.6, 9.4, 11.7))('a smaller picture that is %s', (_, place) => {
  it('shows in each pixel the mean of the samples that lie there', async () => {
    const photo = noise(97, 71)
    const photoFile = page(paint(place), [picture(photo)])
    expect(await worst(photoFile, (x, y) => mean(photo, place, x, y))).toBeLessThan(0.6)
    const scan = noise(97, 71, 2)
    const scanFile = page(paint(place), [picture(scan, '/ColorSpace/DeviceGray', 1)])
    expect(await worst(scanFile, (x, y) => mean(scan, place, x, y))).toBeLessThan(0.6)
  })
  it('puts its mask in the same place, also with another number of samples', async () => {
    const black = noise(50, 30, 1)
    const base: Gray = { ...black, at: () => 0 }
    const mask = noise(83, 101)
    const soft = page(paint(place), [
      picture(base, '/ColorSpace/DeviceGray/SMask 6 0 R'),
      picture(mask),
    ])
    const seen = (x: number, y: number) => {
      const value = mean(mask, place, x, y)
      return value === undefined ? undefined : 255 - value
    }
    expect(await worst(soft, seen)).toBeLessThan(1.1)
    const bits = noise(83, 101, 2)
    const hard = page(paint(place), [
      picture(base, '/ColorSpace/DeviceGray/Mask 6 0 R'),
      picture(bits, '/ImageMask true', 1),
    ])
    expect(await worst(hard, (x, y) => mean(bits, place, x, y))).toBeLessThan(1.1)
  })
})

describe.each(turns(45, 30, 7.3, 12.6))('a larger picture that is %s', (_, place) => {
  const [a, b, c, d, e, f] = place
  const across = (x: number, y: number) => ((x + 0.5 - e) * a + (y + 0.5 - f) * b) / 45 ** 2
  const down = (x: number, y: number) => ((x + 0.5 - e) * c + (y + 0.5 - f) * d) / 30 ** 2
  it('has the middle of each sample at its place', async () => {
    const ramp: Gray = { width: 18, height: 12, at: (x, y) => 10 + 8 * x + 7 * y }
    // A straight ramp stays one. It is flat within half a sample from the edge.
    const value = (x: number, y: number) => {
      const u = across(x, y) * 18 - 0.5,
        v = down(x, y) * 12 - 0.5
      return u < 0 || v < 0 || u > 17 || v > 11 ? undefined : 10 + 8 * u + 7 * v
    }
    expect(await worst(page(paint(place), [picture(ramp)]), value)).toBeLessThan(0.6)
  })
  it('shows blocks from four pixels for a sample on', async () => {
    const few = noise(9, 6)
    const value = (x: number, y: number) => {
      const u = across(x, y) * 9,
        v = down(x, y) * 6
      return u < 0 || v < 0 || u >= 9 || v >= 6 ? undefined : few.at(Math.floor(u), Math.floor(v))
    }
    expect(await worst(page(paint(place), [picture(few)]), value)).toBeLessThan(0.6)
  })
})

it('copies the samples of a picture that fits the pixels exactly', async () => {
  const photo = noise(40, 30)
  for (const [, place] of turns(40, 30, 7, 11)) {
    const truth = (x: number, y: number) => mean(photo, place, x, y)
    expect(await worst(page(paint(place), [picture(photo)]), truth)).toBeLessThan(0.001)
  }
})

it('keeps a JPEG and a JPEG 2000 in place when it reads them at a smaller size', async () => {
  // Each wave has about 40 samples, so even the smallest size shows it.
  const wave: Gray = {
    width: 96,
    height: 72,
    at: (x, y) => Math.round(127.5 + 60 * Math.sin((x + 0.5) / 7) + 60 * Math.cos((y + 0.5) / 6)),
  }
  const raw = { width: 96, height: 72, channels: 1 } as const
  const jpeg = await sharp(Buffer.from(pixels(wave), 'latin1'), { raw })
    .toColourspace('b-w')
    .jpeg({ quality: 98 })
    .toBuffer()
  const jpx = readFileSync(new URL('./fixtures/pdf/wave.j2k', import.meta.url))
  for (const [filter, data] of [
    ['DCTDecode', jpeg],
    ['JPXDecode', jpx],
  ] as const)
    for (const ratio of [1.7, 3.3, 5.1])
      for (const place of [
        [96 / ratio, 0, 0, 72 / ratio, 1.4, 2.7],
        [-96 / ratio, 0, 0, 72 / ratio, 1.4 + 96 / ratio, 2.7],
      ] as const) {
        const file = page(paint(place), [
          picture(wave, `/ColorSpace/DeviceGray/Filter/${filter}`, 8, data.toString('latin1')),
        ])
        const label = `${filter} ${ratio}`
        expect(await worst(file, (x, y) => mean(wave, place, x, y)), label).toBeLessThan(1.5)
      }
})

it('reads a JPEG 2000 with a line end behind it', async () => {
  // Ghostscript counts the line end as a part of the picture.
  const jpx = readFileSync(new URL('./fixtures/pdf/wave.j2k', import.meta.url)).toString('latin1')
  const paper = (data: string) =>
    page(paint([48, 0, 0, 36, 2, 2]), [
      picture(
        { width: 96, height: 72, at: () => 0 },
        '/ColorSpace/DeviceGray/Filter/JPXDecode',
        8,
        data,
      ),
    ])
  const [plain, ...others] = await Promise.all(
    ['', '\n', '\r\n'].map((end) => drawn(paper(jpx + end))),
  )
  for (const { data, notes } of others) {
    expect(notes).toEqual([])
    expect(data).toEqual(plain?.data)
  }
})

describe.each(turns(40, 6.55, 8.3, 5.4))('strips of one picture that are %s', (_, first) => {
  // Six strips, one after the other along the short side.
  const strips = Array.from({ length: 6 }, (_, i): Place => {
    const [a, b, c, d, e, f] = first
    const along = 6.55 * i
    return a ? [a, b, c, d, e, f + along] : [a, b, c, d, e + along, f]
  })
  const box = ([a, b, c, d, e, f]: Place) =>
    `${Math.min(e, e + a + c)} ${side - Math.max(f, f + b + d)} ${Math.abs(a + c)} ${Math.abs(b + d)}`
  const all = (clip: boolean) =>
    strips.map((s) => (clip ? `q ${box(s)} re W n ${paint(s)} Q ` : paint(s))).join('')
  /** The pixels that a page with these strips covers, by their value. */
  async function values(code: string, object: string, resources = '') {
    const { data } = await drawn(page(code, [object], resources))
    const found = new Map<number, number>()
    for (let i = 0; i < data.length; i += 3) {
      const value = Number(data[i])
      found.set(value, (found.get(value) ?? 0) + 1)
    }
    return found
  }
  const dark: Gray = { width: 100, height: 16, at: () => 40 }
  it('touch each other without a lighter line', async () => {
    for (const clip of [false, true]) {
      const photo = await values(all(clip), picture(dark))
      expect([...photo.keys()].sort()).toEqual([255, 40])
      const scan = await values(all(clip), picture(dark, '/ColorSpace/DeviceGray/Decode[1 0]', 1))
      expect([...scan.keys()].sort()).toEqual([0, 255])
      // Each strip reaches every pixel that it touches: 41 columns and 40 rows.
      expect([photo.get(40), scan.get(0)]).toEqual([41 * 40, 41 * 40])
    }
  })
  it('do not mix with the paper twice if they are stencils', async () => {
    const half = '/ExtGState<</A<</ca .5>>>>'
    for (const clip of [false, true]) {
      const ink = await values(
        `/A gs ${all(clip)}`,
        picture({ ...dark, at: () => 0 }, '/ImageMask true', 1),
        half,
      )
      expect([...ink.keys()].sort()).toEqual([128, 255])
      expect(ink.get(128)).toBe(40 * 40)
    }
  })
})

it('covers the gap that rounded numbers leave between two strips', async () => {
  const dark: Gray = { width: 30, height: 9, at: () => 0 }
  // The first strip ends at 20.004 and the second begins at 20.006, or they overlap.
  for (const second of [20.006, 19.996]) {
    const code = paint([30, 0, 0, 10, 5, 10.004]) + paint([30, 0, 0, 10, 5, second])
    const { at } = await drawn(page(code, [picture(dark)]))
    for (let y = 10; y < 30; y++) expect(at(15, y)).toBe(0)
    expect([at(15, 9), at(15, 30), at(4, 15), at(35, 15)]).toEqual(Array(4).fill(0xffffff))
  }
})

it('fills the last pixel of a page that ends within it', async () => {
  const dark: Gray = { width: 200, height: 200, at: () => 0 }
  const file = pageFile(
    '50.4 0 0 40.3 0 0 cm /X Do',
    '/XObject<</X 5 0 R>>',
    [picture(dark)],
    '',
    '',
    '50.4 40.3',
  )
  const { data, width } = await drawn(file)
  expect(width).toBe(51)
  expect(data.every((v) => v === 0)).toBe(true)
})

it('draws a region of a page as the same pixels', async () => {
  const photo = noise(97, 71),
    mask = noise(60, 60)
  for (const place of [
    [41.3, 0, 0, 27.6, 9.4, 11.7],
    [0, 41.3, -27.6, 0, 40.1, 9.3],
    [30, 14, -11, 25, 18.2, 8.1],
  ] as const) {
    const doc = await openPdfPages(
      page(paint(place), [picture(photo, '/ColorSpace/DeviceGray/SMask 6 0 R'), picture(mask)]),
    )
    const whole = await drawn(doc)
    const part = await drawn(doc, { region: { x: 13, y: 17, width: 21, height: 15 } })
    let wrong = 0
    for (let y = 0; y < 15; y++)
      for (let x = 0; x < 21; x++) if (part.at(x, y) !== whole.at(x + 13, y + 17)) wrong++
    expect(wrong).toBe(0)
    doc.close()
  }
})

it('gives a small sign the same pixels at each place that has the same fraction', async () => {
  const sign = noise(40, 40)
  const at = (x: number, y: number): Place => [9.5, 0, 0, 9.5, x, y]
  const code = [at(3.25, 4.5), at(20.25, 4.5), at(37.75, 31.25)].map(paint).join('')
  const result = await drawn(page(code, [picture(sign)]))
  for (let y = 4; y < 14; y++)
    for (let x = 3; x < 13; x++) expect(result.at(x, y)).toBe(result.at(x + 17, y))
  // Its cells are built from smaller ones, so they are close to the mean.
  let sum = 0,
    seen = 0
  for (const place of [at(3.25, 4.5), at(37.75, 31.25)])
    for (let y = 0; y < side; y++)
      for (let x = 0; x < side; x++) {
        const value = mean(sign, place, x, y)
        if (value === undefined) continue
        sum += Math.abs((result.at(x, y) & 255) - value)
        seen++
      }
  expect(sum / seen).toBeLessThan(6)
})

it('keeps a large picture in place when it occurs again at another part of a pixel', async () => {
  const width = 2100,
    height = 2000
  const value = (u: number, v: number) => 127.5 + 60 * Math.sin(12 * u) + 60 * Math.cos(12 * v)
  const wave: Gray = {
    width,
    height,
    at: (x, y) => Math.round(value((x + 0.5) / width, (y + 0.5) / height)),
  }
  const places = [
    [80, 0, 0, 80, 10.25, 5.5],
    [80, 0, 0, 80, 10.75, 100.125],
  ] as const
  const code = places
    .map(([a, , , d, x, y]) => `q ${a} 0 0 ${d} ${x} ${200 - y - d} cm /X Do Q `)
    .join('')
  const { at } = await drawn(
    pageFile(code, '/XObject<</X 5 0 R>>', [picture(wave)], '', '', '100 200'),
  )
  for (const [, , , , left, top] of places) {
    let most = 0
    for (let y = Math.ceil(top); y < top + 79; y++)
      for (let x = Math.ceil(left); x < left + 79; x++) {
        const right = value((x + 0.5 - left) / 80, (y + 0.5 - top) / 80)
        most = Math.max(most, Math.abs((at(x, y) & 255) - right))
      }
    // Half a pixel beside the place would be up to 9.
    expect(most).toBeLessThan(1.5)
  }
})
