import { streamObject } from './pdf.ts'
import { pageFile } from './pdf-page.ts'

export const full = '0 0 100 100 re f'
export const modes =
  'Normal Multiply Screen Overlay Darken Lighten ColorDodge ColorBurn HardLight SoftLight Difference Exclusion Hue Saturation Color Luminosity'.split(
    ' ',
  )
export const blends = pageFile(
  `.2 .6 .8 rg ${full} .8 .4 .2 rg ${modes.map((_, i) => `/M${i} gs ${25 * (i % 4)} ${75 - 25 * Math.floor(i / 4)} 25 25 re f`).join(' ')}`,
  `/ExtGState<<${modes.map((m, i) => `/M${i}<</BM/${m}>>`).join('')}>>`,
)
export const form = '/Subtype/Form/BBox[0 0 100 100]'
export function layer(flags: string, code: string, state = '', outer = '', attrs = '') {
  return pageFile(
    `0 0 1 rg ${full} /Outer gs /X Do`,
    `/ExtGState<</Inner<<${state}>>/Outer<<${outer}>>>>/XObject<</X 5 0 R>>`,
    [streamObject(`${form}/Group<</S/Transparency${flags}>>`, code)],
    attrs,
  )
}
export function masked(mode: string, options = '') {
  return pageFile(
    `/M gs ${full}`,
    `/ExtGState<</M<</SMask<</S/${mode}/G 5 0 R${options}>>>>/H<</ca .5>>>>`,
    [
      streamObject(
        '/Subtype/Form/BBox[0 0 80 100]/Group<</S/Transparency/I true/CS/DeviceRGB>>',
        `/H gs 1 0 0 rg ${full}`,
      ),
    ],
  )
}
const overlay = `1 0 0 rg ${full} /Inner gs 0 1 0 rg 50 0 50 100 re f`
export const transparency = {
  blends,
  isolated: layer('/I true', `/Inner gs 1 0 0 rg ${full}`, '/BM/Multiply'),
  shared: layer('/I false', `/Inner gs 1 0 0 rg ${full}`, '/BM/Multiply'),
  knockout: layer('/I true/K true', overlay, '/ca .5'),
  shape: layer('/I true/K true', overlay, '/ca .5/AIS true'),
  groupAlpha: layer('/I true', overlay, '/ca 1', '/ca .5/CA .2'),
  luminosity: masked('Luminosity', '/BC[1 1 1]/TR<</FunctionType 2/C0[1]/C1[0]/Domain[0 1]/N 1>>'),
  alphaMask: masked('Alpha'),
  highlight: pageFile(
    `.25 g ${full}`,
    '',
    [
      streamObject(
        `${form}/Resources<</ExtGState<</H<</BM/Multiply>>>>>>`,
        `/H gs 1 1 0 rg ${full}`,
      ),
      '<</Type/Annot/Subtype/Highlight/QuadPoints[0 100 100 100 0 0 100 0]/Rect[0 0 100 100]/AP<</N 5 0 R>>>>',
    ],
    '/Annots[6 0 R]',
  ),
  page: pageFile(
    `/M gs 1 0 0 rg ${full}`,
    '/ExtGState<</M<</BM/Multiply>>>>',
    [],
    '/Group<</S/Transparency/CS/DeviceRGB>>',
  ),
}
