import { readFileSync } from 'node:fs'
import { deflateSync } from 'node:zlib'
import sharp from 'sharp'
import { expect, it } from 'vitest'
import { ImageError } from '../src/errors.ts'
import { findCopies } from '../src/index.ts'
import { preview } from '../src/inspect/node.ts'
import { openPdf } from '../src/readers/pdf.ts'
import { bits, page, region, segment } from './helpers/jbig2.ts'
import { pdf, streamObject } from './helpers/pdf.ts'
import { thinInk } from './helpers/pdf-ink.ts'

type Dataset = Awaited<ReturnType<Awaited<ReturnType<typeof openPdf>>['select']>>
async function level(dataset: Dataset, resolutionLevel: number) {
  const request = { displayAxes: ['x', 'y'], fixedIndices: [], resolutionLevel } as const
  const bands: Uint8Array[] = []
  let width = 0,
    height = 0
  for await (const block of dataset.readPlane(request)) {
    width = block.width
    height += block.height
    bands.push(block.data)
  }
  if (!height) throw new Error('Missing picture')
  return { width, height, data: Buffer.concat(bands) }
}
/** The largest and the average difference between a smaller page and the mean of the full page. */
async function apart(file: Uint8Array, page = 1) {
  const dataset = await (await openPdf(file)).select({ page })
  const full = await level(dataset, 0)
  const found = []
  for (const [index, scale] of [2, 4, 8].entries()) {
    const small = await level(dataset, index + 1)
    expect([small.width, small.height]).toEqual([
      Math.ceil(full.width / scale),
      Math.ceil(full.height / scale),
    ])
    let most = 0,
      all = 0
    for (let y = 0; y < small.height; y++)
      for (let x = 0; x < small.width; x++)
        for (let c = 0; c < 3; c++) {
          let sum = 0,
            count = 0
          for (let j = y * scale; j < Math.min(full.height, (y + 1) * scale); j++)
            for (let i = x * scale; i < Math.min(full.width, (x + 1) * scale); i++) {
              sum += Number(full.data[(j * full.width + i) * 3 + c])
              count++
            }
          const own = Number(small.data[(y * small.width + x) * 3 + c])
          most = Math.max(most, Math.abs(own - sum / count))
          all += Math.abs(own - sum / count)
        }
    found.push({ most, average: all / small.data.length })
  }
  return found
}

const bytes = (data: Uint8Array) => Buffer.from(data).toString('latin1')
const picture = (width: number, height: number, bits: number, space: string, extra = '') =>
  `/Subtype/Image/Width ${width}/Height ${height}/BitsPerComponent ${bits}/ColorSpace/${space} ${extra}`
/** Slow changes of color, so that a mean and an interpolated sample are close. */
function colors(width: number, height: number) {
  const data = new Uint8Array(width * height * 3)
  for (let y = 0, p = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      data[p++] = 40 + (180 * x) / width
      data[p++] = 220 - (150 * y) / height
      data[p++] = 90 + (60 * (x + y)) / (width + height)
    }
  return data
}
/** Rows of small marks, one bit a sample. */
function marks(width: number, height: number) {
  const row = Math.ceil(width / 8)
  const data = new Uint8Array(row * height)
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++)
      if (y % 9 < 5 && (x * 7 + (y >> 2) * 5) % 11 < 4)
        data[y * row + (x >> 3)] = Number(data[y * row + (x >> 3)]) | (128 >> (x & 7))
  return data
}
const soft = Uint8Array.from({ length: 48 * 40 }, (_, i) => (i % 48) * 5)
const media = (code: string, first: string, extra: string[] = [], attrs = '') =>
  pdf(code, first, `/MediaBox[0 0 203 123] ${attrs}`, extra)
const whole = 'q 203 0 0 123 0 0 cm /X Do Q '
const inside = 'q 160 0 0 80 24 11 cm /Y Do Q'
const paper = streamObject(picture(203, 123, 8, 'DeviceRGB'), bytes(colors(203, 123)))

