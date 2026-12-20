import { expect, test } from '@playwright/test'
import { verifyJpegXlFineRateMap } from '../tests/helpers/jpegxl-fine-rate-map.ts'

test('fine-quality rate-map fallback agrees in the browser and Node', async ({ page }) => {
  const expected = await verifyJpegXlFineRateMap()
  expect(expected.publicResult.refusals).toBe(1)
  expect(expected.publicResult.samples).toBe(129 * 65 * 4)
  expect(expected.publicResult.covered).toBe(129 * 65)
  await page.goto('/codec-validation.html')
  const actual = await page.evaluate(async () => {
    const path = '/jpegxl-pipeline.js'
    const namespace: typeof import('./jpegxl-pipeline-harness.ts') = await import(path)
    return JSON.stringify(await namespace.verifyJpegXlFineRateMap())
  })
  expect(JSON.parse(actual)).toEqual(expected)
})
