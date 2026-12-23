import { expect, test } from '@playwright/test'
import { build } from 'esbuild'
import sharp from 'sharp'

declare const library: typeof import('../src/browser.ts')

test('marks a local edit in a JPEG with noise in the browser', async ({ page }) => {
  const { outputFiles } = await build({
    entryPoints: ['src/browser.ts'],
    format: 'iife',
    globalName: 'library',
    bundle: true,
    write: false,
    platform: 'browser',
  })
  await page.addScriptTag({ content: outputFiles[0]?.text ?? '' })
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