it('gives the mean of the full page at each smaller size', async () => {
  const text = streamObject(picture(203, 123, 1, 'DeviceGray'), bytes(marks(203, 123)))
  const ink = streamObject(
    '/Subtype/Image/ImageMask true/Width 160/Height 80/BitsPerComponent 1',
    bytes(marks(160, 80)),
  )
  // The color has fewer samples than its mask, as in most scans with layers.
  const color = (mask: string) =>
    streamObject(picture(40, 20, 8, 'DeviceRGB', mask), bytes(colors(40, 20)))
  const hard = streamObject(
    '/Subtype/Image/ImageMask true/Width 160/Height 80/BitsPerComponent 1',
    bytes(marks(160, 80)),
  )
  const smooth = streamObject(picture(48, 40, 8, 'DeviceGray'), bytes(soft))
  const row = (data: Uint8Array) => bytes(deflateSync(data))
  const veil = Uint8Array.from({ length: 203 * 123 }, (_, i) => (i * 7) % 256)
  const files = {
    'one color layer by row': media(whole, paper),
    'compressed color with a soft mask by row': media(
      whole,
      streamObject(
        picture(203, 123, 8, 'DeviceRGB', '/Filter/FlateDecode/SMask 6 0 R'),
        row(colors(203, 123)),
      ),
      [streamObject(picture(203, 123, 8, 'DeviceGray', '/Filter/FlateDecode'), row(veil))],
    ),
    'one bit': media(whole, text),
    'one bit, other way': media(whole, text.replace('/Width', '/Decode[1 0]/Width')),
    'one bit, two colors': media(
      whole,
      text.replace('/DeviceGray', '[/Indexed/DeviceRGB 1<204080f0c010>]'),
    ),
    'colored ink': media(`${whole}1 .2 0 rg ${inside}`, paper, [ink]),
    'mask with more samples': media(whole + inside, paper, [color('/Mask 7 0 R'), hard]),
    'soft mask': media(whole + inside, paper, [color('/SMask 7 0 R'), smooth]),
  }
  for (const [name, file] of Object.entries(files)) {
    // Rounding, and interpolation where the color has fewer samples than the page.
    const limit = name.startsWith('one bit') || name.endsWith('by row') ? 0.51 : 3
    for (const { most } of await apart(file)) expect(most, name).toBeLessThan(limit)
  }
  const shown = await preview(files['one bit'], { page: 1, width: 51, height: 31, format: 'png' })
  const seen = await sharp(shown.bytes).greyscale().raw().toBuffer()
  const small = await level(await (await openPdf(files['one bit'])).select({ page: 1 }), 2)
  expect(seen).toEqual(Buffer.from(small.data.filter((_, i) => i % 3 === 0)))
})

it('turns a smaller page and keeps JPEG layers, colors for transparent and coarse layers right', async () => {
  const text = streamObject(picture(203, 123, 1, 'DeviceGray'), bytes(marks(203, 123)))
  for (const turn of [90, 180, 270])
    for (const { most } of await apart(media(whole, text, [], `/Rotate ${turn}`)))
      expect(most, String(turn)).toBeLessThan(0.51)
  const jpeg = await sharp(colors(203, 123), { raw: { width: 203, height: 123, channels: 3 } })
    .jpeg({ quality: 95, chromaSubsampling: '4:4:4' })
    .toBuffer()
  const photo = streamObject(picture(203, 123, 8, 'DeviceRGB', '/Filter/DCTDecode'), bytes(jpeg))
  const hard = streamObject(
    '/Subtype/Image/ImageMask true/Width 160/Height 80/BitsPerComponent 1',
    bytes(marks(160, 80)),
  )
  for (const { most } of await apart(media(`${whole}0 0 1 rg ${inside}`, photo, [hard])))
    expect(most).toBeLessThan(6)
  // JPEG 2000 takes its smaller sizes from the wavelets, which are close to the mean.
  const tile = readFileSync('tests/fixtures/aperio-33003-first-tile.j2k')
  const slide = streamObject(picture(256, 256, 8, 'DeviceRGB', '/Filter/JPXDecode'), bytes(tile))
  const drawn = 'q 256 0 0 256 0 0 cm /X Do Q 0 0 1 rg q 160 0 0 80 24 16 cm /Y Do Q'
  for (const { average } of await apart(pdf(drawn, slide, '/MediaBox[0 0 256 256]', [hard])))
    expect(average).toBeLessThan(2)
  // Black is transparent here.
  const keyed = streamObject(
    picture(160, 80, 8, 'DeviceGray', '/Mask[0 0]'),
    bytes(Uint8Array.from({ length: 160 * 80 }, (_, i) => (i % 7 ? 200 : 0))),
  )
  for (const { most } of await apart(media(whole + inside, paper, [keyed])))
    expect(most).toBeLessThan(0.51)
})

