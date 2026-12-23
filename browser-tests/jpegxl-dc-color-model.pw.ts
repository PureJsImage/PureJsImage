import { expect, test } from '@playwright/test'
import { verifyJpegXlDcColorModel } from '../tests/helpers/jpegxl-dc-color-model.ts'

test('expanded color DC selection and its bit floor agree in Node and Chromium', async ({
  page,
}) => {
  const expected = verifyJpegXlDcColorModel()
  await page.goto('/codec-validation.html')
  const actual = await page.evaluate(async () => {
    const path = '/jpegxl-pipeline.js'
    const namespace: typeof import('./jpegxl-pipeline-harness.ts') = await import(path)
    return JSON.stringify(namespace.verifyJpegXlDcColorModel())
  })
  expect(actual).toBe(JSON.stringify(expected))
})
