import { expect, test } from '@playwright/test'
import { readJpegXlFixture } from './jpegxl-fixtures.ts'

test('grouped palettes and color transforms decode exact samples and crops', async ({ page }) => {
  await page.goto('/codec-validation.html')
  for (const depth of [8, 16] as const)
    await test.step(`RGB${depth}`, async () => {
      const bytes = await readJpegXlFixture(`grouped-transforms/rgb${depth}.jxl`)
      const valid = await page.evaluate(
        async ({ input, depth }) => {
          const path = '/jpegxl-pipeline.js'
          return (await import(path)).verifyJpegXlGroupedTransforms(input, depth)
        },
        { input: bytes, depth },
      )
      expect(valid).toBe(true)
    })
})