it('compares a large scan at a smaller size and still finds a clipping of it', async () => {
  const width = 1200,
    height = 1000
  const page = new Uint8Array(width * height)
  let seed = 7
  for (let y = 0; y < height; y += 20)
    for (let x = 0; x < width; x += 20) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
      for (let j = 0; j < 20; j++)
        page.fill(seed >>> 24, (y + j) * width + x, (y + j) * width + x + 20)
    }
  const clip = await sharp(page, { raw: { width, height, channels: 1 } })
    .extract({ left: 300, top: 200, width: 500, height: 400 })
    .png()
    .toBuffer()
  const scan = streamObject(picture(width, height, 8, 'DeviceGray'), bytes(page))
  const file = new File(
    [pdf('1200 0 0 1000 0 0 cm /X Do', scan, '/MediaBox[0 0 1200 1000]')],
    'a.pdf',
  )
  const report = await findCopies([file, new File([Uint8Array.from(clip)], 'clip.png')])
  expect(report.files).toMatchObject([
    { name: 'a.pdf#page=1', width, height, reduced: true },
    { name: 'clip.png' },
  ])
  expect(report.links).toMatchObject([{ from: 'clip.png', to: 'a.pdf#page=1', kind: 'inside' }])
  expect(report.links[0]?.corners[0]?.x).toBeCloseTo(300, -0.5)
  expect(report.links[0]?.corners[0]?.y).toBeCloseTo(200, -0.5)
})

it('ends each of 512 damaged pages at a smaller size with pixels or an ImageError', async () => {
  const hard = streamObject(
    '/Subtype/Image/ImageMask true/Width 16/Height 8/BitsPerComponent 1',
    bytes(marks(16, 8)),
  )
  const color = streamObject(picture(4, 2, 8, 'DeviceRGB', '/Mask 7 0 R'), bytes(colors(4, 2)))
  const text = streamObject(picture(24, 16, 1, 'DeviceGray'), bytes(marks(24, 16)))
  const good = pdf(
    'q 24 0 0 16 0 0 cm /X Do Q q 16 0 0 8 4 4 cm /Y Do Q',
    text,
    '/MediaBox[0 0 24 16]',
    [color, hard],
  )
  let seed = 911
  const next = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed
  }
  let pictures = 0
  for (let i = 0; i < 512; i++) {
    const file = Buffer.from(good)
    for (let j = 0; j <= i % 4; j++) {
      const at = 9 + (next() % (file.length - 9))
      file[at] = (file[at] ?? 0) ^ (1 << (next() % 8))
    }
    try {
      const dataset = await (await openPdf(file)).select({ page: 1 })
      const small = await level(dataset, 1 + (i % (dataset.descriptor.levels.length - 1 || 1)))
      expect(small.data.length).toBe(small.width * small.height * 3)
      pictures++
    } catch (error) {
      expect(error).toBeInstanceOf(ImageError)
    }
  }
  expect(pictures).toBeGreaterThan(100)
}, 2500)

it('applies a one-bit mask before averaging the visible samples', async () => {
  const mask = streamObject('/Subtype/Image/Width 8/Height 136/ImageMask true', '\x55'.repeat(136))
  const stripes = streamObject(picture(8, 136, 1, 'DeviceGray', '/Mask 6 0 R'), '\xaa'.repeat(136))
  const file = pdf('8 0 0 136 0 0 cm /X Do', stripes, '/MediaBox[0 0 8 136]', [mask])
  for (const { most } of await apart(file)) expect(most).toBe(0)
})

it('includes both strips when they meet inside a smaller pixel', async () => {
  const strip = (height: number, value: number) =>
    streamObject(picture(8, height, 8, 'DeviceGray'), String.fromCharCode(value).repeat(8 * height))
  const file = pdf(
    'q 8 0 0 3 0 0 cm /X Do Q 8 0 0 5 0 3 cm /Y Do',
    strip(3, 0),
    '/MediaBox[0 0 8 8]',
    [strip(5, 255)],
  )
  for (const { most } of await apart(file)) expect(most).toBeLessThanOrEqual(0.5)
})

it('keeps hidden colors out of the mean with a larger soft mask', async () => {
  const mask = streamObject(picture(8, 8, 8, 'DeviceGray'), '\xff\xff\0\0'.repeat(16))
  const stripes = streamObject(picture(4, 4, 8, 'DeviceGray', '/SMask 6 0 R'), '\xff\0'.repeat(8))
  const file = pdf('8 0 0 8 0 0 cm /X Do', stripes, '/MediaBox[0 0 8 8]', [mask])
  for (const { most } of await apart(file)) expect(most).toBe(0)
})

it('counts the white margin when a clip ends inside a smaller pixel', async () => {
  const black = streamObject(picture(16, 16, 8, 'DeviceGray'), '\0'.repeat(256))
  const file = pdf('0 0 15 16 re W n 16 0 0 16 0 0 cm /X Do', black, '/MediaBox[0 0 16 16]')
  for (const { most } of await apart(file)) expect(most).toBeLessThanOrEqual(0.5)
})

