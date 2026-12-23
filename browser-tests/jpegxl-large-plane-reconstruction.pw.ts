import { expect, test } from '@playwright/test'
import { verifyJpegXlLargePlaneReconstruction } from '../tests/helpers/jpegxl-large-plane-reconstruction.ts'

test('JPEG XL complete large windows preserve bytes, pixels and scratch cleanup across runtimes', async ({
  page,
}) => {
  const expected = [
    await verifyJpegXlLargePlaneReconstruction(),
    await verifyJpegXlLargePlaneReconstruction([0.65, 2, 7], 9),
  ]
  await page.goto('/codec-validation.html')
  const actual = await page.evaluate(async () => {
    const path = '/jpegxl-pipeline.js'
    const namespace: typeof import('./jpegxl-pipeline-harness.ts') = await import(path)
    return JSON.stringify([
      await namespace.verifyJpegXlLargePlaneReconstruction(),
      await namespace.verifyJpegXlLargePlaneReconstruction([0.65, 2, 7], 9),
    ])
  })
  expect(actual).toBe(JSON.stringify(expected))
})
