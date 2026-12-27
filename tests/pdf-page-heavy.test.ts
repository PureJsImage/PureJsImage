import { deflateSync } from 'node:zlib'
import sharp from 'sharp'
import { afterEach, expect, it, vi } from 'vitest'
import { cite, openCitation } from '../src/cite/node.ts'
import { colorsOf } from '../src/cite/packed.ts'
import { Paper } from '../src/cite/paper.ts'
import { ImageError } from '../src/errors.ts'
import { openPdfPages } from '../src/pdf-pages/index.ts'
import { Kept } from '../src/readers/pdf/kept.ts'
import { sheet, type Written } from './helpers/cite.ts'
import { page as jbig2Page, region as jbig2Region, segment } from './helpers/jbig2.ts'
import { streamObject } from './helpers/pdf.ts'
import { pageFile } from './helpers/pdf-page.ts'
import { drawn } from './helpers/pdf-read.ts'

afterEach(() => {
  vi.restoreAllMocks()
})

const fonts = '/Font<</F<</Type/Font/Subtype/Type1/BaseFont/Helvetica/Encoding/WinAnsiEncoding>>>>'
/** Many short lines, as a map has them. */
const lines = (count: number) =>
  Array.from({ length: count }, (_, i) => {
    const [x, y] = [30 + 5 * (i % 110), 20 + 3 * Math.floor(i / 110)]
    return `${x} ${y} m ${x + 3} ${y + 2} l S`
  }).join('\n')

it('reads the same words behind paths, and still finds a clip among them', async () => {
  const words = 'BT /F 10 Tf 60 700 Td (inside) Tj 300 0 Td (outside) Tj ET'
  const text = async (code: string) => {
    const doc = await openPdfPages(pageFile(code, fonts, [], '', '', '612 792'))
    const { lines, notes } = await doc.text(1)
    doc.close()
    return { lines, notes }
  }
  const paths = `0.5 w 1 0 0 RG ${lines(40)} 5 5 20 20 re B* 8 .5 l n 1 2 m -3. +4 l 5 6 7 8 v h s 1000000. 0 m f\n`
  for (const clip of ['50 650 200 100 re W n', '50 650 m 250 650 l 250 750 l 50 750 l h W* n'])
    for (const before of [paths, `${paths}1 1 m `])
      expect(await text(`${before}${clip} ${paths} ${words}`)).toEqual(
        await text(`${clip} ${words}`),
      )
  expect(await text(`${paths}${words}`)).toEqual(await text(words))
})

it('draws long lines with little memory as with much of it', async () => {
  const zigzag = (y: number) =>
    `20 ${y} m ${Array.from({ length: 600 }, (_, i) => `${20.3 + 0.95 * i} ${y + (i % 2) * 23.7} l`).join(' ')}`
  const code = Array.from({ length: 16 }, (_, i) =>
    [`${i % 7}.4 w 0.${i % 9} g`, zigzag(20 + 24 * i), i % 3 ? 'S' : 'f*'].join(' '),
  ).join('\n')
  const file = pageFile(code, '', [], '', '', '612 792')
  const limits = { maxWorkingBytes: 1_500_000 }
  const usual = await drawn(file)
  const small = await openPdfPages(file, { limits })
  const same = await drawn(small)
  small.close()
  expect(Buffer.compare(same.data, usual.data)).toBe(0)
  expect(same.notes).toEqual(usual.notes)
})

it('does no work for the hidden parts of long lines', async () => {
  // A wide pen makes many overlapping shapes, of which the clip shows some or none.
  const dashes = '500 w [3 2] 0 d 0 300 m 60000 301 l S'
  const code = (clip: string) => `${lines(3000)} q ${clip} re W n ${dashes} Q`
  const limits = { maxWorkingBytes: 6_000_000, maxPageSteps: 30_000_000 }
  for (const clip of ['700 0 9 9', '300 100 40 3']) {
    const file = pageFile(code(clip), '', [], '', '', '612 792')
    const usual = await drawn(file)
    const small = await openPdfPages(file, { limits })
    expect(Buffer.compare((await drawn(small)).data, usual.data)).toBe(0)
    small.close()
  }
})

/** A scan of a low page with invisible words. */
async function scan(words: readonly Written[], width: number) {
  const height = Math.round((width * 306) / 612)
  const pixels = new Uint8Array(width * height).fill(240)
  for (let i = 0; i < pixels.length; i++)
    if ((i % width) % 90 < 12 && (i >> 11) % 40 < 9) pixels[i] = 30 + (i % 50)
  const jpeg = await sharp(pixels, { raw: { width, height, channels: 1 } })
    .jpeg()
    .toBuffer()
  const text = words.map(([text, x, y]) => `1 0 0 1 ${x} ${y} Tm (${text}) Tj`).join(' ')
  return pageFile(
    `q 612 0 0 306 0 0 cm /X Do Q BT 3 Tr /F 10 Tf ${text} ET`,
    `${fonts}/XObject<</X 5 0 R>>`,
    [
      streamObject(
        `/Type/XObject/Subtype/Image/Width ${width}/Height ${height}/BitsPerComponent 8/ColorSpace/DeviceGray/Filter/DCTDecode`,
        jpeg.toString('latin1'),
      ),
    ],
    '',
    '',
    '612 306',
  )
}

it('gives the same pixels from a picture that is kept', async () => {
  const file = await scan([], 850)
  const [once, again] = [await openPdfPages(file), await openPdfPages(file, {}, 8 << 20)]
  const find = vi.spyOn(Kept.prototype, 'find')
  const region = { x: 300, y: 100, width: 400, height: 200 }
  for (const options of [{ width: 850 }, { width: 840, region }, { width: 850, region }, {}]) {
    const [a, b] = [await drawn(once, options), await drawn(again, options)]
    expect(Buffer.compare(a.data, b.data)).toBe(0)
    expect(b.notes).toEqual(a.notes)
  }
  expect(find.mock.results.map(({ value }) => value !== undefined)).toContain(true)
  once.close()
  again.close()
})

