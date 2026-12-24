import sharp, { type Sharp } from 'sharp'
import { describe, expect, it } from 'vitest'
import { findCopies as browserCopies, locate as browserLocate } from '../src/browser.ts'
import { findCopies, locate, openImage } from '../src/index.ts'
import type { SheetPicture } from '../src/sheet/pairs.ts'
import type { Area } from '../src/sheet/types.ts'
import { modelSize } from '../src/view/model-sizes.ts'

const width = 240
const height = 180
const raw = { width, height, channels: 3 as const }

/** Blocks of many sizes and colors, so that every place looks different. */
function drawn(seed: number) {
  const data = new Uint8Array(3 * width * height).fill(120)
  const next = (to: number) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return Math.floor((seed / 2 ** 32) * to)
  }
  for (let i = 0; i < 170; i++) {
    const [x, y, w, h] = [next(width), next(height), 6 + next(34), 6 + next(26)]
    const color = [30 + next(190), 30 + next(190), 30 + next(190)]
    for (let v = y; v < Math.min(height, y + h); v++)
      for (let u = x; u < Math.min(width, x + w); u++) data.set(color, 3 * (v * width + u))
  }
  return data
}
const scene = drawn(11)

/** The scene with solid squares on it. */
function marked(marks: readonly { x: number; y: number }[], side = 12, value = 255) {
  const data = scene.slice()
  for (const { x, y } of marks)
    for (let v = y; v < y + side; v++)
      data.fill(value, 3 * (v * width + x), 3 * (v * width + x + side))
  return sharp(data, { raw })
}
const before = await marked([]).png().toBuffer()
const jpeg = (image: Sharp) => image.jpeg({ quality: 70 }).toBuffer()

/** The pixels of a sheet, after a check that a model gets it without shrinking. */
async function pixelsOf({ bytes, ...size }: Pick<SheetPicture, 'bytes' | 'width' | 'height'>) {
  const { data, info } = await sharp(bytes)
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true })
  expect(info).toMatchObject({ width: size.width, height: size.height })
  const { maxEdge, maxTokens } = modelSize({})
  expect(Math.max(info.width, info.height)).toBeLessThanOrEqual(maxEdge)
  expect(Math.ceil(info.width / 28) * Math.ceil(info.height / 28)).toBeLessThanOrEqual(maxTokens)
  return (x: number, y: number) => [...data.subarray(3 * (y * info.width + x)).subarray(0, 3)]
}
/** The first picture, the second one and the difference, next to or below each other. */
function threeOf({ x, y, width: wide, height: tall }: Area) {
  const stacked = tall > wide
  const w = stacked ? wide : (wide - 8) / 3
  const h = stacked ? (tall - 26) / 3 : tall - 18
  return [0, 1, 2].map((i) => ({
    x: Math.round(x + (stacked ? 0 : i * (w + 4))),
    y: Math.round(y + 18 + (stacked ? i * (h + 4) : 0)),
    width: Math.floor(w),
    height: Math.floor(h),
  })) as [Area, Area, Area]
}
const [red, blue] = [
  ([r = 0, , b = 0]: number[]) => r - b > 80,
  ([r = 0, , b = 0]: number[]) => b - r > 80,
]

describe('sheet of a comparison', () => {
  it('shows each place before and after, with the difference', async () => {
    const after = await jpeg(marked([{ x: 64, y: 48 }]))
    const sheet = await openImage(after).compare({ with: before }).look({ sheet: true })
    expect(sheet.panels).toHaveLength(1)
    const [panel] = sheet.panels
    if (!panel) throw new Error('Expected a row')
    expect(panel.caption).toMatch(/^1 {2}64,48 {2}64,48 {2}/u)
    const at = await pixelsOf(sheet)
    const [old, now, apart] = threeOf(panel.area).map((part) =>
      at(part.x + (part.width >> 1), part.y + (part.height >> 1)),
    )
    expect(Math.max(...(old ?? []))).toBeLessThan(235)
    expect(Math.min(...(now ?? []))).toBeGreaterThan(235)
    expect(red(apart ?? [])).toBe(true)
    expect(sheet.report).not.toContain('sheet')
  })

  it('finds the same place in a turned and smaller copy', async () => {
    const after = await marked([{ x: 120, y: 80 }], 20, 0)
      .resize({ width: 180 })
      .toBuffer()
      .then((data) =>
        sharp(data, { raw: { width: 180, height: 135, channels: 3 } })
          .rotate(90)
          .jpeg({ quality: 85 })
          .toBuffer(),
      )
    const sheet = await openImage(after)
      .compare({ with: before, align: 'auto' })
      .look({ sheet: true })
    const [panel] = sheet.panels
    if (!panel) throw new Error('Expected a row')
    // The first picture sets the direction, so the row is not turned.
    const [, x = 0, y = 0] = (/^1 {2}(\d+),(\d+)/u.exec(panel.caption) ?? []).map(Number)
    expect(Math.abs(x - 120)).toBeLessThan(12)
    expect(Math.abs(y - 80)).toBeLessThan(12)
    const at = await pixelsOf(sheet)
    const [, , difference] = threeOf(panel.area)
    const { width: wide, height: tall } = difference
    expect(blue(at(difference.x + (wide >> 1), difference.y + (tall >> 1)))).toBe(true)
    // Around the mark both pictures are the same.
    let wrong = 0
    for (let v = 0; v < tall; v++)
      for (let u = 0; u < wide; u++) {
        if (Math.abs(u - wide / 2) < 0.3 * wide && Math.abs(v - tall / 2) < 0.3 * tall) continue
        const color = at(difference.x + u, difference.y + v)
        if (blue(color) || red(color)) wrong++
      }
    expect(wrong / wide / tall).toBeLessThan(0.02)
  })

  it('shows what was taken for noise when no change is listed', async () => {
    const compared = openImage(await jpeg(marked([]))).compare({ with: before })
    const sheet = await compared.look({ sheet: true })
    await pixelsOf(sheet)
    const [whole, ...near] = sheet.panels.map(({ caption }) => caption)
    expect(whole).toMatch(/^ALL {2}0,0 /u)
    expect(near.map((caption) => caption[0])).toEqual(['A', 'B', 'C', 'D', 'E'])
    const small = await sharp(before).resize({ width: 60 }).png().toBuffer()
    const same = openImage(small).compare({ with: small })
    expect((await same.look({ sheet: true })).panels).toHaveLength(1)
    // It says how to see this when nobody asked.
    expect((await same.table()).report).toContain('look({ sheet: true })')
  })

  it('keeps 20 rows readable, and says that there are more', async () => {
    const marks = Array.from({ length: 24 }, (_, i) => ({
      x: 8 + 38 * (i % 6),
      y: 8 + 42 * Math.floor(i / 6),
    }))
    const compared = openImage(await marked(marks).png().toBuffer()).compare({ with: before })
    const [sheet, table] = await Promise.all([compared.look({ sheet: true }), compared.table()])
    await pixelsOf(sheet)
    expect(sheet.panels).toHaveLength(20)
    expect(table.rowCount).toBe(21)
    expect(sheet.panels.every(({ area }) => area.width > 300)).toBe(true)
  })

  it('needs a comparison, and takes no other choice', async () => {
    await expect(openImage(before).look({ sheet: true })).rejects.toThrow('Add compare({ with })')
    const compared = openImage(before).compare({ with: before })
    await expect(compared.look({ sheet: true, step: 1 })).rejects.toThrow('sheet')
  })
})

