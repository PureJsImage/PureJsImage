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
  overprint: pageFile(
    `1 0 0 0 k ${full} /O gs 0 1 0 0 k 50 0 50 100 re f`,
    '/ExtGState<</O<</OP true/op true/OPM 1>>>>',
  ),
  spot: pageFile(
    `/T cs .75 scn ${full} /D CS 1 0 SC 10 w 0 50 m 100 50 l S`,
    '/ColorSpace<</T[/Separation/Spot/DeviceRGB<</FunctionType 2/Domain[0 1]/C0[1 1 1]/C1[0 1 0]/N 1>>]/D[/DeviceN[/Red /Blue]/DeviceRGB 5 0 R]>>',
    [streamObject('/FunctionType 4/Domain[0 1 0 1]/Range[0 1 0 1 0 1]', '{ 0 exch }')],
  ),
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

export function shade(body: string, extras: string[] = [], pattern = false) {
  return pageFile(
    pattern ? `/Pattern cs /P scn ${full}` : '/S sh',
    pattern ? '/Pattern<</P<</PatternType 2/Shading 5 0 R>>>>' : '/Shading<</S 5 0 R>>',
    [body, ...extras],
  )
}
export const gray = '/ColorSpace/DeviceGray'
export const linear = '<</FunctionType 2/Domain[0 1]/N 1>>'
export const axial = `/ShadingType 2${gray}/Coords[25 0 75 0]/Function${linear}`
export const fields = `${gray}/BitsPerCoordinate 8/BitsPerComponent 8/Decode[0 100 0 100 0 1]`
const boundary = [
  0, 0, 85, 0, 170, 0, 255, 0, 255, 85, 255, 170, 255, 255, 170, 255, 85, 255, 0, 255, 0, 170, 0,
  85,
]
const inner = [85, 85, 170, 85, 170, 170, 85, 170]
export function meshFile(type: number, data: number[], pattern = false) {
  return shade(
    streamObject(
      `/ShadingType ${type}${fields}${type === 5 ? '/VerticesPerRow 2' : '/BitsPerFlag 8'}`,
      String.fromCharCode(...data),
    ),
    [],
    pattern,
  )
}
export const shadings = {
  sampled: shade(`<</ShadingType 1${gray}/Matrix[100 0 0 100 0 0]/Function 6 0 R>>`, [
    streamObject(
      '/FunctionType 0/Domain[0 1 0 1]/Range[0 1]/Size[2 2]/BitsPerSample 8',
      '\0\xff\0\xff',
    ),
  ]),
  axial: shade(`<<${axial}/Extend[true false]/Background[.3]>>`),
  radial: shade(
    `<</ShadingType 3${gray}/Coords[50 50 0 50 50 50]/Extend[false true]/Function${linear}>>`,
  ),
  free: meshFile(4, [0, 0, 0, 0, 0, 255, 0, 255, 0, 0, 255, 0, 1, 255, 255, 255]),
  lattice: meshFile(5, [0, 0, 0, 255, 0, 255, 0, 255, 0, 255, 255, 255]),
  coons: meshFile(6, [0, ...boundary, 0, 255, 255, 0]),
  tensor: meshFile(7, [0, ...boundary, ...inner, 0, 255, 255, 0], true),
  shadingPattern: shade(`<<${axial}/BBox[5 0 95 100]/Background[.3]>>`, [], true),
  calculator: shade(`<</ShadingType 2${gray}/Coords[0 0 100 0]/Function 6 0 R>>`, [
    streamObject('/FunctionType 4/Domain[0 1]/Range[0 1]', '{ 1 exch sub }'),
  ]),
  stitched: shade(
    `<</ShadingType 2${gray}/Coords[0 0 100 0]/Function<</FunctionType 3/Domain[0 1]/Functions[${linear} ${linear}]/Bounds[.5]/Encode[0 1 1 0]>>>>`,
  ),
}

export const grid = '/PatternType 1/PaintType 1/TilingType 1/BBox[0 0 10 10]/XStep 20/YStep 20'
export function tiled(
  spec: string,
  code: string,
  op = `/Pattern cs /P scn ${full}`,
  extra: string[] = [],
) {
  return pageFile(op, '/Pattern<</P 5 0 R>>/ColorSpace<</T[/Pattern/DeviceRGB]>>', [
    streamObject(spec.includes('/Resources') ? spec : `${spec}/Resources<<>>`, code),
    ...extra,
  ])
}
export const tiles = {
  gaps: tiled(grid, '1 0 0 rg 0 0 15 15 re f'),
  rotated: tiled(`${grid}/Matrix[0 1 -1 0 0 0]`, '1 0 0 rg 0 0 10 10 re f'),
  stencilTile: tiled(
    grid.replace('PaintType 1', 'PaintType 2'),
    '0 0 10 10 re f',
    `/T cs 0 1 0 /P scn ${full}`,
  ),
  overlapping: tiled(grid.replace('XStep 20', 'XStep 6'), '1 0 0 rg 0 0 10 10 re f'),
  nested: tiled(
    `${grid}/Resources<</Pattern<</Q 6 0 R>>>>`,
    '/Pattern cs /Q scn 0 0 10 10 re f',
    undefined,
    [
      streamObject(
        `${grid.replaceAll('20', '5').replaceAll('10', '3')}/Resources<<>>`,
        '0 0 1 rg 0 0 3 3 re f',
      ),
    ],
  ),
  large: tiled(
    '/PatternType 1/PaintType 1/TilingType 1/BBox[0 0 100000 100000]/XStep 100000/YStep 100000',
    '1 0 0 rg 0 0 10 100000 re f',
  ),
  tiny: tiled(`${grid}/Matrix[.001 0 0 .001 0 0]`, '0 0 10 10 re f'),
}
