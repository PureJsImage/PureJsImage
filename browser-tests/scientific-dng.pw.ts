import { readFileSync } from 'node:fs'
import { expect, test } from '@playwright/test'
import sharp from 'sharp'
import { makeDng } from '../tests/support/dng.ts'
import { loadBundles } from './load-bundles.ts'

declare const inspectDng: typeof import('../src/inspect/index.ts')
declare const convertDng: typeof import('../src/convert/index.ts')

test('reads and develops a DNG from a Blob', async ({ page }) => {
  await loadBundles(page, {
    inspectDng: 'src/inspect/index.ts',
    convertDng: 'src/convert/index.ts',
  })
  const result = await page.evaluate(
    async (bytes) => {
      const file = new Blob([Uint8Array.from(bytes)])
      const p = await inspectDng.readPoint(file, { x: 2, y: 1 })
      const picture = await convertDng.convert(file, { format: 'png' })
      return [p.value, picture.width, picture.height]
    },
    Array.from(readFileSync('tests/fixtures/dng/sensor.dng')),
  )
  expect(result).toEqual([1194, 8, 6])
})

test('uses the DNG crop for regions even with a larger preview', async ({ page }) => {
  await loadBundles(page, { inspectDng: 'src/inspect/index.ts' })
  const dng = makeDng({
    preview: await sharp({ create: { width: 8, height: 6, channels: 3, background: 'red' } })
      .jpeg()
      .toBuffer(),
    extra: [[50720, 3, [4, 3]]],
  })
  const reader = await page.evaluate(
    async (bytes) => {
      const file = new Blob([Uint8Array.from(bytes)])
      const region = { x: 1, y: 1, width: 3, height: 2 }
      return (await inspectDng.preview(file, { region })).reader
    },
    [...dng],
  )
  expect(reader).toBe('purejsimage/codecs/dng-raw')
})
