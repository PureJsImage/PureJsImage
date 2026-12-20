import { expect, test } from '@playwright/test'
import { verifyJpegXlRgbProjection } from '../tests/helpers/jpegxl-rgb-projection.ts'

test('bounded RGB projection agrees in the browser and Node', async ({ page }) => {
  const expected = await verifyJpegXlRgbProjection()
  await page.goto('/codec-validation.html')
  const actual = await page.evaluate(async () => {
    const path = '/jpegxl-pipeline.js'
    const namespace: typeof import('./jpegxl-pipeline-harness.ts') = await import(path)
    return JSON.stringify(await namespace.verifyJpegXlRgbProjection())
  })
  expect(actual).toBe(JSON.stringify(expected))
})
