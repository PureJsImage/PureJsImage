import { expect, test } from '@playwright/test'
import { build } from 'esbuild'
import sharp from 'sharp'

declare const library: typeof import('../src/browser.ts')

test.beforeEach(async ({ page }) => {
  const { outputFiles } = await build({
    entryPoints: ['src/browser.ts'],
    format: 'iife',
    globalName: 'library',
    bundle: true,
    write: false,
    platform: 'browser',
  })
  await page.addScriptTag({ content: outputFiles[0]?.text ?? '' })
})

test('marks a local edit in a JPEG with noise in the browser', async ({ page }) => {
  const width = 144,
    height = 112
  const raw = { width, height, channels: 3 as const }
  const data = Uint8Array.from(
    { length: width * height * 3 },
    (_, i) => 40 + (Math.floor(i / 3) % 121),
  )
  const before = await sharp(data, { raw }).png().toBuffer()
  for (let y = 32; y < 48; y++) data.fill(255, 3 * (width * y + 64), 3 * (width * y + 80))
  const after = await sharp(data, { raw }).jpeg({ quality: 70 }).toBuffer()
  const result = await page.evaluate(
    async ({ a, b }) => {
      const table = await library
        .openImage(Uint8Array.from(a))
        .compare({ with: library.openImage(Uint8Array.from(b)) })
        .table()
      const filtered = await library
        .openImage(Uint8Array.from(a))
        .compare({ with: library.openImage(Uint8Array.from(b)), tolerance: 255 })
        .table()
      if (filtered.row(0).similarity !== table.row(0).similarity)
        throw Error('Tolerance changed similarity')
      return { rows: table.rowCount, box: table.row(1), report: table.report }
    },
    { a: Array.from(before), b: Array.from(after) },
  )
  expect(result.rows).toBe(2)
  expect(result.box).toMatchObject({ x: 64, y: 32, width: 16, height: 16 })
  expect(result.report).toContain('noise level')
})

test('leaves out changes in color and lighting across the whole picture', async ({ page }) => {
  const check = async (before: Uint8Array, after: Uint8Array) => {
    const result = await page.evaluate(
      async ({ a, b }) => {
        const table = await library
          .openImage(Uint8Array.from(b))
          .compare({ with: library.openImage(Uint8Array.from(a)) })
          .table()
        return { rows: table.rowCount, different: table.row(0).different }
      },
      { a: Array.from(before), b: Array.from(after) },
    )
    expect(result.rows).toBe(1)
    expect(result.different).toBeGreaterThan(0.9)
  }
  await test.step('a color cast across a gradient saved as JPEG', async () => {
    const base = [39, 42, 48],
      gains = [234, 243, 218]
    const data = Uint8Array.from({ length: 256 * 192 * 3 }, (_, i) => {
      const x = Math.floor(i / 3) % 256
      const y = Math.floor(i / 768)
      return Math.round(100 + 70 * Math.sin(x * 0.03) * Math.cos(y * 0.04)) + Number(base[i % 3])
    })
    const copy = data.map((value, i) =>
      Math.round(10 + Number(gains[i % 3]) * (value / 255) ** 1.01),
    )
    const raw = { width: 256, height: 192, channels: 3 as const }
    const before = await sharp(data, { raw }).png().toBuffer()
    const after = await sharp(copy, { raw }).jpeg({ quality: 82 }).toBuffer()
    await check(before, after)
  })
  await test.step('shadows and highlights on a screenshot', async () => {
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
    await check(before, after)
  })
})
