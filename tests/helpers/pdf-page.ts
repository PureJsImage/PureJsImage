import { tableOffset, textFontFixture } from '../text-font-fixture.ts'
import { objects, streamObject } from './pdf.ts'

export function pageFile(
  code: string,
  resources = '',
  extra: string[] = [],
  attrs = '',
  catalog = '',
  size = '100 100',
) {
  return objects([
    `<</Type/Catalog/Pages 2 0 R ${catalog}>>`,
    `<</Type/Pages/Count 1/Kids[3 0 R]/MediaBox[0 0 ${size}]/Resources<<${resources}>>>>`,
    `<</Type/Page/Parent 2 0 R/Contents 4 0 R ${attrs}>>`,
    streamObject('', code),
    ...extra,
  ])
}
export function layerPage(state: 'ON' | 'OFF') {
  return pageFile(
    '/OC /L BDC 0 0 100 100 re f BT /A 12 Tf 10 50 Td (Visible) Tj ET EMC',
    '/Properties<</L 5 0 R>>/Font<</A<</Subtype/Type1/BaseFont/Helvetica>>>>',
    ['<</Type/OCG/Name(Test)/Usage<</View<</ViewState 6 0 R>>>>>>', `/${state}`],
    '',
    '/OCProperties<</OCGs[5 0 R]/D<</AS[<</Event/View/Category[/View]/OCGs[5 0 R]>>]>>>>',
  )
}
export function sentinelFontPage(delta: number) {
  const bytes = textFontFixture({ cmap: 4 })
  // The last segment covers only U+FFFF. Its delta is usually one.
  new DataView(bytes.buffer).setInt16(tableOffset(bytes, 'cmap') + 12 + 32, delta)
  return pageFile(
    'BT /A 16 Tf 42 46 Td (A) Tj ET',
    '/Font<</A<</Subtype/TrueType/BaseFont/Demo/Encoding/WinAnsiEncoding/FontDescriptor<</Flags 32/FontFile2 5 0 R>>>>>>',
    [streamObject('', Buffer.from(bytes).toString('latin1'))],
  )
}
const image =
  '/Type/XObject/Subtype/Image/Width 2/Height 1/BitsPerComponent 8/ColorSpace/DeviceGray'
const resource = '/XObject<</X 5 0 R>>'
const place = '80 0 0 40 10 20 cm /X Do'
const form = streamObject(
  '/Type/XObject/Subtype/Form/BBox[0 0 1 1]/Matrix[.5 0 0 .5 .5 0]',
  '0 0 1 rg -1 -1 3 3 re f',
)
export const examples = {
  winding: pageFile('10 10 80 80 re 30 30 40 40 re f*'),
  clip: pageFile('0 0 m 100 0 l 0 100 l h W n 0 1 0 rg 10 10 80 80 re f'),
  curve: pageFile('10 10 m 10 90 90 90 90 10 c h f'),
  dash: pageFile('4 w 1 J [6 4] 0 d 10 50 m 90 50 l S'),
  joins: pageFile('8 w 2 J 2 j 10 10 m 50 80 l 90 10 l S'),
  hair: pageFile('0 w 10 50 m 90 50 l S'),
  inline: pageFile('80 0 0 40 10 20 cm BI /W 2 /H 1 /BPC 8 /CS /G ID \0\xff EI'),
  mirrored: pageFile('-80 0 0 40 90 20 cm /X Do', resource, [streamObject(image, '\0\xff')]),
  skew: pageFile('50 20 -10 40 25 10 cm /X Do', resource, [streamObject(image, '\0\x44')]),
  smooth: pageFile(place, resource, [streamObject(`${image}/Interpolate true`, '\0\xff')]),
  key: pageFile(`1 0 0 rg 0 0 100 100 re f ${place}`, resource, [
    streamObject(`${image}/Mask[255 255]`, '\0\xff'),
  ]),
  soft: pageFile(place, resource, [
    streamObject(`${image}/SMask 6 0 R`, '\0\0'),
    streamObject(image, '\xff\x80'),
  ]),
  stencil: pageFile(`1 0 0 rg ${place}`, resource, [
    streamObject('/Type/XObject/Subtype/Image/Width 2/Height 1/ImageMask true', '@'),
  ]),
  alpha: pageFile('/A gs 0 0 100 100 re f', '/ExtGState<</A<</ca .5>>>>'),
  form: pageFile(place, resource, [form]),
  rotate: pageFile('10 10 40 30 re f', '', [], '/Rotate 90/CropBox[10 10 90 90]'),
  layer: pageFile(
    '/OC /L BDC 0 0 100 100 re f EMC',
    '/Properties<</L 5 0 R>>',
    ['<</Type/OCG/Name(Hidden)>>'],
    '',
    '/OCProperties<</OCGs[5 0 R]/D<</OFF[5 0 R]>>>>',
  ),
  annotation: pageFile(
    '',
    '',
    [form, '<</Type/Annot/Subtype/Stamp/Rect[10 20 90 60]/AP<</N<</Yes 5 0 R>>>>/AS/Yes>>'],
    '/Annots[6 0 R]',
  ),
}
