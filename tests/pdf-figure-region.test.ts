import { expect, it } from 'vitest'
import { cite } from '../src/cite/index.ts'
import { inspect, openView } from '../src/index.ts'
import { pageWidth } from '../src/pdf-pages/detail.ts'
import { openPdfPages } from '../src/pdf-pages/index.ts'
import { objects, streamObject } from './helpers/pdf.ts'
import { drawn } from './helpers/pdf-read.ts'

const black = streamObject(
  '/Subtype/Image/Width 4/Height 4/BitsPerComponent 8/ColorSpace/DeviceGray',
  '\0'.repeat(16),
)
/** A page with text, so that it is no scan. The text is white. */
const paper = (code: string, attrs: string) =>
  objects([
    '<</Type/Catalog/Pages 2 0 R>>',
    '<</Type/Pages/Count 1/Kids[3 0 R]/Resources<</XObject<</X 5 0 R>>/Font<</F<</Subtype/Type1/BaseFont/Helvetica>>>>>>>>',
    `<</Type/Page/Parent 2 0 R/Contents 4 0 R ${attrs}>>`,
    streamObject('', `BT 1 g /F 9 Tf 60 60 Td (x) Tj ET ${code}`),
    black,
  ])
async function regions(file: Uint8Array) {
  const { datasets } = await inspect(file)
  return datasets.map(({ pdf }) => pdf?.region)
}
/** The box around all dark pixels of the page, at the size that `view` and `text` use. */
async function seen(file: Uint8Array) {
  const doc = await openPdfPages(file)
  const { at, width, data } = await drawn(doc, { width: pageWidth(doc, 1) })
  doc.close()
  let left = width,
    top = data.length,
    right = 0,
    bottom = 0
  for (let y = 0; y < data.length / 3 / width; y++)
    for (let x = 0; x < width; x++)
      if (at(x, y) === 0) {
        left = Math.min(left, x)
        right = Math.max(right, x + 1)
        top = Math.min(top, y)
        bottom = Math.max(bottom, y + 1)
      }
  return { x: left, y: top, width: right - left, height: bottom - top }
}

it.each([
  ['US Letter', '/MediaBox[0 0 612 792]'],
  ['a crop box', '/MediaBox[0 0 612 792]/CropBox[40 30 452 530]'],
  ['a quarter turn', '/MediaBox[0 0 612 792]/Rotate 90'],
  ['a crop box and a turn to the left', '/MediaBox[0 0 612 792]/CropBox[40 30 452 530]/Rotate 270'],
  ['a half turn and another unit', '/MediaBox[10 10 410 310]/Rotate 180/UserUnit 2'],
])('says where a figure lies on a page with %s', async (_, attrs) => {
  for (const code of [
    '100 0 0 50.3 80.2 120.7 cm /X Do',
    '-100 0 0 50.3 180.2 120.7 cm /X Do',
    '0 100 -50.3 0 180.2 120.7 cm /X Do',
    '90 80 60 70 re W n 100 0 0 90 80.2 60.7 cm /X Do',
  ]) {
    const file = paper(code, attrs)
    expect(await regions(file)).toEqual([await seen(file)])
  }
})

it('counts from the top left corner of the page as a viewer shows it', async () => {
  // Letter is 952 pixels wide, so an inch has 112.
  const [upright] = await regions(paper('144 0 0 72 72 576 cm /X Do', '/MediaBox[0 0 612 792]'))
  expect(upright).toEqual({ x: 112, y: 224, width: 224, height: 112 })
  // The crop box moves the figure by 100. A turn to the right then puts the left edge at the top.
  const attrs = '/MediaBox[0 0 812 892]/CropBox[100 0 712 792]/Rotate 90'
  const [turned] = await regions(paper('144 0 0 72 172 576 cm /X Do', attrs))
  expect(turned).toEqual({ x: 896, y: 112, width: 112, height: 224 })
})

it('gives a region that cite and view take as it is', async () => {
  const file = paper('100 0 0 50.3 80.2 120.7 cm /X Do', '/MediaBox[0 0 595.28 841.89]')
  const [first] = (await inspect(file)).datasets
  const { page = 0, region } = first?.pdf ?? {}
  if (!region) throw Error('no region')
  const { citations } = await cite(file, { page, region })
  expect(citations[0]?.regions[0]).toMatchObject(region)
  const doc = await openPdfPages(file)
  // The message names the same width, which is another one for A4.
  const { message } = await inspect(file)
  expect(message).toContain('.draw(1, { width: 924 })')
  const view = await openView(await doc.draw(1, { width: 924 }))
  const detail = await view.zoom(region)
  expect(detail.region).toEqual(region)
  await view.close()
  doc.close()
})

it('lists each place of a picture, and none for one outside of the page', async () => {
  const code = ['80 700', '80 400', '700 400', '580 20']
    .map((at) => `q 72 0 0 72 ${at} cm /X Do Q `)
    .join('')
  expect(await regions(paper(code, '/MediaBox[0 0 612 792]'))).toEqual([
    { x: 124, y: 31, width: 113, height: 113 },
    { x: 124, y: 497, width: 113, height: 113 },
    undefined,
    // The page cuts this one off.
    { x: 902, y: 1088, width: 50, height: 113 },
  ])
})

it('counts in the pixels of a scan, as page does', async () => {
  const strip = '612 0 0 396'
  const file = objects([
    '<</Type/Catalog/Pages 2 0 R>>',
    '<</Type/Pages/Count 1/Kids[3 0 R]/Resources<</XObject<</X 5 0 R>>>>>>',
    '<</Type/Page/Parent 2 0 R/Contents 4 0 R/MediaBox[0 0 612 792]>>',
    streamObject('', `q ${strip} 0 396 cm /X Do Q q ${strip} 0 0 cm /X Do Q`),
    streamObject(
      '/Subtype/Image/Width 306/Height 198/BitsPerComponent 1/ColorSpace/DeviceGray',
      '\x55'.repeat(39 * 198),
    ),
  ])
  const { pdf } = await inspect(file)
  expect(pdf?.pages[0]).toMatchObject({ scan: true, scale: 0.5 })
  expect(await regions(file)).toEqual([
    { x: 0, y: 0, width: 306, height: 198 },
    { x: 0, y: 198, width: 306, height: 198 },
  ])
})
