import { expect, test } from '@playwright/test'
import alphaFixtures from '../tests/fixtures/jpegxl/gap-alpha/manifest.json' with { type: 'json' }
import { readJpegXlFixture } from './jpegxl-fixtures.ts'

test('JPEG XL mixed VarDCT alpha', async ({ page }) => {
  await page.goto('/codec-validation.html')
  for (const fixture of alphaFixtures.fixtures)
    await test.step(fixture.id, async () => {
      const [input, reference] = await Promise.all([
        readJpegXlFixture(`gap-alpha/${fixture.file}`),
        readJpegXlFixture(`gap-alpha/${fixture.id}.bin.gz`),
      ])
      const result = await page.evaluate(
        async ({ input, reference }) => {
          const path = '/jpegxl-color.js'
          const module: typeof import('./jpegxl-color-harness.ts') = await import(path)
          return module.verifyJpegXlVarDctFloatAlpha(input, reference)
        },
        { input, reference },
      )
      expect(result.maximumColor).toBeLessThanOrEqual(1 / 255)
      expect(result.maximumAlpha).toBeLessThanOrEqual(fixture.blend ? 1.2e-7 : 0)
    })
})

test('JPEG XL mixed floating alpha and wider native integers', async ({ page }) => {
  await page.goto('/codec-validation.html')
  const count = await page.evaluate(async () => {
    const path = '/jpegxl-color.js'
    const module: { verifyJpegXlSampleGaps: () => Promise<number> } = await import(path)
    return module.verifyJpegXlSampleGaps()
  })
  expect(count).toBe(24)
})
test('JPEG XL custom floats and legacy LUT ICC conversion', async ({ page }) => {
  await page.goto('/codec-validation.html')
  const count = await page.evaluate(async () => {
    const path = '/jpegxl-color.js'
    const module: { verifyJpegXlExtendedColorGaps: () => Promise<number> } = await import(path)
    return module.verifyJpegXlExtendedColorGaps()
  })
  expect(count).toBe(4)
})
test('JPEG XL float animation writing and HDR animation rendering', async ({ page }) => {
  await page.goto('/codec-validation.html')
  const count = await page.evaluate(async () => {
    const path = '/jpegxl-color.js'
    const module: { verifyJpegXlAnimationGaps: () => Promise<number> } = await import(path)
    return module.verifyJpegXlAnimationGaps()
  })
  expect(count).toBe(6)
})