it('decodes a scan with one bit for each pixel once for all its drawings', async () => {
  const [width, height] = [2900, 2912]
  const bits = [
    ...jbig2Page(width, height),
    ...segment(2, 38, [...jbig2Region(width, height), 2, 3, -1, 255, 172]),
  ]
  const image = streamObject(
    `/Type/XObject/Subtype/Image/Width ${width}/Height ${height}/BitsPerComponent 1/ColorSpace/DeviceGray/Filter/JBIG2Decode`,
    Buffer.from(bits).toString('latin1'),
  )
  const file = pageFile(
    'q 612 0 0 612 0 0 cm /X Do Q',
    '/XObject<</X 5 0 R>>',
    [image],
    '',
    '',
    '612 612',
  )
  const [once, again] = [await openPdfPages(file), await openPdfPages(file, {}, 8 << 20)]
  const add = vi.spyOn(Kept.prototype, 'add')
  const region = { x: 200, y: 100, width: 60, height: 50 }
  for (const options of [{ width: 700 }, { width: 1400, region }, { width: 1390, region }]) {
    const [a, b] = [await drawn(once, options), await drawn(again, options)]
    expect(Buffer.compare(a.data, b.data)).toBe(0)
    expect(b.notes).toEqual(a.notes)
  }
  expect(add).toHaveBeenCalledTimes(1)
  once.close()
  again.close()
})

it('keeps no more than its memory holds', () => {
  const resources = {}
  const stream = (start: number) => ({ dict: new Map(), start, length: 0, id: start, gen: 0 })
  const kept = new Kept(5 << 20)
  const keep = (start: number, size: number) => {
    const fits = kept.claim(stream(start), size)
    if (fits) kept.add(stream(start), new Uint8Array(size), resources, 1)
    return fits
  }
  expect([keep(1, 2 << 20), keep(2, 2 << 20)]).toEqual([true, true])
  expect([keep(3, 1000), keep(4, 6 << 20)]).toEqual([false, false])
  const known = () => [1, 2, 5].filter((start) => kept.find(stream(start), resources, 1))
  expect(known()).toEqual([1, 2])
  keep(5, 3 << 20)
  expect(known()).toEqual([2, 5])
  // Another size or other resources can give other colors.
  expect(kept.find(stream(2), resources, 2)).toBeUndefined()
  expect(kept.find(stream(2), {}, 1)).toBeUndefined()
  kept.clear()
  expect(known()).toEqual([])
})

it('reads the long commands of a page once', async () => {
  const code = `0.2 w ${lines(60_000)} BT /F 10 Tf 60 700 Td (inside) Tj ET`
  const packed = deflateSync(code).toString('latin1')
  const file = pageFile('', fonts, [streamObject('/Filter/FlateDecode', packed)], '/Contents 5 0 R')
  const doc = await openPdfPages(file, {}, 8 << 20)
  const add = vi.spyOn(Kept.prototype, 'add')
  const region = { x: 10, y: 10, width: 40, height: 30 }
  const first = await doc.text(1)
  const part = await drawn(doc, { region })
  expect(await doc.text(1)).toEqual(first)
  expect(add).toHaveBeenCalledTimes(1)
  doc.close()
  const plain = await openPdfPages(file)
  expect(await plain.text(1)).toEqual(first)
  expect(Buffer.compare((await drawn(plain, { region })).data, part.data)).toBe(0)
  plain.close()
})

it('draws a scan once for the pixels of all places', async () => {
  const words = [80, 420].flatMap((x) => [260, 60].map((y) => ['37.5', x, y] as const))
  const file = await scan(words, 1410)
  const draw = vi.spyOn(Paper.prototype, 'draw')
  const answer = await cite(file, { find: '37.5', page: 1 })
  expect(answer.citations.length).toBeGreaterThan(2)
  // One drawing is as wide as the scan. The others are the whole page and the picture.
  expect(draw.mock.calls.filter(([, width]) => width === 1410)).toHaveLength(1)
  const last = answer.citations.at(-1)
  if (!last) throw new Error('No citation')
  expect((await openCitation(last, { file })).checks.pixels).toBe(true)
})

it('cuts only the part of a page that needs too much memory', async () => {
  const file = sheet([['North pit', 66, 746]], `0.2 w ${lines(24_000)} 1 w`)
  const draw = vi.spyOn(Paper.prototype, 'draw')
  const paper = await Paper.open(file, { limits: { maxWorkingBytes: 11_000_000 } })
  const whole = await paper.whole(1)
  paper.close()
  const parts = draw.mock.calls.map(([, , { y, height }]) => [y, height])
  expect(parts.length).toBeGreaterThan(2)
  // Each part is drawn once, and only a part that failed is cut in half.
  expect(new Set(parts.map(String)).size).toBe(parts.length)
  const usual = await drawn(file, { width: 952 })
  expect(whole && Buffer.compare(colorsOf(whole.rgb).data, usual.data)).toBe(0)
})

it('does not cut a page that is damaged', async () => {
  const draw = vi
    .spyOn(Paper.prototype, 'draw')
    .mockRejectedValue(new ImageError('INVALID_INPUT', 'x'))
  const paper = await Paper.open(sheet([['North pit', 66, 746]]), {})
  expect(await paper.whole(1)).toBeUndefined()
  expect(draw).toHaveBeenCalledTimes(1)
  paper.close()
})
