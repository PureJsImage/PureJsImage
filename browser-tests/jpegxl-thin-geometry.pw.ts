import { expect, test } from '@playwright/test'
import { verifyJpegXlLargeBlocks } from '../tests/helpers/jpegxl-large-blocks.ts'

for (const { width, height, budget, progressive, bytes, checksum } of [
  {
    width: 2065,
    height: 17,
    budget: 16_777_216,
    progressive: false,
    // Geometry admission restores the qualified horizontal-strip precision.
    bytes: 2274,
    checksum: 826275486,
  },
  {
    width: 17,
    height: 2065,
    budget: 16_777_216,
    progressive: false,
    // The transposed strip uses the same independently verified geometry rule.
    bytes: 2525,
    checksum: 3492195716,
  },
] as const)
  test(`thin ${width}x${height} keeps color and alpha bounds in the browser and Node`, async ({
    page,
  }) => {
    const expected = await verifyJpegXlLargeBlocks(width, height, budget, progressive)
    expect(expected.meanColorError).toBeLessThan(1.5)
    expect(expected.alphaError).toBe(0)
    expect(expected.samples).toBe(width * height * 3)
    await page.goto('/codec-validation.html')
    const actual = await page.evaluate(
      async ({ width, height, budget, progressive }) => {
        const path = '/jpegxl-pipeline.js'
        const namespace: typeof import('./jpegxl-pipeline-harness.ts') = await import(path)
        return namespace.verifyJpegXlLargeBlocks(width, height, budget, progressive)
      },
      { width, height, budget, progressive },
    )
    expect(actual).toEqual(expected)
    expect(actual.bytes).toBe(bytes)
    expect(actual.decodedChecksum).toBe(checksum)
    expect(actual.ownedPeak).toBeLessThanOrEqual(budget)
  })
