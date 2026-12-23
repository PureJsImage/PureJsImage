import { expect, test } from '@playwright/test'
import { verifyAcModelReuseBrowser } from '../tests/helpers/jpegxl-ac-model-reuse.ts'

test('AC model reuse preserves progressive and family-context samples in the browser', async ({
  page,
}) => {
  const expected = await verifyAcModelReuseBrowser()
  await page.goto('/codec-validation.html')
  const actual = await page.evaluate(async () => {
    const path = '/jpegxl-pipeline.js'
    const namespace: typeof import('./jpegxl-pipeline-harness.ts') = await import(path)
    return JSON.stringify(await namespace.verifyAcModelReuseBrowser())
  })
  expect(actual).toBe(JSON.stringify(expected))
})
