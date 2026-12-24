import { readFileSync } from 'node:fs'
import { expect, test } from '@playwright/test'
import { pdf } from '../tests/helpers/pdf.ts'
import { loadBundles } from './load-bundles.ts'

declare const pictures: typeof import('../src/browser.ts')
declare const inspectPictures: typeof import('../src/inspect/index.ts')

test('passes a File, Blob, address and bytes between picture operations', async ({ page }) => {
  await loadBundles(page, { pictures: 'src/browser.ts', inspectPictures: 'src/inspect/index.ts' })
  const answer = await page.evaluate(
    async ({ exr, dng, scan }) => {
      const file = new File([Uint8Array.from(exr)], 'test.exr')
      const red = { file, channel: 'R' }
      const point = await inspectPictures.readPoint(red, { x: 0, y: 0 })
      const image = pictures.openImage({ file })
      const png = await pictures.convert({ file }, { format: 'png' })
      const row = (await image.compare({ with: png.bytes, align: 'auto' }).table()).row(0)
      const sensor = new Blob([Uint8Array.from(dng)])
      const page = { file: Uint8Array.from(scan), page: 1 }
      const figure = { file: page.file, dataset: 0 }
      const preview = await inspectPictures.preview(page)
      return [
        point.value,
        row.different,
        (await pictures.openImage(sensor).pixels()).components.length,
        (await pictures.openImage({ file: sensor, dataset: 0 }).pixels()).data[1],
        (await pictures.openImage(preview.bytes).compare({ with: page }).table()).row(0).different,
        (await pictures.locate(figure, { in: page })).answer,
      ]
    },
    {
      exr: [...readFileSync('tests/fixtures/exr/rgb.exr')],
      dng: [...readFileSync('tests/fixtures/dng/sensor.dng')],
      scan: [...pdf()],
    },
  )
  expect(answer).toEqual([2, 0, 3, 1041, 0, 'unclear'])
})
