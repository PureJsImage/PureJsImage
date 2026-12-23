import { expect, test } from '@playwright/test'
import { readJpegXlFixture } from './jpegxl-fixtures.ts'

test('JPEG XL progressive previews, cache eviction and memory plans', async ({ page }) => {
  await page.goto('/codec-validation.html')
  for (const [file, check] of [
    ['linear-rgba16-small', 'verifyJpegXlAlphaCacheBudget'],
    ['linear-rgba16-small', 'verifyJpegXlSelectiveHdrAlpha'],
    ['sdr-rgba8-shift1', 'verifyJpegXlSdrAlphaMemoryPlan'],
    ['pq-rgb16', 'verifyJpegXlSelectiveHdr'],
    ['pq-rgba16-small', 'verifyJpegXlSelectiveHdrAlpha'],
  ] as const)
    await test.step(`${file} ${check}`, async () => {
      const input = await readJpegXlFixture(`practical-progressive/${file}.jxl`)
      const result = await page.evaluate(
        async ({ input, check }) => {
          const path = '/jpegxl-pipeline.js'
          const module: typeof import('./jpegxl-pipeline-harness.ts') = await import(path)
          return module[check](input)
        },
        { input, check },
      )
      expect(result).toBe(true)
    })
})

test('JPEG XL exact grayscale JPEG reconstruction', async ({ page }) => {
  const bytes = await readJpegXlFixture('gray-exact/gray-progressive.jpg')
  await page.goto('/codec-validation.html')
  const result = await page.evaluate(async (input) => {
    const path = '/jpegxl-pipeline.js'
    return (await import(path)).verifyJpegXlGrayscaleExact(input)
  }, bytes)
  expect(result).toBe(true)
})
