import { expect, test } from '@playwright/test'
import { verifyAnsHeaderModels } from '../tests/helpers/jpegxl-ans-header.ts'

test('JPEG XL cost-only ANS headers preserve Node and browser results', async ({ page }) => {
  const expected = verifyAnsHeaderModels()
  await page.goto('/codec-validation.html')
  const actual = await page.evaluate(async () => {
    const path = '/jpegxl-pipeline.js'
    const namespace: typeof import('./jpegxl-pipeline-harness.ts') = await import(path)
    return JSON.stringify(namespace.verifyAnsHeaderModels())
  })
  expect(actual).toBe(JSON.stringify(expected))
})
