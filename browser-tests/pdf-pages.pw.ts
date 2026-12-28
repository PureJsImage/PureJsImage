import { expect, test } from '@playwright/test'
import { build } from 'esbuild'
import { indexedJpx } from '../tests/helpers/pdf.ts'
import { jpegPdf, taggedRedJpeg } from '../tests/helpers/pdf-jpeg.ts'
import { examples, layerPage, pageFile, sentinelFontPage } from '../tests/helpers/pdf-page.ts'

import { shadings, tiles, transparency } from '../tests/helpers/pdf-paint.ts'

declare const pageReader: typeof import('../src/pdf-pages/index.ts')
test('draws PDF pictures, shadings, patterns and transparency in a browser', async ({ page }) => {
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
    async (inputs) => {
      const samples: number[][] = []
      for (const bytes of inputs) {
        const doc = await pageReader.openPdfPages(new Blob([Uint8Array.from(bytes)]))
        const small = (doc.pages[0]?.width ?? 0) <= 8
        const result = await doc.draw(1, {
          region: { x: small ? 0 : 49, y: small ? 0 : 50, width: 2, height: 1 },
        })
        doc.close()
        for await (const band of result.dataset.readPlane({
          displayAxes: ['x', 'y'],
          fixedIndices: [],
        }))
          samples.push([...band.data])
      }
      return samples
    },
    [
      examples.key,
      shadings.tensor,
      tiles.gaps,
      transparency.alphaMask,
      indexedJpx(),
      sentinelFontPage(-1),
      jpegPdf(taggedRedJpeg(), '', '/DeviceRGB'),
      layerPage('ON'),
    ].map((input) => [...input]),
  )
  expect(pixels).toEqual([
    [0, 0, 0, 255, 0, 0],
    [126, 126, 126, 129, 129, 129],
    [255, 0, 0, 255, 255, 255],
    [127, 127, 127, 127, 127, 127],
    [255, 0, 0, 0, 0, 255],
    [0, 0, 0, 255, 255, 255],
    [255, 0, 0, 255, 0, 0],
    [0, 0, 0, 0, 0, 0],
  ])
})
