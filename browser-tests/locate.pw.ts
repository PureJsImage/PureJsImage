declare const library: typeof import('../src/browser.ts')

import { expect, test } from '@playwright/test'
import { build } from 'esbuild'
import { locate } from '../src/index.ts'
import { encodeGsf } from '../src/scientific/formats/gsf.ts'
import { editedPair } from '../tests/helpers/locate.ts'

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
      const table = await library
        .openImage(Uint8Array.from(p ?? []))
        .compare({ with: library.openImage(Uint8Array.from(w ?? [])), align: 'auto' })
        .table()
      return { json: JSON.stringify(result), mirrored: table.row(0).mirrored }
    },
    [Array.from(part), Array.from(whole)],
  )
  expect(actual).toEqual({ json: JSON.stringify(expected), mirrored: 1 })
  const edited = editedPair(160, 30)
  const variant = await page.evaluate(
    async ({ a, b }) => {
      const part = Uint8Array.from(a)
      const whole = Uint8Array.from(b)
      const found = await library.locate(part, { in: whole })
      const table = await library
        .openImage(part)
        .compare({ with: library.openImage(whole), align: 'auto' })
        .table()
      return {
        kind: found.answer === 'yes' && found.kind,
        flag: table.row(0).variant,
        report: table.report,
      }
    },
    { a: Array.from(edited.part), b: Array.from(edited.whole) },
  )
  expect(variant).toMatchObject({ kind: 'variant', flag: 1 })
  expect(variant.report).toContain('different versions')
})