describe('sheet of a match', () => {
  /** How far the first two pictures of the only row are apart, for each pixel and color. */
  async function apart(sheet: SheetPicture) {
    const at = await pixelsOf(sheet)
    // Three lines at the top and an edge of 10 pixels.
    const [first, second] = threeOf({
      ...{ x: 10, y: 64 },
      width: sheet.width - 20,
      height: sheet.height - 74,
    })
    let sum = 0
    let count = 0
    for (let y = 4; y < first.height - 4; y += 3)
      for (let x = 4; x < first.width - 4; x += 3) {
        const [p, q] = [at(first.x + x, first.y + y), at(second.x + x, second.y + y)]
        for (let c = 0; c < 3; c++, count++) sum += Math.abs(Number(p[c]) - Number(q[c]))
      }
    return sum / count
  }

  it('turns and mirrors the place in the whole back', async () => {
    const region = { left: 40, top: 30, width: 150, height: 120 }
    const part = await sharp(before).extract(region).png().toBuffer()
    const mirrored = await sharp(before).flop().png().toBuffer()
    const whole = await jpeg(sharp(mirrored).rotate(90).resize({ width: 225 }))
    const found = await locate(part, { in: whole, sheet: true })
    expect(found.answer).toBe('yes')
    if (!found.sheet) throw new Error('Expected a sheet')
    expect(await apart(found.sheet)).toBeLessThan(8)
    // The same file with its turn in EXIF.
    const exif = await sharp(before).rotate(90).withMetadata({ orientation: 8 }).jpeg().toBuffer()
    const upright = await locate(part, { in: exif, sheet: true })
    expect(upright).toMatchObject({ answer: 'yes', turn: 0 })
    if (!upright.sheet) throw new Error('Expected a sheet')
    expect(await apart(upright.sheet)).toBeLessThan(8)
  })

  it('shows both pictures when there is no match', async () => {
    const other = await sharp(drawn(5), { raw }).png().toBuffer()
    const found = await browserLocate(before, { in: other, sheet: true })
    expect(found.answer).not.toBe('yes')
    if (!found.sheet) throw new Error('Expected a sheet')
    await pixelsOf(found.sheet)
  })

  it('shows every place of a question about copies', async () => {
    const files = [
      { name: 'half.jpg', input: await jpeg(sharp(before).resize({ width: 150 })) },
      { name: 'turned.png', input: await sharp(before).rotate(90).png().toBuffer() },
    ]
    const { places, sheet } = await browserCopies(files, { of: before, sheet: true })
    expect(places).toHaveLength(2)
    if (!sheet) throw new Error('Expected a sheet')
    await pixelsOf(sheet)
    // Without a question the sheet shows the groups.
    const grouped = await findCopies(files, { sheet: true })
    expect(grouped.groups).toHaveLength(1)
    if (!grouped.sheet) throw new Error('Expected a sheet')
    await pixelsOf(grouped.sheet)
  })

  it('says when it leaves out places', async () => {
    const small = await sharp(before).resize({ width: 96 }).png().toBuffer()
    const files = Array.from({ length: 22 }, (_, i) => ({ name: `${i}.png`, input: small }))
    const { places, notes, sheet } = await findCopies(files, { of: small, sheet: true })
    expect(places).toHaveLength(22)
    expect(notes.at(-1)).toBe('The sheet shows the first 20 of 22 places.')
    if (!sheet) throw new Error('Expected a sheet')
    await pixelsOf(sheet)
  })
})
