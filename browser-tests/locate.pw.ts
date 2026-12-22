declare const library: typeof import('../src/browser.ts')

import { expect, test } from '@playwright/test'
import { build } from 'esbuild'
import { locate } from '../src/index.ts'
import { encodeGsf } from '../src/scientific/formats/gsf.ts'

test('locates a mirrored measured plane in the browser as in Node', async ({ page }) => {
  const width = 180,
    height = 141
  const values = Array.from(
    { length: width * height },
    (_, i) => ((i * 73) ^ Math.floor((i * i) / 761)) & 255,
  )
  const whole = encodeGsf({ width, height, values })
  const part = encodeGsf({
    width,
    height,
    values: values.map((_, i) => Number(values[i + width - 1 - 2 * (i % width)]) * 0.13 - 80),
  })
  const expected = await locate(part, { in: whole })
  expect(expected).toMatchObject({ answer: 'yes', mirrored: true })
  const { outputFiles } = await build({
    entryPoints: ['src/browser.ts'],
    format: 'iife',
    globalName: 'library',
    bundle: true,
    write: false,
    platform: 'browser',
  })
  await page.addScriptTag({ content: outputFiles[0]?.text ?? '' })
  const actual = await page.evaluate(
    async ([p, w]) => {
      const result = await library.locate(new File([Uint8Array.from(p ?? [])], 'part.gsf'), {
        in: new File([Uint8Array.from(w ?? [])], 'whole.gsf'),
      })
      return JSON.stringify(result)
    },
    [Array.from(part), Array.from(whole)],
  )
  expect(actual).toBe(JSON.stringify(expected))
})
