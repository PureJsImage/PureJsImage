import { streamObject } from './pdf.ts'
import { pageFile } from './pdf-page.ts'

const resources =
  '/Font<</ZaDb<</Type/Font/Subtype/Type1/BaseFont/ZapfDingbats>>/F<</Type/Font/Subtype/Type1/BaseFont/Helvetica/Encoding/WinAnsiEncoding>>>>'
export function widget(
  settings: string,
  extra: string[] = [],
  refresh = true,
  rect = '10 40 90 60',
) {
  return pageFile(
    '',
    resources,
    [`<</Type/Annot/Subtype/Widget/Rect[${rect}]/T(Test)/F 4 ${settings}>>`, ...extra],
    '/Annots[5 0 R]',
    `/AcroForm<</Fields[5 0 R]/DR<<${resources}>>/DA(/F 10 Tf 0 g)/NeedAppearances ${refresh}>>`,
  )
}
export function saved(value: string, refresh = true, flags = 0) {
  return widget(
    `/FT/Tx/V(${value})/Ff ${flags}/AP<</N 6 0 R>>`,
    [
      streamObject(
        `/Type/XObject/Subtype/Form/BBox[0 0 80 20]/Resources<<${resources}>>`,
        '1 0 0 rg 0 0 80 20 re f BT /F 10 Tf 0 g 2 7 Td [(Ol) 0 (d)] TJ ET',
      ),
    ],
    refresh,
  )
}
export function annotation(settings: string, code = '') {
  return pageFile(
    code,
    resources,
    [`<</Type/Annot/F 4/Rect[10 20 90 80]/Subtype/${settings}>>`],
    '/Annots[5 0 R]',
  )
}
const box = '/MK<</BC[1 0 0]/BG[1 1 0]>>/BS<</W 2>>'
const quad = '/C[1 0 0]/QuadPoints[20 50 80 50 20 35 80 35]'
const closed = '/C[1 0 0]/IC[0 1 0]/BS<</W 2>>'
const vertices = '/Vertices[20 30 50 70 80 30]'
export const samples = {
  single: widget(`/FT/Tx/V(Alice)/Q 2 ${box}`),
  auto: widget('/FT/Tx/V(Hello)/DA(/F 0 Tf 0 0 1 rg)/Q 1'),
  multi: widget('/FT/Tx/Ff 4096/V(One two three four\\nFive)', [], true, '10 20 90 80'),
  comb: widget('/FT/Tx/Ff 16777216/MaxLen 4/V(1234)'),
  password: widget('/FT/Tx/Ff 8192/V(Test)'),
  check: widget('/FT/Btn/V/Yes/AS/Yes/MK<</BC[0]/CA(4)>>', [], true, '40 40 60 60'),
  radio: widget('/FT/Btn/Ff 32768/V/A/AS/A/MK<</BC[0]/CA(l)>>', [], true, '40 40 60 60'),
  combo: widget('/FT/Ch/Ff 131072/Opt[[(a)(Red)][(b)(Blue)]]/V(b)'),
  list: widget(
    '/FT/Ch/Opt[(Red)(Green)(Blue)(Cyan)(Black)]/I[2]/TI 1/V(Blue)',
    [],
    true,
    '10 30 90 70',
  ),
  push: widget('/FT/Btn/Ff 65536/MK<</BC[0]/CA(Go)>>'),
  stale: saved('New'),
  matching: saved('Old'),
  highlight: annotation(
    'Highlight/C[1 1 0]/CA .5/QuadPoints[20 35 80 35 80 50 20 50]',
    '.25 g 0 0 100 100 re f',
  ),
  underline: annotation(`Underline${quad}`),
  strike: annotation(`StrikeOut${quad}`),
  squiggle: annotation(`Squiggly${quad}`),
  free: annotation('FreeText/DA(/F 10 Tf 0 0 1 rg)/Contents(Blue note)/Q 2/Border[0 0 0]'),
  rich: annotation(
    'FreeText/DA(/F 12 Tf 0 g)/Contents(Old)/RC(<body><p style="text-align:center;color:#ff0000;font-size:10pt">New &amp; red</p></body>)',
  ),
  line: annotation(`Line/L[20 50 80 50]/LE[/Circle/ClosedArrow]${closed}`),
  square: annotation(`Square${closed}`),
  circle: annotation(`Circle${closed}`),
  polygon: annotation(`Polygon${vertices}${closed}`),
  polyline: annotation(`PolyLine${vertices}${closed}`),
  ink: annotation('Ink/InkList[[20 30 80 30][30 60 70 60]]/C[1 0 0]/BS<</W 2>>'),
  link: annotation('Link/C[1 0 0]/Border[0 0 2 [4 2]]'),
  stamp: annotation('Stamp/Name/Approved/C[1 0 0]/Contents(Approved)'),
  text: annotation('Text/C[1 1 0]/Contents(Check this)'),
}