it('keeps hidden JPEG samples out of the reduced page', async () => {
  const stripes = Buffer.from('\xff\0'.repeat(128), 'latin1')
  const jpeg = await sharp(stripes, { raw: { width: 16, height: 16, channels: 1 } })
    .toColourspace('b-w')
    .jpeg({ quality: 100 })
    .toBuffer()
  const pictureBytes = streamObject(
    picture(16, 16, 8, 'DeviceGray', '/Filter/DCTDecode/SMask 6 0 R'),
    bytes(jpeg),
  )
  const mask = streamObject(picture(16, 16, 8, 'DeviceGray'), bytes(stripes))
  const file = pdf('16 0 0 16 0 0 cm /X Do', pictureBytes, '/MediaBox[0 0 16 16]', [mask])
  for (const { most } of await apart(file)) expect(most).toBeLessThan(2)
})

it('keeps hidden JPEG colors out of a page with JBIG2 text', async () => {
  const stripes = Buffer.from('\xff\0'.repeat(280), 'latin1')
  const jpeg = await sharp(stripes, { raw: { width: 16, height: 35, channels: 1 } })
    .toColourspace('b-w')
    .jpeg({ quality: 100 })
    .toBuffer()
  const color = streamObject(
    picture(16, 35, 8, 'DeviceGray', '/Filter/DCTDecode/Mask 6 0 R'),
    bytes(jpeg),
  )
  const body = page(16, 35)
  // Each two-pixel region shows the white sample and hides the black one.
  for (let y = 0, id = 2; y < 35; y++)
    for (let x = 0; x < 16; x += 2)
      body.push(...segment(id++, 38, [...region(2, 1, x, y), 1, ...bits('0000100101')]))
  const mask = streamObject(
    '/Subtype/Image/Width 16/Height 35/Filter/JBIG2Decode/ImageMask true',
    bytes(Uint8Array.from(body)),
  )
  const file = pdf('16 0 0 35 0 0 cm /X Do', color, '/MediaBox[0 0 16 35]', [mask])
  for (const { most } of await apart(file)) expect(most).toBeLessThan(2)
})

it('keeps ink dark when the picture under the mask holds the whole page', async () => {
  const [width, height] = [480, 512]
  // Words of 56 by 32 black pixels, next to the grid of the JPEG blocks.
  const cover = page(width, height)
  const words = Buffer.alloc(width * height, 255)
  const black = bits(`00100110101000000101000${'11'.repeat(31)}`)
  for (let y = 3, id = 2; y < height; y += 128)
    for (let x = 3; x < width; x += 160) {
      cover.push(...segment(id++, 38, [...region(56, 32, x, y), 1, ...black]))
      for (let row = y; row < y + 32; row++) words.fill(40, row * width + x, row * width + x + 56)
    }
  const mask = streamObject(
    `/Subtype/Image/Width ${width}/Height ${height}/Filter/JBIG2Decode/ImageMask true`,
    bytes(Uint8Array.from(cover)),
  )
  // Only the first word has white around it. The other eleven have the same ink under the mask.
  const one = words.map((value, i) => (i < 64 * width && i % width < 80 ? value : 40))
  for (const ink of [words, one, words.map((value) => (value === 40 ? 40 : 60))]) {
    const jpeg = await sharp(ink, { raw: { width, height, channels: 1 } })
      .toColourspace('b-w')
      .jpeg({ quality: 10 })
      .toBuffer()
    expect(jpeg.length).toBeLessThan((width * height) / 80)
    const color = streamObject(
      picture(width, height, 8, 'DeviceGray', '/Filter/DCTDecode/Mask 6 0 R'),
      bytes(jpeg),
    )
    const box = `/MediaBox[0 0 ${width} ${height}]`
    const file = pdf(`${width} 0 0 ${height} 0 0 cm /X Do`, color, box, [mask])
    for (const { most, average } of await apart(file)) {
      expect(average).toBeGreaterThan(0)
      expect(most).toBeLessThanOrEqual(0.5)
    }
  }
})

it('keeps thin strokes dark even when the hidden rows between them are white', async () => {
  for (const { most } of await apart(await thinInk())) expect(most).toBeLessThanOrEqual(0.5)
})

it('counts repeated ink rows on a stretched and cropped scan', async () => {
  for (const { most } of await apart(await thinInk('stretch')))
    expect(most).toBeLessThanOrEqual(0.5)
})

it('counts only the paper visible between strokes', async () => {
  for (const { most } of await apart(await thinInk('paper'))) expect(most).toBeLessThanOrEqual(0.5)
})

it('counts the background and mask against the working limit for a small scan', async () => {
  const file = await thinInk('paper')
  const read = async (maxWorkingBytes: number) =>
    level(await (await openPdf(file, { maxWorkingBytes })).select({ page: 1 }), 3)
  await expect(read(65536)).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
  expect((await read(300000)).data.length).toBe(32 * 32 * 3)
})
