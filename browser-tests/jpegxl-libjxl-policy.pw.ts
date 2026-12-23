import { expect, test } from '@playwright/test'
import { verifyPolicyPhoto } from '../tests/helpers/jpegxl-libjxl-policy.ts'

test('the libjxl-derived effort-7 photo stream agrees in Node and the browser', async ({
  page,
}) => {
  // Exercise disabled, partial and full Gaborish filtering across tile boundaries.
  const expected = [
    await verifyPolicyPhoto(1),
    await verifyPolicyPhoto(2),
    await verifyPolicyPhoto(3),
  ]
  await page.goto('/codec-validation.html')
  const actual = await page.evaluate(async () => {
    const path = '/jpegxl-pipeline.js'
    const namespace: typeof import('./jpegxl-pipeline-harness.ts') = await import(path)
    return JSON.stringify([
      await namespace.verifyPolicyPhoto(1),
      await namespace.verifyPolicyPhoto(2),
      await namespace.verifyPolicyPhoto(3),
    ])
  })
  expect(actual).toBe(JSON.stringify(expected))
  expect(expected.map((result) => result.bytes)).toEqual([6873, 3606, 2061])
})
