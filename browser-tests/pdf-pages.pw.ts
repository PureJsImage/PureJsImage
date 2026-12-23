import { expect, test } from '@playwright/test'
import { build } from 'esbuild'
import { examples, pageFile } from '../tests/helpers/pdf-page.ts'

declare const pageReader: typeof import('../src/pdf-pages/index.ts')
test('draws a region of a PDF picture in a browser', async ({ page }) => {
  const bundle = await build({
    entryPoints: ['src/pdf-pages/index.ts'],
    platform: 'browser',
    format: 'iife',
    globalName: 'pageReader',
    bundle: true,
    write: false,
  })
  await page.addScriptTag({ content: bundle.outputFiles[0]?.text ?? '' })
  const text = pageFile('BT /A 20 Tf 10 10 Td (0110) Tj ET', '/Font<</A<</BaseFont/Helvetica>>>>')
  const result = await page.evaluate(
    async (bytes) => {
      const doc = await pageReader.openPdfPages(Uint8Array.from(bytes))
      const { notes, dataset } = await doc.draw(1)
      doc.close()
      for await (const band of dataset.readPlane({ displayAxes: ['x', 'y'], fixedIndices: [] })) {
        return [notes[0]?.count, band.data.some((x) => x < 128)]
      }
      return []
    },
    [...text],
  )
  expect(result).toEqual([4, true])
  const pixels = await page.evaluate(
    async (bytes) => {
      const doc = await pageReader.openPdfPages(new Blob([Uint8Array.from(bytes)]))
      const result = await doc.draw(1, { region: { x: 49, y: 50, width: 2, height: 1 } })
      doc.close()
      for await (const band of result.dataset.readPlane({
        displayAxes: ['x', 'y'],
        fixedIndices: [],
      }))
        return [...band.data]
      return []
    },
    [...examples.key],
  )
  expect(pixels).toEqual([0, 0, 0, 255, 0, 0])
})
