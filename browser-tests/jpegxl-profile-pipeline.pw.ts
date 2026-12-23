import { expect, test } from '@playwright/test'
import manifest from '../tests/fixtures/jpegxl/profile-pipeline/manifest.json' with { type: 'json' }
import { checkJpegXlProfiles, readJpegXlFixture } from './jpegxl-fixtures.ts'

test('JPEG XL ordinary profile conversion', async ({ page }) => {
  await checkJpegXlProfiles(page, 'profile-pipeline', manifest.fixtures, true)
  for (const id of ['gray16-adjacent', 'rgb16'])
    await test.step(`preserves ${id} ICC and samples into PNG`, async () => {
      const bytes = await readJpegXlFixture(`profile-pipeline/${id}.jxl`)
      expect(
        await page.evaluate(async (input) => {
          const path = '/jpegxl-color.js'
          const module: typeof import('./jpegxl-color-harness.ts') = await import(path)
          return module.verifyJpegXlProfilePreservation(input)
        }, bytes),
      ).toBe(true)
    })
})
