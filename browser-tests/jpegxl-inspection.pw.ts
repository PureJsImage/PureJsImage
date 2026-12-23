import { expect, test } from '@playwright/test'
import { inspectJpegXl } from '../src/jpegxl.ts'
import { readJpegXlFixture } from './jpegxl-fixtures.ts'

test('JPEG XL inspection agrees on animation, preview and floating-point alpha', async ({
  page,
}) => {
  await page.goto('/codec-validation.html')
  for (const name of [
    'm8-sequence/spline',
    'm6-preview/embedded-preview',
    'practical-float/gray16-alpha32-associated',
  ]) {
    const bytes = await readJpegXlFixture(`${name}.jxl`)
    const expected = await inspectJpegXl(bytes)
    const actual: unknown = await page.evaluate(async (input) => {
      const path = '/jpegxl-pipeline.js'
      return (await import(path)).inspectJpegXl(input)
    }, bytes)
    expect(actual).toEqual(expected)
  }
})
