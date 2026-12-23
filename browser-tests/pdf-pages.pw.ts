import { expect, test } from '@playwright/test'
import { build } from 'esbuild'
import { examples } from '../tests/helpers/pdf-page.ts'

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
  const pixels = await page.evaluate(
    async (inputs) => {
      const samples: number[][] = []
      for (const bytes of inputs) {
        const doc = await pageReader.openPdfPages(new Blob([Uint8Array.from(bytes)]))
        const result = await doc.draw(1, { region: { x: 49, y: 50, width: 2, height: 1 } })
        doc.close()
        for await (const band of result.dataset.readPlane({
          displayAxes: ['x', 'y'],
          fixedIndices: [],
        }))
          samples.push([...band.data])
      }
      return samples
    },
    [examples.key, shadings.tensor, tiles.gaps, transparency.alphaMask].map((input) => [...input]),
  )
  expect(pixels).toEqual([
    [0, 0, 0, 255, 0, 0],
    [126, 126, 126, 129, 129, 129],
    [255, 0, 0, 255, 255, 255],
    [127, 127, 127, 127, 127, 127],
  ])
})
