import { expect, test } from '@playwright/test'
import composed from '../tests/fixtures/jpegxl/composed-native/manifest.json' with { type: 'json' }
import manifest from '../tests/fixtures/jpegxl/float-completion/manifest.json' with { type: 'json' }
import { readJpegXlFixture } from './jpegxl-fixtures.ts'

for (const [directory, fixtures] of [
  ['float-completion', manifest.fixtures],
  ['composed-native', composed.fixtures],
] as const)
  test(`JPEG XL float completion for ${directory}`, async ({ page }) => {
    await page.goto('/codec-validation.html')
    for (const fixture of fixtures)
      await test.step(fixture.id, async () => {
        const [input, reference, linear] = await Promise.all([
          readJpegXlFixture(`${directory}/${fixture.file}`),
          readJpegXlFixture(`${directory}/${fixture.id}.bin.gz`),
          fixture.category === 'hdr'
            ? readJpegXlFixture(`${directory}/${fixture.id}.linear.bin.gz`)
            : undefined,
        ])
        const result = await page.evaluate(
          async ({ input, reference, fixture, linear }) => {
            const path = '/jpegxl-color.js'
            const module: typeof import('./jpegxl-color-harness.ts') = await import(path)
            return module.verifyJpegXlFloatCompletion(input, reference, fixture, linear)
          },
          { input, reference, fixture, linear },
        )
        expect(result.maximumColor).toBeLessThanOrEqual(fixture.colorTolerance)
        expect(result.maximumAlpha).toBeLessThanOrEqual(
          fixture.format.endsWith('f32') ? 0.000002 : fixture.category === 'cmyk' ? 1 : 0,
        )
      })
  })
