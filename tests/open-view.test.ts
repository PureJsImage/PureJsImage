import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import sharp from 'sharp'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { openView, type PositionFormula, type ViewPicture } from '../src/index.ts'
import { openPdfPages } from '../src/pdf-pages/index.ts'
import { encodeGsf } from '../src/scientific/formats/gsf.ts'
import { openView as browserView } from '../src/view/browser.ts'
import { viewCommand } from '../src/view/cli.ts'
import { createNetCdfClassicFixture } from './helpers/netcdf-classic-fixture.ts'
import { twoPages } from './helpers/pdf.ts'
import { pageFile } from './helpers/pdf-page.ts'
import { counted, npy, tiff } from './support/programs/files.ts'

type Rgb = readonly [number, number, number]
interface Dot {
  readonly x: number
  readonly y: number
  readonly color: Rgb
}

const red: Rgb = [230, 20, 30]
const blue: Rgb = [20, 40, 230]

/** Gray paper with filled squares of 41 pixels around the dots. */
function paper(width: number, height: number, dots: readonly Dot[] = []) {
  const data = Buffer.alloc(3 * width * height, 200)
  for (const { x, y, color } of dots)
    for (let row = Math.max(0, y - 20); row <= Math.min(height - 1, y + 20); row++)
      for (let column = Math.max(0, x - 20); column <= Math.min(width - 1, x + 20); column++)
        data.set(color, 3 * (row * width + column))
  return sharp(data, { raw: { width, height, channels: 3 } })
}

/** The middle of all pixels of a color, as another program sees the picture. */
async function middleOf({ bytes }: Pick<ViewPicture, 'bytes'>, color: Rgb) {
  const { data, info } = await sharp(bytes)
    .toColourspace('srgb')
    .raw()
    .toBuffer({ resolveWithObject: true })
  const sum = { x: 0, y: 0, count: 0 }
  for (let i = 0; i < info.width * info.height; i++) {
    const far = color.some((value, c) => Math.abs((data[i * info.channels + c] ?? 0) - value) > 60)
    if (far) continue
    sum.x += i % info.width
    sum.y += Math.floor(i / info.width)
    sum.count++
  }
  return { x: sum.x / sum.count, y: sum.y / sum.count, count: sum.count }
}

