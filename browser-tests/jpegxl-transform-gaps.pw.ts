import { expect, test } from '@playwright/test'
import modular from '../tests/fixtures/jpegxl/global-modular/manifest.json' with { type: 'json' }
import vardct from '../tests/fixtures/jpegxl/transform-gaps/manifest.json' with { type: 'json' }
import { readJpegXlFixture } from './jpegxl-fixtures.ts'

for (const [directory, cases] of [
  [
    'transform-gaps',
    vardct.fixtures.map((fixture) => ({
      id: `strategy-${fixture.strategy}`,
      bytesPerPixel: 3,
      maximum: 1,
    })),
  ],
  [
    'global-modular',
    modular.fixtures.map((fixture) => ({
      id: fixture.id,
      bytesPerPixel: (3 * fixture.bitDepth) / 8,
      maximum: 0,
    })),
  ],
] as const)
  test(`JPEG XL ${directory} matches independent pixels and cross-group crops`, async ({
    page,
  }) => {
    await page.goto('/codec-validation.html')
    for (const fixture of cases)
      await test.step(fixture.id, async () => {
        const base = `${directory}/${fixture.id}`
        const [input, reference] = await Promise.all([
          readJpegXlFixture(`${base}.jxl`),
          readJpegXlFixture(`${base}.rgb.gz`),
        ])
        const result = await page.evaluate(
          async ({ input, reference, bytesPerPixel }) => {
            const path = '/jpegxl-pipeline.js'
            const module: typeof import('./jpegxl-pipeline-harness.ts') = await import(path)
            return module.verifyJpegXlTransformFixture(input, reference, 513, 259, bytesPerPixel)
          },
          { input, reference, bytesPerPixel: fixture.bytesPerPixel },
        )
        expect(result.maximum).toBeLessThanOrEqual(fixture.maximum)
        expect(result.rmse).toBeLessThanOrEqual(fixture.maximum === 0 ? 0 : 0.55)
        expect(result.imageKind).toBe('static')
        expect(result.unsupportedFeatures).not.toContain('Level 10 pixel decode')
        if (directory === 'global-modular')
          expect(result.fallback).toBe(fixture.id.startsWith('squeeze'))
      })
  })
