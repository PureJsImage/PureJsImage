import { readFile } from 'node:fs/promises'
import { gunzipSync } from 'node:zlib'
import { expect, type Page, test } from '@playwright/test'
import type { JpegXlProfileFixture } from '../tests/helpers/jpegxl-profile-pipeline.ts'

export const readJpegXlFixture = async (file: string): Promise<Uint8Array> => {
  const raw = await readFile(new URL(`../tests/fixtures/jpegxl/${file}`, import.meta.url))
  const bytes = file.endsWith('.gz') ? gunzipSync(raw) : raw
  // Playwright serializes plain typed arrays as binary. Use a view over the Node buffer.
  return new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength)
}

export const checkJpegXlProfiles = async (
  page: Page,
  directory: string,
  fixtures: readonly (JpegXlProfileFixture & { readonly file?: string })[],
  implicitConversion: boolean,
) => {
  await page.goto('/codec-validation.html')
  for (const fixture of fixtures)
    await test.step(fixture.id, async () => {
      const [input, reference] = await Promise.all([
        readJpegXlFixture(`${directory}/${fixture.file ?? `${fixture.id}.jxl`}`),
        readJpegXlFixture(`${directory}/${fixture.id}.bin.gz`),
      ])
      const result = await page.evaluate(
        async ({ input, reference, fixture, implicitConversion }) => {
          const path = '/jpegxl-color.js'
          const module: typeof import('./jpegxl-color-harness.ts') = await import(path)
          return module.verifyJpegXlProfilePipeline(input, reference, fixture, implicitConversion)
        },
        { input, reference, fixture, implicitConversion },
      )
      expect(result.maximumColor).toBeLessThanOrEqual(fixture.colorTolerance)
      expect(result.maximumAlpha).toBe(0)
    })
}
