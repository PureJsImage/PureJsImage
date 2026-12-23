import { expect, test } from '@playwright/test'
import { readJpegXlFixture } from './jpegxl-fixtures.ts'
import { verifyJpegXlM8Native, verifyJpegXlM8Sequence } from './jpegxl-pipeline-harness.ts'

test('M8 frame replay, cancellation and streamed rational-timing encoding match Node', async ({
  page,
}) => {
  const bytes = await readJpegXlFixture('m8-sequence/newtons-cradle.jxl')
  const expected = await verifyJpegXlM8Sequence(bytes)
  expect(expected.cancelled).toBe(true)
  expect(expected.startTicks).toBe('5')
  expect(expected.encodedStartTicks).toBe('3')
  expect(expected.encodedDurationTicks).toBe(5)
  expect(expected.alpha).toBe(0)
  await page.goto('/codec-validation.html')
  const actual = await page.evaluate(async (data) => {
    const path = '/jpegxl-pipeline.js'
    return (await import(path)).verifyJpegXlM8Sequence(data)
  }, bytes)
  expect(actual).toEqual(expected)
})

test('M8 native VarDCT extras and gray ICC writing match Node', async ({ page }) => {
  const bytes = await readJpegXlFixture('m8-native/grouped-alpha-depth.jxl')
  const profile = await readJpegXlFixture('m8-native/gray.icc')
  const expected = await verifyJpegXlM8Native(bytes, profile)
  expect(expected.result?.profileMatches).toBe(true)
  expect(expected.result?.samples).toEqual([
    [0, 100, 32768, 65535],
    [0, 100, 32768, 65535],
  ])
  expect(expected.result?.name).toBe('coverage')
  await page.goto('/codec-validation.html')
  const actual = await page.evaluate(
    async ({ bytes, profile }) => {
      const path = '/jpegxl-pipeline.js'
      return (await import(path)).verifyJpegXlM8Native(bytes, profile)
    },
    { bytes, profile },
  )
  expect(actual).toEqual(expected)
})

test('M8 wide-gamut sequence pixels carry emitted sRGB semantics', async ({ page }) => {
  const { verifyJpegXlM8WideGamut } = await import('./jpegxl-pipeline-harness.ts')
  const bytes = await readJpegXlFixture('m8-static/wide-gamut.jxl')
  const expected = await verifyJpegXlM8WideGamut(bytes)
  expect(expected.sourcePrimaries).toBe('display-p3')
  expect(expected.semantics.transfer).toEqual({ kind: 'srgb' })
  await page.goto('/codec-validation.html')
  const actual = await page.evaluate(async (data) => {
    const path = '/jpegxl-pipeline.js'
    return (await import(path)).verifyJpegXlM8WideGamut(data)
  }, bytes)
  expect(actual).toEqual(expected)
})
