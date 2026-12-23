import { expect, test } from '@playwright/test'
import { ndpiPyramid } from '../tests/fixtures/ndpi.ts'
import { loadBundles } from './load-bundles.ts'

declare const sources: typeof import('../src/source.ts')
declare const ndpi: typeof import('../src/scientific/readers/ndpi.ts')
declare const numeric: typeof import('../src/scientific/numeric-tile.ts')

test('reads a calibrated single NDPI row from a Blob', async ({ page }) => {
  await loadBundles(page, {
    sources: 'src/source.ts',
    ndpi: 'src/scientific/readers/ndpi.ts',
    numeric: 'src/scientific/numeric-tile.ts',
  })
  const result = await page.evaluate(async (bytes) => {
    const source = new sources.BlobSource(new Blob([Uint8Array.from(bytes)]))
    const doc = await ndpi.ndpiReader.open({ primary: { id: 'slide', source } })
    const dataset = await doc.openDataset('image')
    const tiles = numeric.resolveNumericTileSource(dataset)
    const rows = []
    for await (const tile of tiles.readNumericTiles({
      displayAxes: ['x', 'y'],
      fixedIndices: [],
      resolutionLevel: 1,
      width: 2,
      height: 1,
    })) {
      rows.push([numeric.numericTileRetainedBytes(tile), tile.data[0]])
      tile.release()
    }
    return { rows, axes: dataset.descriptor.levels[1]?.axisCoordinates }
  }, Array.from(ndpiPyramid()))
  expect(result.rows).toEqual([[6, 128]])
  expect(result.axes).toMatchObject([
    { axisId: 'x', coordinates: { step: 0.508 } },
    { axisId: 'y', coordinates: { step: 0.635 } },
  ])
})