/** Follow the printed formula at a pixel of a strip. */
function solve(formula: string, pixel: number) {
  const parts =
    /^(?:(?<first>\d+) (?<sign>[+-]) )?(?:floor\(\(|\()?p[xy](?: - (?<start>\d+))?(?: \+ 0\.5\) \* (?<length>\d+) \/ (?<size>\d+))?\)?$/u.exec(
      formula,
    )?.groups
  if (!parts) throw Error(`This is no formula: ${formula}`)
  const { first = 0, sign, start = 0, length, size } = parts
  const local = pixel - Number(start)
  const step = length ? Math.floor(((local + 0.5) * Number(length)) / Number(size)) : local
  return Number(first) + (sign === '-' ? -step : step)
}
function place(position: readonly PositionFormula[], { x, y }: { x: number; y: number }) {
  const line = position.find(
    ({ px, py }) => (!px || (px[0] <= x && x <= px[1])) && (!py || (py[0] <= y && y <= py[1])),
  )
  if (!line) throw Error('No line of the formula holds this pixel')
  return { x: solve(line.x, x), y: solve(line.y, y) }
}
const listOf = (position: PositionFormula | readonly PositionFormula[] | undefined) =>
  position ? [position].flat() : []
const near = (found: { x: number; y: number }, dot: { x: number; y: number }, within: number) => {
  expect(Math.abs(found.x - dot.x)).toBeLessThanOrEqual(within)
  expect(Math.abs(found.y - dot.y)).toBeLessThanOrEqual(within)
}

describe('openView', () => {
  it('makes pictures of the size that the vendors give in their examples', async () => {
    const blank = (width: number, height: number) =>
      sharp({ create: { width, height, channels: 3, background: '#c8c8c8' } })
        .png()
        .toBuffer()
    // The shapes are theirs (16:9 and 4:3). The files are smaller, but above each limit.
    for (const [model, width, height, expected] of [
      ['claude', 1600, 900, { width: 1456, height: 819, tokens: 1560 }],
      ['claude-sonnet-4-5-20250929', 1400, 1050, { width: 1269, height: 952, tokens: 1564 }],
      ['claude-opus-5-6', 2688, 1512, { width: 2576, height: 1449, tokens: 4784 }],
      // 2,048 pixels, and 2,500 squares of 32 pixels that cost 1.2 tokens each.
      ['gpt-5.6-sol', 2200, 1100, { width: 2048, height: 1024, tokens: 2458 }],
    ] as const) {
      const view = await openView(await blank(width, height), { for: model })
      expect(view.overview).toMatchObject(expected)
      await view.close()
    }
    const small = await openView(await blank(900, 600), { maxEdge: 640, maxTokens: 300 })
    expect(small.overview).toMatchObject({ width: 588, height: 392, tokens: 294 })
    await small.close()
  })

  it('gives the same file pixel in the formula and toFile at both edges', async () => {
    const view = await openView(await paper(257, 171).png().toBuffer(), { maxEdge: 64 })
    try {
      const tiny = await view.zoom({ x: 251, y: 167, width: 6, height: 4 })
      for (const picture of [view.overview, tiny]) {
        for (const x of [0, picture.width - 1])
          for (const y of [0, picture.height - 1])
            expect(picture.toFile(x, y)).toMatchObject(place(picture.position, { x, y }))
      }
    } finally {
      await view.close()
    }
  })

  it('leads from a picture back to pixels of the file, also through its formula', async () => {
    const dots = [
      { x: 2890, y: 70, color: red },
      { x: 610, y: 1855, color: blue },
    ]
    const view = await openView(await paper(3000, 2000, dots).jpeg().toBuffer())
    const { overview } = view
    expect([view.width, view.height]).toEqual([3000, 2000])
    expect(overview.region).toEqual({ x: 0, y: 0, width: 3000, height: 2000 })
    expect(view.hidden).toBe(
      'Letters smaller than about 14 pixels of the file are not readable here, and other small marks can be missing. Codes and numbers below about 23 pixels are easily misread. Zoom to see them.',
    )
    for (const dot of dots) {
      const pixel = await middleOf(overview, dot.color)
      near(view.toFile(pixel.x, pixel.y), dot, 3)
      near(place(overview.position, pixel), dot, 3)
      near(view.fromFile(dot.x, dot.y) ?? { x: 0, y: 0 }, pixel, 1)

      const part = await view.zoom({ x: dot.x - 300, y: dot.y - 250, width: 700, height: 500 })
      expect(part.scale).toBe(1)
      const inside = await middleOf(part, dot.color)
      expect(part.toFile(inside.x, inside.y)).toEqual({ ...point(dot), stored: point(dot) })
      near(place(part.position, inside), dot, 0.5)
      expect(part.fromFile(5, 1000)).toBeUndefined()
    }
    // A model writes fractions and parts over the edge. Only a part next to the image is refused.
    const edge = await view.zoom({ x: 2899.5, y: -20, width: 400, height: 119.2 })
    expect(edge.region).toEqual({ x: 2899, y: 0, width: 101, height: 100 })
    await expect(view.zoom({ x: 3000, y: 0, width: 10, height: 10 })).rejects.toThrow(
      /outside the image, which has 3,000 x 2,000 pixels/u,
    )
    await view.close()
  })

  it('shows a photo upright and says where its pixels are stored', async () => {
    const dot = { x: 300, y: 50, color: red }
    for (const orientation of [2, 3, 5, 6, 8]) {
      const data = await paper(360, 252, [dot]).withMetadata({ orientation }).jpeg().toBuffer()
      const upright = await sharp(data).autoOrient().toBuffer({ resolveWithObject: true })
      const expected = await middleOf({ bytes: upright.data }, red)
      const view = await openView(data, { maxEdge: 300 })
      expect([view.width, view.height]).toEqual([upright.info.width, upright.info.height])
      const part = await view.zoom({
        x: expected.x - 45,
        y: expected.y - 45,
        width: 200,
        height: 150,
      })
      for (const picture of [view.overview, part]) {
        const pixel = await middleOf(picture, red)
        const found = picture.toFile(pixel.x, pixel.y)
        near(found, expected, 2)
        near(found.stored, dot, 2)
        expect(picture.shows).toContain(`as its EXIF orientation ${orientation} says`)
      }
      await view.close()
    }
  })

  it('keeps the range of the overview in every part, with its unit', async () => {
    // A slope from 1,000 to 2,598 with one hot corner, in a type that goes to 65,535.
    const size = { width: 800, height: 150, channels: 1 }
    const sample = (x: number, y: number) => (x < 5 && y < 5 ? 60_000 : 1000 + 2 * x)
    const view = await openView(tiff({ ...size, type: 'uint16', sample }))
    const { range } = view.overview
    expect(range?.[0]).toBeCloseTo(1015, -1)
    expect(range?.[1]).toBeCloseTo(2583, -1)
    const part = await view.zoom({ x: 400, y: 50, width: 100, height: 50 })
    expect(part.range).toEqual(range)
    const { data } = await sharp(part.bytes).raw().toBuffer({ resolveWithObject: true })
    expect(Math.abs((data[0] ?? 0) - (255 * (1800 - 1015)) / (2583 - 1015))).toBeLessThan(3)
    expect(part.hidden).toMatch(/^Nothing in this part.* All values up to 1,?01\d are black/u)
    await view.close()

    const fixed = await openView(tiff({ ...size, type: 'uint16', sample }), { range: [2000, 1000] })
    expect(fixed.overview.range).toEqual([2000, 1000])
    expect(fixed.hidden).toContain('All values up to 1000 are white, and all from 2000 are black.')
    expect(fixed.overview).not.toHaveProperty('unit')
    await fixed.close()

    const values = Float32Array.from({ length: 64 }, (_, i) => i)
    const heights = await openView(encodeGsf({ width: 8, height: 8, values, valueUnit: 'nm' }))
    expect(heights.overview).toMatchObject({ range: [1, 62], unit: 'nm' })
    expect(heights.hidden).toContain('all from 62 nm are white')
    await heights.close()
  })

  it('says what else the file holds, and that missing samples look black', async () => {
    const values = tiff({
      width: 350,
      height: 250,
      channels: 5,
      type: 'float32',
      sample: (x, y, channel) => (channel ? 1000 + y : x < 50 && y < 50 ? Number.NaN : x),
    })
    const view = await openView(values)
    expect(view.overview.range?.[1]).toBeCloseTo(346, -1)
    expect(view.hidden).toMatch(
      /Samples that are missing in the file are black too. Each pixel has 5 values.*This is number 0/u,
    )
    const whole = await view.zoom({ x: 50, y: 50, width: 150, height: 150 })
    expect(whole.hidden).not.toContain('missing')
    await view.close()
    const second = await openView(values, { component: 1 })
    expect(second.overview.range?.[0]).toBeCloseTo(1002, -1)
    expect(second.hidden).not.toMatch(/missing|none was chosen/u)
    await second.close()

    // Two pages of the same size. The first one is shown, as for positions along time.
    const page = (background: string) =>
      sharp({ create: { width: 40, height: 30, channels: 3, background } })
        .png()
        .toBuffer()
    const both = await Promise.all([page('#282828'), page('#a0a0a0')])
    const pages = await sharp(both, { join: { animated: true } })
      .extractChannel(0)
      .toColourspace('grey16')
      .tiff()
      .toBuffer()
    const first = await openView(pages)
    expect(first.hidden).toContain('The file has 2 positions along frame, and none was chosen.')
    await first.close()
    const chosen = await openView(pages, { at: { frame: 1 } })
    expect(chosen.overview.range?.[0]).toBe(4 * Number(first.overview.range?.[0]))
    expect(chosen.hidden).not.toContain('none was chosen')
    await chosen.close()
  })

  it('shows small numbers in bytes that would all look black', async () => {
    const classes = tiff({
      width: 450,
      height: 350,
      channels: 1,
      type: 'uint8',
      sample: (x, y) => (x < 150 ? 0 : y < 175 ? 3 : 7),
    })
    const view = await openView(classes)
    expect(view.overview.range).toEqual([0, 7])
    const part = await view.zoom({ x: 0, y: 0, width: 150, height: 150 })
    expect(part.range).toEqual([0, 7])
    expect(part.hidden).toContain('This picture has one color.')
    await view.close()

    // Few lines on noisy paper must not become a picture of the noise.
    const scan = tiff({
      width: 900,
      height: 700,
      channels: 1,
      type: 'uint8',
      sample: (x, y) => (y === 300 ? 0 : 250 + ((x * y) % 6)),
    })
    const plan = await openView(scan)
    expect(plan.overview.range).toBeUndefined()
    expect(plan.hidden).toBe('Nothing. Every pixel of the file is shown.')
    await plan.close()

    const dim = Buffer.from(Uint8Array.from({ length: 3 * 640 * 480 }, (_, i) => i % 10))
    const dark = await sharp(dim, { raw: { width: 640, height: 480, channels: 3 } })
      .png()
      .toBuffer()
    const night = await openView(dark)
    expect(night.hidden).toContain(
      'It is dark: 99% of the values are at most 9 of 255. Set "range" to [0, 9] to see more',
    )
    await night.close()
  })

  it('says that a picture has one color only when every pixel shown is the same', async () => {
    const message = 'has one color'
    const hiddenOf = async (
      width: number,
      height: number,
      mark?: { readonly size: number; readonly color: Rgb },
    ) => {
      const data = Buffer.alloc(3 * width * height, 255)
      if (mark)
        for (let y = 0; y < mark.size; y++)
          for (let x = 0; x < mark.size; x++)
            data.set(mark.color, 3 * ((height / 2 + y) * width + width / 2 + x))
      const file = await sharp(data, { raw: { width, height, channels: 3 } })
        .png()
        .toBuffer()
      const view = await openView(file)
      await view.close()
      return view.hidden
    }
    expect(await hiddenOf(600, 400)).toContain(message)
    // One pixel, and a mark that a smaller overview still shows.
    expect(await hiddenOf(600, 400, { size: 1, color: [0, 0, 0] })).not.toContain(message)
    expect(await hiddenOf(3000, 2000, { size: 12, color: [0, 0, 0] })).not.toContain(message)
    // The brightest channel of this red is as bright as white.
    expect(await hiddenOf(600, 400, { size: 200, color: [255, 0, 0] })).not.toContain(message)
  })

  it('draws a map with north at the top and still gives rows of the file', async () => {
    const lat = Array.from({ length: 60 }, (_, i) => 40 + i / 10)
    const lon = Array.from({ length: 80 }, (_, i) => 5 + i / 10)
    const axis = (name: string, units: string, values: readonly number[]) => ({
      name,
      dimensions: [name],
      type: 'float' as const,
      attributes: [{ name: 'units', type: 'char' as const, values: units }],
      values,
    })
    const { bytes = new Uint8Array() } = createNetCdfClassicFixture({
      version: 1,
      dimensions: [
        { name: 'lat', length: 60 },
        { name: 'lon', length: 80 },
      ],
      variables: [
        axis('lat', 'degrees_north', lat),
        axis('lon', 'degrees_east', lon),
        {
          name: 'height',
          dimensions: ['lat', 'lon'],
          type: 'short',
          // The highest value lies in row 6 of the file, which is near the southern edge.
          values: lat.flatMap((_, y) => lon.map((_, x) => (x === 70 && y === 6 ? 900 : x))),
        },
      ],
    })
    const view = await openView(bytes, { range: [0, 900] })
    expect(view.overview).toMatchObject({ width: 800, height: 600, scale: 0.1 })
    expect(view.overview.shows).toContain('North is at the top')
    const part = await view.zoom({ x: 60, y: 0, width: 20, height: 20 })
    for (const picture of [view.overview, part]) {
      const pixel = await middleOf(picture, [255, 255, 255])
      expect(picture.toFile(pixel.x, pixel.y)).toMatchObject({ x: 70, y: 6 })
      const { x, y } = place(picture.position, pixel)
      near({ x, y }, { x: 70, y: 6 }, 1)
      expect(picture.fromFile(70, 6)?.y).toBeGreaterThan(picture.height / 2)
    }
    await view.close()
  })

  it('cuts a long picture into strips', async () => {
    const dots = [
      { x: 60, y: 3700, color: red },
      { x: 330, y: 1700, color: blue },
    ]
    for (const turned of [false, true]) {
      const [width, height] = turned ? [5400, 400] : [400, 5400]
      const placed = dots.map(({ x, y, color }) =>
        turned ? { x: y, y: x, color } : { x, y, color },
      )
      const view = await openView(await paper(width, height, placed).png().toBuffer(), {
        maxEdge: 900,
        maxTokens: 600,
      })
      const { overview } = view
      expect(overview.position).toHaveLength(3)
      expect(overview.scale).toBeLessThan(3)
      expect(overview.shows).toContain(
        turned ? 'Read them from top to bottom.' : 'Read them from left to right.',
      )
      for (const dot of placed) {
        const pixel = await middleOf(overview, dot.color)
        near(overview.toFile(pixel.x, pixel.y), dot, 3)
        near(place(overview.position, pixel), dot, 3)
      }
      await view.close()
    }
    // A panorama stays whole for longer than a page.
    for (const [width, height, strips] of [
      [400, 2000, 2],
      [2000, 400, 1],
    ] as const) {
      const view = await openView(await paper(width, height).png().toBuffer(), {
        maxEdge: 700,
        maxTokens: 400,
      })
      expect(view.overview.position).toHaveLength(strips)
      await view.close()
    }
  })

  it('enlarges a tiny picture by a whole number, so that its pixels can be counted', async () => {
    const data = Buffer.alloc(3 * 16 * 16, 255)
    data.set(red, 3 * (16 * 11 + 4))
    const view = await openView(
      await sharp(data, { raw: { width: 16, height: 16, channels: 3 } })
        .png()
        .toBuffer(),
    )
    expect(view.overview).toMatchObject({ width: 800, height: 800, scale: 1 / 50 })
    const { x, y, count } = await middleOf(view.overview, red)
    expect({ x, y, count }).toEqual({ x: 224.5, y: 574.5, count: 2500 })
    expect(view.toFile(249, 550)).toEqual({ x: 4, y: 11, stored: { x: 4, y: 11 } })
    expect(view.hidden).toBe('Nothing. Every pixel of the file is shown.')
    await view.close()
  })

  it('puts white letters without a background on black, and says so', async () => {
    const data = Buffer.alloc(4 * 600 * 200)
    for (let i = 0; i < 600 * 200; i++) if (i % 600 < 90) data.fill(255, 4 * i, 4 * i + 4)
    const letters = await sharp(data, { raw: { width: 600, height: 200, channels: 4 } })
      .png()
      .toBuffer()
    const view = await openView(letters)
    expect(view.overview.background).toBe('#000000')
    expect(view.overview.shows).toContain('Transparent parts are #000000 here.')
    // Every part has the same background.
    const part = await view.zoom({ x: 50, y: 0, width: 200, height: 200 })
    expect(part.background).toBe('#000000')
    await view.close()
    const chosen = await openView(letters, { background: '#00ff00' })
    expect((await middleOf(chosen.overview, [0, 255, 0])).count).toBe(510 * 200)
    await chosen.close()
  })

  it('reads the file once, and only the tiles under a part of a tiled file', async () => {
    const noise = Buffer.from(
      Uint8Array.from({ length: 1200 * 1200 }, (_, i) => Math.imul(i, 2654435761) >>> 24),
    )
    const photo = counted(
      await sharp(noise, { raw: { width: 1200, height: 1200, channels: 1 } })
        .jpeg()
        .toBuffer(),
    )
    const once = await openView(photo)
    const { bytes } = photo
    for (const x of [0, 400, 700]) await once.zoom({ x, y: x, width: 500, height: 500 })
    expect(photo.bytes).toBe(bytes)
    await once.close()

    const sample = (x: number, y: number) => (x + y) & 255
    const size = { width: 2048, height: 1024, channels: 1 }
    const cog = tiff({ ...size, type: 'uint8', sample }, { tile: 256, half: true })
    const file = counted(cog)
    const view = await openView(file, { maxEdge: 900 })
    // The stored level has a quarter of the pixels, and the larger one is not touched.
    expect(file.bytes).toBeLessThan(1024 * 512 * 1.1)
    const before = file.bytes
    await view.zoom({ x: 100, y: 120, width: 300, height: 300 })
    expect(file.bytes - before).toBeLessThan(4 * 256 * 256 * 1.1)
    await view.close()
  })

  it('gives all parts at full size, and says first what they cost', async () => {
    const view = await openView(await paper(2500, 1300).png().toBuffer())
    const tiles = view.tiles()
    expect(tiles.count).toBe(3)
    const covered = new Uint8Array(50 * 26)
    let tokens = 0
    for await (const part of tiles) {
      expect(part.scale).toBe(1)
      tokens += part.tokens
      const { x, y, width, height } = part.region
      // Every square of 50 pixels is whole in one part.
      for (let row = Math.ceil(y / 50); 50 * (row + 1) <= y + height; row++)
        for (let column = Math.ceil(x / 50); 50 * (column + 1) <= x + width; column++)
          covered[row * 50 + column] = 1
    }
    expect(tokens).toBe(tiles.tokens)
    expect(covered.every(Boolean)).toBe(true)
    expect(() => view.tiles({ maxTiles: 2 })).toThrow(
      /is 3 parts, about [\d,]+ tokens. The limit is 2. Use "zoom"/u,
    )
    await view.close()
  })

  it('takes the same limits as the PDF page that it shows', async () => {
    const limits = { maxPageSteps: 2_000_000_000, maxWorkingBytes: 512 * 2 ** 20 }
    const paper = await openPdfPages(pageFile('10 10 80 80 re f'), { limits })
    const view = await openView(await paper.draw(1), { limits })
    expect([view.width, view.height]).toEqual([100, 100])
    await view.close()
    paper.close()
  })

  it('says what to do with an unknown model and with wrong options', async () => {
    const data = await paper(100, 80).png().toBuffer()
    for (const [options, message] of [
      [{ for: 'gemini-3-pro' }, /leave out "for" and set "maxEdge" and "maxTokens"/u],
      [{ for: 'gpt-4o' }, /size limits of "gpt-4o" are not known/u],
      [{ maxEdge: 10 }, /"maxEdge" to a whole number from 64/u],
      [{ background: 'white' }, /a color such as "#ffffff"/u],
      [{ range: [4, 4] as const }, /two different numbers/u],
    ] as const)
      await expect(openView(data, options)).rejects.toThrow(message)
    // @ts-expect-error This is a method and no option.
    await expect(openView(data, { zoom: 3 })).rejects.toThrow(/zoom/u)
    const view = await openView(data)
    await expect(Reflect.apply(view.zoom, view, [null])).rejects.toThrow(/Zoom needs/u)
    // @ts-expect-error A part is needed.
    await expect(view.zoom()).rejects.toThrow(/Zoom needs \{ x, y, width, height \}/u)
    await view.close()
  })
})

const point = ({ x, y }: Dot) => ({ x, y })

describe('purejsimage view', () => {
  const { signal } = new AbortController()
  let folder = ''
  const at = (name: string) => join(folder, name)
  const view = async (...args: string[]) => {
    const result = await viewCommand(args, signal)
    if (!('picture' in result)) throw Error('There is no picture')
    return { ...result, bytes: await readFile(result.picture) }
  }
  beforeAll(async () => {
    folder = await mkdtemp(join(tmpdir(), 'purejsimage-view-'))
    const dots = [{ x: 2100, y: 300, color: red }]
    const plane = (z: number) => ({
      width: 60,
      height: 40,
      channels: 1,
      type: 'uint16' as const,
      sample: (x: number) => 100 * z + x,
    })
    await Promise.all([
      paper(2400, 1600, dots).jpeg().toFile(at('site plan.jpg')),
      writeFile(at('stack.npy'), npy(plane(0), [plane(0), plane(1), plane(2)])),
    ])
  })
  afterAll(() => rm(folder, { recursive: true, force: true }))

  it('prints all that is needed to find a pixel of the file', async () => {
    const output = at('overview.png')
    const { bytes, ...first } = await view(at('site plan.jpg'), '--output', output)
    expect(first).toMatchObject({
      schemaVersion: 1,
      picture: output,
      pictureSize: { width: 1344, height: 896 },
      shows: 'All of site plan.jpg, 2,400 x 1,600 pixels, made 1.79 times smaller.',
      fileSize: { width: 2400, height: 1600 },
      region: { x: 0, y: 0, width: 2400, height: 1600 },
      zoom: `npx purejsimage view '${at('site plan.jpg')}' --zoom X,Y,WIDTH,HEIGHT`,
      tokens: 1536,
    })
    const pixel = await middleOf({ bytes }, red)
    near(place(listOf(first.position), pixel), { x: 2100, y: 300 }, 2)

    // The part has a name of its own, and the numbers in it are those of the file.
    const zoomed = await view(
      at('site plan.jpg'),
      '--zoom',
      '1900,200,600,300',
      '--output',
      at('part.jpg'),
    )
    expect(zoomed.region).toEqual({ x: 1900, y: 200, width: 500, height: 300 })
    expect(zoomed.position).toEqual({ x: '1900 + px', y: '200 + py' })
    expect(zoomed.hidden).toBe('Nothing in this part. Every pixel of it is shown.')
    const inside = await middleOf(zoomed, red)
    near(place(listOf(zoomed.position), inside), { x: 2100, y: 300 }, 0.1)
  })

  it('replaces another picture only when told', async () => {
    const output = at('kept.jpg')
    const file = at('site plan.jpg')
    const first = [file, '--zoom', '0,0,300,300', '--output', output]
    await view(...first)
    // The same picture again is no problem.
    await view(...first)
    const other = [file, '--zoom', '0,0,200,200', '--output', output]
    await expect(view(...other)).rejects.toThrow(
      /exists already and holds something else.*--overwrite/u,
    )
    const { bytes } = await view(...other, '--overwrite')
    expect((await sharp(bytes).metadata()).width).toBe(800)
    await expect(view(file, '--output', at('a.webp'))).rejects.toThrow(
      /End the name.*\.png or \.jpg/u,
    )
    expect((await readdir(folder)).filter((name) => name.startsWith('kept'))).toEqual(['kept.jpg'])
  })

  it('rejects missing coordinates in a zoom', async () => {
    await expect(
      view(at('site plan.jpg'), '--zoom', ',,4,3', '--output', at('missing.png')),
    ).rejects.toThrow(/--zoom/u)
  })

  it('keeps close range endpoints distinct in the next zoom command', async () => {
    const input = 'tests/fixtures/dng/sensor.dng'
    const first = await view(
      input,
      '--dataset',
      '0',
      '--range',
      '10000001,10000002',
      '--output',
      at('close.png'),
    )
    expect(first.range).toMatchObject([10000001, 10000002])
    expect(first.zoom).toContain('--range 10000001,10000002')
  })

  it('keeps the plane and the range in the next command', async () => {
    const stack = at('stack.npy')
    const planes = ['--axes', 'axis2,axis1']
    const first = await view(stack, ...planes, '--at', 'axis0=1', '--output', at('z1.png'))
    expect(first.range).toEqual([100, 159])
    expect(first.zoom).toBe(
      `npx purejsimage view ${stack} --axes axis2,axis1 --at axis0=1 --range 100,159 --zoom X,Y,WIDTH,HEIGHT`,
    )
    const next = first.zoom.replace('X,Y,WIDTH,HEIGHT', '30,10,20,20').split(' ').slice(3)
    const part = await view(...next, '--output', at('z1-part.png'))
    expect(part.range).toEqual(first.range)
    expect(part.region).toEqual({ x: 30, y: 10, width: 20, height: 20 })
  })

  it('offers a command that works when the file holds several planes', async () => {
    const { bytes = new Uint8Array() } = createNetCdfClassicFixture({
      version: 1,
      dimensions: [
        { name: 'sample', length: 3 },
        { name: 'y', length: 30 },
        { name: 'x', length: 40 },
      ],
      variables: [
        {
          name: 'height',
          dimensions: ['sample', 'y', 'x'],
          type: 'short',
          values: Array.from({ length: 3600 }, (_, i) => i),
        },
      ],
    })
    const file = at('samples.nc')
    await writeFile(file, bytes)
    const answer = await viewCommand([file], signal)
    expect(answer).toMatchObject({ status: 'choice-needed', code: 'CHOOSE_PLANE' })
    if (!('suggested' in answer)) throw Error('No command was suggested')
    expect(answer.message).toMatch(/Set --at [\w-]+=INDEX to 0, 1 or 2/u)
    const next = answer.suggested.split(' ').slice(3)
    const chosen = await view(...next, '--output', at('sample.png'))
    expect(chosen.fileSize).toEqual({ width: 40, height: 30 })
  })

  it('opens a page of a scan and a channel by its name', async () => {
    const scan = at('scan.pdf')
    await writeFile(scan, twoPages())
    const page = await view(scan, '--page', '2', '--output', at('page.png'))
    expect(page).toMatchObject({ fileSize: { width: 2, height: 1 } })
    expect(page.shows).toMatch(/^All of scan\.pdf, page 2, 2 x 1 pixels/u)
    expect(page.zoom).toBe(`npx purejsimage view ${scan} --page 2 --zoom X,Y,WIDTH,HEIGHT`)
    const choice = await viewCommand([scan, '--output', at('none.png')], signal)
    expect(choice).toMatchObject({
      status: 'choice-needed',
      code: 'CHOOSE_DATASET',
      message: expect.stringMatching(
        /Choose any page with --page starting at 1 or a figure with --dataset starting at 0\.$/u,
      ),
      suggested: `npx purejsimage inspect ${scan}`,
    })
    const file = new URL('fixtures/exr/rgb.exr', import.meta.url).pathname
    const red = await view(file, '--channel', 'R', '--output', at('red.png'))
    expect(red.zoom).toContain(' --channel R ')
    expect(red.range).toBeDefined()
    const color = await view(file, '--output', at('color.png'))
    expect(color.range).toBeUndefined()
  })

  it('names the flags in its messages', async () => {
    const file = at('site plan.jpg')
    await expect(view()).rejects.toThrow(/Use purejsimage view FILE/u)
    await expect(view(file, '--zoom', '1,2,3')).rejects.toThrow(/Use --zoom X,Y,WIDTH,HEIGHT/u)
    await expect(view(file, '--for', 'llama-9')).rejects.toThrow(
      /leave out --for and set --max-edge and --max-tokens/u,
    )
    await expect(view(file, '--zoom', '9000,0,10,10')).rejects.toThrow(/lies outside the image/u)
  })
})

it.each(['AbortController', 'AbortSignal', 'TextDecoder'])(
  'names a missing %s when opening a browser view',
  async (missing) => {
    const file = await paper(8, 6).png().toBuffer()
    vi.stubGlobal(missing, undefined)
    try {
      await expect(browserView(file)).rejects.toMatchObject({
        name: 'ImageError',
        code: 'UNSUPPORTED_OPERATION',
        details: { missing },
      })
    } finally {
      vi.unstubAllGlobals()
    }
  },
)
