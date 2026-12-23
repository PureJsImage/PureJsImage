import sharp from 'sharp'
import { describe, expect, it } from 'vitest'
import { openImage } from '../src/index.ts'

const width = 440
const height = 360
const raw = { width, height, channels: 3 as const }

/** The same numbers in each run. */
function numbers(seed: number) {
  let state = seed
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state / 2 ** 32
  }
}

interface Box {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}
type Page = Float64Array

function fill(page: Page, { x, y, width: w, height: h }: Box, color: readonly number[]) {
  for (let v = y; v < y + h; v++)
    for (let u = x; u < x + w; u++) page.set(color, 3 * (v * width + u))
}
const paper = [250, 250, 250] as const
const ink = [30, 30, 34] as const

/** One word of letters with 5 x 7 dots of 2 x 2 pixels. */
function word(page: Page, x: number, y: number, letters: number, next: () => number) {
  for (let letter = 0; letter < letters; letter++)
    for (let dot = 0; dot < 35; dot++)
      if (next() < 0.5 || dot % 5 === 0)
        fill(
          page,
          {
            x: x + 12 * letter + 2 * (dot % 5),
            y: y + 2 * Math.floor(dot / 5),
            width: 2,
            height: 2,
          },
          ink,
        )
}
/** Lines of text, a table and a red mark. */
function text(): Page {
  const page = new Float64Array(3 * width * height)
  fill(page, { x: 0, y: 0, width, height }, paper)
  const next = numbers(7)
  for (let y = 30; y < 230; y += 26)
    for (let x = 30; x < 350; x += 70 + 10 * Math.floor(3 * next())) word(page, x, y, 5, next)
  for (let y = 250; y <= 340; y += 30) fill(page, { x: 30, y, width: 370, height: 2 }, [90, 90, 90])
  fill(page, { x: 290, y: 260, width: 60, height: 14 }, [190, 60, 50])
  return page
}

const edits = {
  removed: { x: 24, y: 80, width: 72, height: 18 },
  added: { x: 120, y: 290, width: 58, height: 14 },
  mark: { x: 380, y: 150, width: 40, height: 40 },
} as const
function edited(page: Page): Page {
  const copy = page.slice()
  fill(copy, edits.removed, paper)
  word(copy, edits.added.x, edits.added.y, 5, numbers(3))
  const { x, y } = edits.mark
  for (let i = 0; i < 40; i++) fill(copy, { x: x + i, y: y + i, width: 3, height: 1 }, ink)
  for (let i = 0; i < 40; i++) fill(copy, { x: x + i, y: y + 39 - i, width: 3, height: 1 }, ink)
  return copy
}

/** Another paper, lamp and scanner: darker, yellow, softer, less contrast, noise and a small shift. */
function scanned(page: Page, gray = false): Page {
  const next = numbers(11)
  const copy = page.slice()
  for (let y = 0, i = 0; y < height - 1; y++)
    for (let x = 0; x < width; x++) {
      const light = 1 - (0.14 * x) / width
      const noise = 5 * (next() - 0.5)
      for (let c = 0; c < 3; c++, i++) {
        const mean = (at: number) =>
          gray
            ? (Number(page[at - c]) + Number(page[at - c + 1]) + Number(page[at - c + 2])) / 3
            : Number(page[at])
        const right = x + 1 < width ? i + 3 : i
        const left = x > 0 ? i - 3 : i
        const below = i + 3 * width
        const above = y > 0 ? i - 3 * width : i
        const near = 0.25 * mean(right) + 0.05 * mean(left) + 0.2 * mean(below) + 0.1 * mean(above)
        const soft = 0.4 * mean(i) + near
        const tint = gray ? 0.8 : Number([0.84, 0.8, 0.68][c])
        copy[i] = (40 + 0.8 * soft) * light * tint + noise
      }
    }
  return copy
}
const png = (page: Page) =>
  sharp(Uint8ClampedArray.from(page), { raw }).png({ compressionLevel: 1 }).toBuffer()

const touches = (a: Box, b: Box) =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height

