import { expect, test } from '@playwright/test'
import { build } from 'esbuild'
import { pageFile } from '../tests/helpers/pdf-page.ts'

declare const pageReader: typeof import('../src/pdf-pages/index.ts')
test('finds a word in a scan text layer and draws that region from a Blob', async ({ page }) => {
  const bundle = await build({
    entryPoints: ['src/pdf-pages/index.ts'],
    platform: 'browser',
    format: 'iife',
    globalName: 'pageReader',
    bundle: true,
    write: false,
  })
  await page.addScriptTag({ content: bundle.outputFiles[0]?.text ?? '' })
  const input = pageFile(
    '10 78 12 10 re f BT /F 10 Tf 3 Tr 10 80 Td (Hi there) Tj ET',
    '/Font<</F<</Subtype/Type1/BaseFont/Courier>>>>',
  )
  const result = await page.evaluate(
    async (bytes) => {
      const doc = await pageReader.openPdfPages(new Blob([Uint8Array.from(bytes)]))
      const { lines, notes } = await doc.text(1, { width: 200 })
      const word = lines.flat().find((w) => w[0] === 'Hi')
      if (!word) throw Error('Missing scan text')
      const [, x, y, width, height] = word
      const { dataset } = await doc.draw(1, { width: 200, region: { x, y, width, height } })
      doc.close()
      let black = 0
      for await (const band of dataset.readPlane({ displayAxes: ['x', 'y'], fixedIndices: [] })) {
        for (const sample of band.data) if (!sample) black++
        band.release?.()
      }
      return { word, black, notes }
    },
    [...input],
  )
  expect(result).toEqual({ word: ['Hi', 20, 24, 24, 20], black: 24 * 20 * 3, notes: [] })
})
