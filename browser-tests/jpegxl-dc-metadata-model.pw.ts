import { expect, test } from '@playwright/test'
import { verifyJpegXlDcMetadataModel } from '../tests/helpers/jpegxl-dc-metadata-model.ts'

test('learned DC metadata selection and its bit floor agree in Node and Chromium', async ({
  page,
}) => {
  const expected = verifyJpegXlDcMetadataModel()
  await page.goto('/codec-validation.html')
  const actual = await page.evaluate(async () => {
    const path = '/jpegxl-pipeline.js'
    const namespace: typeof import('./jpegxl-pipeline-harness.ts') = await import(path)
    return JSON.stringify(namespace.verifyJpegXlDcMetadataModel())
  })
  expect(actual).toBe(JSON.stringify(expected))
})
