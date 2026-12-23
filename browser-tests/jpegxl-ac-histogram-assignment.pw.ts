import { expect, test } from '@playwright/test'
import { acAssignmentSymbolCounts } from '../tests/helpers/jpegxl-ac-histogram-assignment.ts'

test('AC assignment preserves exact ties, large counts and empty clusters', async ({ page }) => {
  await page.goto('/codec-validation.html')
  const actual = await page.evaluate(async () => {
    const path = '/jpegxl-pipeline.js'
    const namespace: typeof import('./jpegxl-pipeline-harness.ts') = await import(path)
    const result: unknown = namespace.verifyAcAssignmentBrowser()
    return JSON.stringify(result)
  })
  expect(actual).toBe(
    JSON.stringify(
      [10, 0xffffffff].flatMap((count) =>
        acAssignmentSymbolCounts.flatMap((symbolCount) =>
          [0, 1].map(() => ({
            count,
            symbolCount,
            assignments: [0, 1, 3, 0],
            zeroCost: 0,
            finitePositiveCosts: true,
          })),
        ),
      ),
    ),
  )
})