describe('two scans of one page', () => {
  const page = text()

  it('lists the changes and leaves out paper, light and sharpness', async () => {
    const comparison = openImage(await png(scanned(edited(page)))).compare({
      with: await png(page),
    })
    const [table, picture] = await Promise.all([comparison.table(), comparison.pixels()])
    const [whole, ...places] = table.rows()
    expect(whole?.different).toBeGreaterThan(0.99)
    const boxes = places.map(({ x = 0, y = 0, width = 0, height = 0 }) => ({ x, y, width, height }))
    expect(boxes).toHaveLength(3)
    for (const edit of Object.values(edits)) {
      const found = boxes.filter((box) => touches(box, edit))
      expect(found).toHaveLength(1)
      expect(found[0]?.width).toBeLessThanOrEqual(edit.width + 24)
      expect(found[0]?.height).toBeLessThanOrEqual(edit.height + 24)
    }
    expect(table.report).toContain(
      'This picture is darker, warmer in color and less sharp than "with"',
    )
    expect(table.report).toContain('it has less contrast')
    expect(table.report).toContain('The light also differs from one part to another')
    expect(table.report).toContain('leaves this out')
    expect(table.report).toContain('Likely changes in 3 places')
    // The difference picture shows the same places without the darker paper.
    const apart = (x: number, y: number) => {
      const at = 3 * (y * picture.width + 2 * (width + 8) + x)
      return Math.abs(Number(picture.data[at]) - Number(picture.data[at + 2]))
    }
    const { x, y } = edits.mark
    expect(apart(x + 21, y + 20)).toBeGreaterThan(40)
    expect(apart(x + 20, y + 5)).toBeLessThan(25)
    expect(apart(200, 240)).toBe(0)
  })

  it('counts every difference in the first row and with a tolerance', async () => {
    const input = openImage(await png(scanned(edited(page))))
    const other = await png(page)
    const [table, exact] = await Promise.all([
      input.compare({ with: other }).table(),
      input.compare({ with: other, tolerance: 0 }).table(),
    ])
    expect(table.row(0)).toMatchObject(exact.row(0))
    expect(exact.row(1).width).toBe(width)
    expect(exact.report).not.toContain('This picture')
  })

  it('finds no change between two scans of the same page', async () => {
    const table = await openImage(await png(page))
      .compare({
        with: await sharp(await png(scanned(page)))
          .blur(0.9)
          .toBuffer(),
      })
      .table()
    expect(table.rowCount).toBe(1)
    expect(table.report).toContain(
      'This picture is brighter, cooler in color and sharper than "with"',
    )
    expect(table.report).toContain('it has more contrast')
    expect(table.report).toContain('No local change stands out')
  })

  it('says that a gray scan cannot show a change of color', async () => {
    const colored = page.slice()
    for (let i = 0; i < 6; i++)
      fill(colored, { x: 380, y: 40 + 40 * i, width: 40, height: 16 }, [240, 150, 140])
    const table = await openImage(await png(scanned(colored, true)))
      .compare({ with: await png(colored) })
      .table()
    expect(table.rowCount).toBe(1)
    expect(table.report).toContain(
      'This picture has no colors, so a change of color alone is not listed',
    )
  })

  it.each([
    { x: 392, y: 100, width: 34, height: 34, level: 30 },
    { x: 200, y: 104, width: 60, height: 50, level: 170 },
  ])('lists one new area of $level on a sharp page and nothing next to it', async (area) => {
    // Words everywhere leave little empty paper to learn from.
    const words = new Float64Array(3 * width * height).fill(246)
    const next = numbers(5)
    for (let y = 14; y < height - 20; y += 20)
      for (let x = 14; x < 380; x += 66) word(words, x, y, 5, next)
    const copy = words.slice()
    fill(copy, area, [area.level, area.level, area.level])
    const table = await openImage(await png(copy.map((value) => 14 + 0.7 * value)))
      .compare({ with: await png(words) })
      .table()
    expect(table.report).toContain('This picture is darker than "with", and it has less contrast')
    expect(table.rowCount).toBe(2)
    const box = table.row(1)
    expect(Math.abs(Number(box.x) - area.x)).toBeLessThanOrEqual(8)
    expect(Math.abs(Number(box.y) - area.y)).toBeLessThanOrEqual(8)
    expect(Math.abs(Number(box.width) - area.width)).toBeLessThanOrEqual(14)
    expect(Math.abs(Number(box.height) - area.height)).toBeLessThanOrEqual(14)
  })

  it('does not explain away two different pictures', async () => {
    const other = page.map((_, i) => Number(page[page.length - 1 - i]))
    const table = await openImage(await png(scanned(page)))
      .compare({ with: await png(other) })
      .table()
    expect(table.report).not.toContain('leaves this out')
    expect(table.row(1).width).toBeGreaterThan(width / 2)
  })
})

it('lists eight small changes of one clean page', async () => {
  const page = text()
  const copy = page.slice()
  for (let i = 0; i < 8; i++)
    fill(copy, { x: 40 + 40 * i, y: 40 + 20 * i, width: 6, height: 6 }, [200, 40, 40])
  const table = await openImage(await png(copy))
    .compare({ with: await png(page) })
    .table()
  expect(table.rowCount).toBe(9)
})

