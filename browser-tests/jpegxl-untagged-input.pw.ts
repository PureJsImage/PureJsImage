import { expect, test } from '@playwright/test'
import { verifyJpegXlInputColor } from '../tests/helpers/jpegxl-untagged-input.ts'

test('untagged, ICC-tagged, oriented and float input encode to the same JPEG XL bytes in Node and the browser', async ({
  page,
}) => {
  const expected = await verifyJpegXlInputColor()
  await page.goto('/codec-validation.html')
  const actual = await page.evaluate(async () => {
    const path = '/jpegxl-pipeline.js'
    const namespace: typeof import('./jpegxl-pipeline-harness.ts') = await import(path)
    return JSON.stringify(await namespace.verifyJpegXlInputColor())
  })
  expect(actual).toBe(JSON.stringify(expected))
  expect(expected).toHaveLength(15)
})
