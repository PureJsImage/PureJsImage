declare const library: typeof import('../src/browser.ts')

import { expect, type Page, test } from '@playwright/test'
import { build } from 'esbuild'
import { locate } from '../src/index.ts'
import { encodeGsf } from '../src/scientific/formats/gsf.ts'
import { editedPair } from '../tests/helpers/locate.ts'

async function load(page: Page) {
  const { outputFiles } = await build({
    entryPoints: ['src/browser.ts'],
    format: 'iife',
    globalName: 'library',
    bundle: true,
    write: false,
    platform: 'browser',
  })
  await page.addScriptTag({ content: outputFiles[0]?.text ?? '' })
}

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
  await load(page)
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

test('recognizes repeating tiles after the browser resizes a preview', async ({ page }) => {
  await load(page)
  const result = await page.evaluate(async () => {
    async function tiles(step: number) {
      const canvas = new OffscreenCanvas(960, 144)
      const ctx = canvas.getContext('2d')
      if (!ctx) throw new Error('Cannot draw tiles')
      ctx.fillStyle = 'white'
      ctx.fillRect(0, 0, 960, 144)
      ctx.fillStyle = 'black'
      for (let row = 0; row * step < 144; row++)
        for (let x = (row % 2) * step; x < 960; x += step * 2)
          ctx.fillRect(x, row * step, step, step)
      return canvas.convertToBlob()
    }
    return library.locate(await tiles(12), { in: await tiles(13) })
  })
  expect(result).toMatchObject({ answer: 'unclear', reason: expect.stringContaining('repeat') })
})

test('draws sheets of places that the browser shows', async ({ page }) => {
  const { part, whole } = editedPair(160, 30)
  await load(page)
  const sheets = await page.evaluate(
    async ({ a, b }) => {
      const [part, whole] = [Uint8Array.from(a), Uint8Array.from(b)]
      const found = await library.locate(part, { in: whole, sheet: true })
      const { places, sheet } = await library.findCopies([new File([whole], 'whole.png')], {
        of: part,
        sheet: true,
      })
      const changes = await library
        .openImage(part)
        .compare({ with: library.openImage(whole), align: 'auto' })
        .look({ sheet: true })
      return Promise.all(
        [found.sheet, places.length ? sheet : undefined, changes].map(async (made) => {
          if (!made) throw Error('Expected a sheet')
          const bytes = Uint8Array.from(made.bytes)
          const image = await createImageBitmap(new Blob([bytes], { type: made.mimeType }))
          return {
            size: [made.width, made.height],
            shown: [image.width, image.height],
          }
        }),
      )
    },
    { a: Array.from(part), b: Array.from(whole) },
  )
  expect(sheets).toHaveLength(3)
  for (const { size, shown } of sheets) {
    expect(shown).toEqual(size)
    expect(Math.max(...size)).toBeLessThanOrEqual(1568)
  }
})