it('leaves out a color cast across a smooth gradient saved as JPEG', async () => {
  const data = Uint8Array.from({ length: 256 * 192 * 3 }, (_, i) => {
    const x = Math.floor(i / 3) % 256
    const y = Math.floor(i / 768)
    return (
      Math.round(100 + 70 * Math.sin(x * 0.03) * Math.cos(y * 0.04)) + Number([39, 42, 48][i % 3])
    )
  })
  const copy = data.map((value, i) =>
    Math.round(10 + Number([234, 243, 218][i % 3]) * (value / 255) ** 1.01),
  )
  const raw = { width: 256, height: 192, channels: 3 as const }
  const before = await sharp(data, { raw }).png().toBuffer()
  const after = await sharp(copy, { raw }).jpeg({ quality: 82 }).toBuffer()
  const table = await openImage(after).compare({ with: before }).table()
  expect(table.rowCount).toBe(1)
  expect(table.row(0).different).toBeGreaterThan(0.9)
})

it('checks shadows and highlights against the tone curve of the whole screenshot', async () => {
  const width = 448
  const height = 352
  const raw = { width, height, channels: 3 as const }
  const data = new Uint8Array(width * height * 3)
  for (let y = 0, i = 0; y < height; y++)
    for (let x = 0; x < width; x++, i += 3) {
      const dark = (x < 48 && y > 34) || (x > 168 && x < 216 && y > 100 && y < 144)
      const value = dark ? 28 : y < 50 ? 10 : x % 30 < 12 && y % 29 < 11 ? 97 : 130 + (x % 124)
      data.fill(value, i, i + 3)
    }
  const copy = data.map((value) => Math.round(19 + 185 * (value / 255) ** 1.65))
  const before = await sharp(data, { raw }).png().toBuffer()
  const after = await sharp(copy, { raw }).jpeg({ quality: 85 }).toBuffer()
  const table = await openImage(after).compare({ with: before }).table()
  expect(table.rowCount).toBe(1)
})

it.each(['ink', 'paper'])('finds a local change of %s color after a scan', async (kind) => {
  const raw = { width: 256, height: 192, channels: 3 as const }
  const data = new Uint8Array(raw.width * raw.height * 3)
  const copy = data.slice()
  const gains = [176, 169, 142]
  const red = [146, 15, 13]
  for (let y = 0, i = 0; y < raw.height; y++)
    for (let x = 0; x < raw.width; x++) {
      const ink = x % 9 < 3 && y % 22 < 12
      const edit = x >= 86 && x < 157 && y >= 66 && y < 80
      for (let c = 0; c < 3; c++, i++) {
        let value = ink ? 50 : 246
        data[i] = value
        if (edit && kind === 'ink' && ink) value = Number(red[c])
        if (edit && kind === 'paper' && c === 2) value -= 36
        copy[i] = Math.round(28 + Number(gains[c]) * (value / 255) ** 1.24)
      }
    }
  const before = await sharp(data, { raw }).png().toBuffer()
  const after = await sharp(copy, { raw }).jpeg({ quality: 82 }).toBuffer()
  const table = await openImage(before).compare({ with: after }).table()
  expect(table.rowCount).toBeGreaterThan(1)
  for (const { x, y, width, height } of table.rows().slice(1)) {
    expect(Number(x)).toBeGreaterThanOrEqual(80)
    expect(Number(y)).toBeGreaterThanOrEqual(64)
    expect(Number(x) + Number(width)).toBeLessThanOrEqual(160)
    expect(Number(y) + Number(height)).toBeLessThanOrEqual(88)
  }
})

it('keeps a colored mark on a page that lost other colors', async () => {
  const original = text()
  const copy = original.slice()
  for (let i = 0; i < 6; i++)
    fill(original, { x: 380, y: 40 + 40 * i, width: 40, height: 16 }, [240, 150, 140])
  const table = await openImage(await png(scanned(copy)))
    .compare({ with: await png(original) })
    .table()
  expect(table.report).not.toContain('has no colors')
  expect(table.rowCount).toBeGreaterThan(1)
})

it('finds a thin line through strokes after blur and compression', async () => {
  const width = 256
  const height = 192
  const raw = { width, height, channels: 3 as const }
  const data = new Uint8Array(width * height * 3)
  for (let y = 0, i = 0; y < height; y++)
    for (let x = 0; x < width; x++, i += 3)
      data.fill(x % 10 < 3 && y % 22 < 12 ? 30 : 240, i, i + 3)
  const before = await sharp(data, { raw }).png().toBuffer()
  data.fill(140, 3 * (69 * width + 84), 3 * (69 * width + 142))
  const after = await sharp(data, { raw })
    .blur(0.7)
    .linear(0.76, 15)
    .jpeg({ quality: 82 })
    .toBuffer()
  const table = await openImage(before).compare({ with: after }).table()
  expect(table.rowCount).toBe(2)
  expect(table.row(1)).toMatchObject({ x: 80, y: 64, width: 64, height: 8 })
})
