import { expect, test } from '@playwright/test'
import { verifyJpegXlRgbRgbaEquivalence } from '../tests/helpers/jpegxl-rgb-rgba-equivalence.ts'

for (const progressive of [false, true])
  test(`JPEG XL RGB and opaque RGBA colors agree in the browser and Node, progressive=${progressive}`, async ({
    page,
  }) => {
    const expected = await verifyJpegXlRgbRgbaEquivalence(progressive)
    await page.goto('/codec-validation.html')
    const actual = await page.evaluate(async (progressive) => {
      const path = '/jpegxl-pipeline.js'
      const namespace: typeof import('./jpegxl-pipeline-harness.ts') = await import(path)
      return JSON.stringify(await namespace.verifyJpegXlRgbRgbaEquivalence(progressive))
    }, progressive)
    expect(JSON.parse(actual)).toEqual(expected)
    expect(expected.rows.map((row) => [row.effort, row.distance])).toEqual([
      [7, 1.5],
      [7, 3],
      [7, 7],
      [1, 3],
      [3, 3],
      [5, 3],
    ])
  })
