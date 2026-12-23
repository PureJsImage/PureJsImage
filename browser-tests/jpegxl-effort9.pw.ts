import { expect, test } from '@playwright/test'
import { verifyEffort9Browser } from '../tests/helpers/jpegxl-effort9.ts'

test('effort 9 preserves grayscale, alpha, progressive and thin output in the browser', async ({
  page,
}) => {
  const expected = await verifyEffort9Browser()
  await page.goto('/codec-validation.html')
  const actual = await page.evaluate(async () => {
    const path = '/jpegxl-pipeline.js'
    const namespace: typeof import('./jpegxl-pipeline-harness.ts') = await import(path)
    return JSON.stringify(await namespace.verifyEffort9Browser())
  })
  expect(actual).toBe(JSON.stringify(expected))
})
