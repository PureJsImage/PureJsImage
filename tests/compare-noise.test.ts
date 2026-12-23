import sharp from 'sharp'
import { expect, it } from 'vitest'
import { openImage } from '../src/index.ts'

const width = 192,
  height = 144
const raw = { width, height, channels: 3 as const }
const original = Uint8Array.from({ length: width * height * 3 }, (_, i) => {
  const x = Math.floor(i / 3) % width,
    y = Math.floor(i / (3 * width))
  return (
    40 + ((17 * Math.floor(x / 9) + 59 * Math.floor(y / 11) + ((x * y) % 23) + (i % 3) * 17) % 160)
  )
})
const patch = (x: number, y: number, size: number, redOnly = false) => {
  const copy = original.slice()
  for (let j = y; j < y + size; j++)
    for (let i = x; i < x + size; i++) {
      const p = 3 * (j * width + i)
      if (redOnly) copy[p] = Number(copy[p]) + 20
      else copy.fill(255, p, p + 3)
    }
  return copy
}
const png = (data: Uint8Array) => sharp(data, { raw }).png().toBuffer()
const jpeg = (data: Uint8Array) => sharp(data, { raw }).jpeg({ quality: 60 }).toBuffer()

it('keeps the first row and filters the same cells in the report, table and picture', async () => {
  const input = openImage(await png(original))
  const other = await jpeg(patch(64, 48, 8))
  const comparison = input.compare({ with: other })
  const [table, picture, exact] = await Promise.all([
    comparison.table(),
    comparison.pixels(),
    input.compare({ with: other, tolerance: 0 }).table(),
  ])
  expect(table.row(0)).toMatchObject(exact.row(0))
  expect(table.row(0).different).toBeGreaterThan(0.9)
  expect(table.rowCount).toBe(2)
  expect(table.row(1)).toMatchObject({ x: 64, y: 48, width: 8, height: 8 })
  expect(exact.row(1).width).toBe(width)
  expect(exact.report).not.toContain('noise level')
  expect(table.report).toContain('1 place. Check 8 x 8 at (64, 48)')
  expect(table.report).toContain(`noise level ${table.row(0).noise} out of 255`)
  expect(table.report).toContain('tolerance to 0')
  const red = (x: number, y: number) => {
    const at = 3 * (y * picture.width + 2 * (width + 8) + x)
    return Number(picture.data[at]) - Number(picture.data[at + 1])
  }
  expect(red(67, 52)).toBeGreaterThan(0)
  expect(red(90, 52)).toBe(0)
  const ignored = await input
    .compare({ with: other, ignore: [{ x: 64, y: 48, width: 8, height: 8 }] })
    .table()
  expect(ignored.rowCount).toBe(1)
  expect(ignored.report).toContain('This estimate excludes ignored regions')
})

it('reports the small color shift after a JPEG save and skips compression alone', async () => {
  const input = openImage(await png(original))
  const control = await input.compare({ with: await jpeg(original), align: 'auto' }).table()
  expect(control.report).toContain('No local change')
  expect(control.rowCount).toBe(1)
  const change = await input
    .compare({ with: await jpeg(patch(64, 48, 16, true)), align: 'auto' })
    .table()
  expect(change.rowCount).toBe(2)
  expect(change.row(1)).toMatchObject({ x: 64, y: 48, withX: 64, withY: 48 })
})

it('finds the icon in a smaller WebP with a brightness shift', async () => {
  const other = await sharp(patch(80, 48, 16), { raw })
    .resize(width / 2)
    .linear(1, 5)
    .webp()
    .toBuffer()
  const table = await openImage(await png(original))
    .compare({ with: other, align: 'auto' })
    .table()
  expect(table.rowCount).toBe(2)
  expect(table.report).toContain('Sharp edges can look changed after resizing')
  expect(table.row(1)).toMatchObject({ x: 80, y: 48, withX: 40, withY: 24 })
})

it('keeps a one-unit change exact in a clean image', async () => {
  const copy = original.slice()
  copy[0] = Number(copy[0]) + 1
  const input = openImage(await png(original)),
    other = await png(copy)
  const exact = input.compare({ with: other, tolerance: 0 }),
    auto = input.compare({ with: other })
  const table = await auto.table()
  expect(table.rows()).toEqual((await exact.table()).rows())
  expect(table.row(1)).toMatchObject({ x: 0, y: 0, width: 1, height: 1 })
  const a = (await auto.pixels()).data,
    b = (await exact.pixels()).data
  expect(a.length).toBe(b.length)
  expect(a.every((value, i) => value === b[i])).toBe(true)
})

it('keeps a uniform difference exact without alignment', async () => {
  const before = new Uint8Array(original.length).fill(123)
  const input = openImage(await png(before))
  const other = await png(before.map((v) => v + 1))
  const table = await input.compare({ with: other }).table()
  expect(table.row(0)).not.toHaveProperty('noise')
  expect(table.row(1)).toMatchObject({ width, height, different: 1, largest: 1 })
})
