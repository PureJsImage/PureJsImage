import { expect, test } from '@playwright/test'
import cmyk from '../tests/fixtures/jpegxl/cmyk-pipeline/manifest.json' with { type: 'json' }
import floats from '../tests/fixtures/jpegxl/practical-float/manifest.json' with { type: 'json' }
import { checkJpegXlProfiles, readJpegXlFixture } from './jpegxl-fixtures.ts'

test('JPEG XL ordinary float samples', async ({ page }) => {
  await page.goto('/codec-validation.html')
  for (const fixture of floats.manifest)
    await test.step(fixture.name, async () => {
      const input = await readJpegXlFixture(`practical-float/${fixture.name}.jxl`)
      const error = await page.evaluate(
        async ({ input, fixture }) => {
          const path = '/jpegxl-color.js'
          const module: typeof import('./jpegxl-color-harness.ts') = await import(path)
          return module.verifyJpegXlFloatPipeline(input, fixture)
        },
        { input, fixture },
      )
      expect(error).toBeLessThanOrEqual(1)
    })
})

test('JPEG XL ordinary CMYK conversion', async ({ page }) => {
  await checkJpegXlProfiles(page, 'cmyk-pipeline', cmyk.fixtures, true)
})
