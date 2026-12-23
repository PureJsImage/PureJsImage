import { expect, it } from 'vitest'
import { openPdfPages } from '../src/pdf-pages/index.ts'
import { streamObject } from './helpers/pdf.ts'
import { pageFile } from './helpers/pdf-page.ts'
import { shadings, tiled, tiles, transparency } from './helpers/pdf-paint.ts'

type Paper = Awaited<ReturnType<typeof openPdfPages>>
async function read(input: Uint8Array, options?: Parameters<Paper['draw']>[1]) {
  const paper = await openPdfPages(input)
  const { dataset, width, height, notes } = await paper.draw(1, options)
  paper.close()
  const pixels = new Uint8Array(width * height * 3)
  for await (const band of dataset.readPlane({ displayAxes: ['x', 'y'], fixedIndices: [] })) {
    pixels.set(band.data, band.y * width * 3)
    band.release?.()
  }
  return {
    notes,
    pixels,
    at(x = 50, y = 50) {
      const p = (x + width * y) * 3
      return (Number(pixels[p]) << 16) | (Number(pixels[p + 1]) << 8) | Number(pixels[p + 2])
    },
  }
}
const full = '0 0 100 100 re f'
const red = '<</FunctionType 2/Domain[0 1]/C0[0 0 0]/C1[1 0 0]/N 1>>'
const range = '/Range[0 1 0 1 0 1]'
it('uses floating point Separation and DeviceN inks for paths and leaves None clear', async () => {
  for (const [inks, values, fn] of [
    ['/Separation/R', '.5', red],
    [
      '/Separation/R',
      '.5',
      streamObject(`/FunctionType 0/Domain[0 1]/Size[2]/BitsPerSample 8${range}`, '\0\0\0\xff\0\0'),
    ],
    [
      '/Separation/R',
      '.5',
      `<</FunctionType 3/Domain[0 1]/Functions[${red}]/Bounds[]/Encode[0 1]>>`,
    ],
    ['/DeviceN[/R /G]', '.5 0', streamObject(`/FunctionType 4/Domain[0 1 0 1]${range}`, '{ 0 }')],
  ] as const) {
    const p = await read(
      pageFile(
        '/T cs ' +
          values +
          ' sc 0 0 50 100 re f /T CS ' +
          values +
          ' SCN 10 w 20 50 m 90 50 l S /N cs 1 scn ' +
          full,
        `/ColorSpace<</T[${inks}/DeviceRGB 5 0 R]/N[/Separation/None/DeviceRGB 5 0 R]>>`,
        [fn],
      ),
    )
    expect([p.at(10), p.at(75), p.at(90, 90), p.notes]).toEqual([0x800000, 0x800000, 0xffffff, []])
  }
})

it('matches Poppler within one level on all sixteen blend modes', async () => {
  const page = await read(transparency.blends)
  const expected =
    'cc6633 283d28 d7c2d7 5185ae 336633 cc99cc ffffff 000000 ae7a51 588db4 993399 ae85ae cd6734 3399cc cd6734 3298cb'.split(
      ' ',
    )
  for (const [i, rgb] of expected.entries()) {
    const actual = page.at(12 + 25 * (i % 4), 12 + 25 * Math.floor(i / 4))
    for (const shift of [0, 8, 16])
      expect(
        Math.abs(((actual >> shift) & 255) - ((Number.parseInt(rgb, 16) >> shift) & 255)),
      ).toBeLessThanOrEqual(1)
  }
})
it('separates shape from opacity, honors group backdrops, mask transfer and appearance blend', async () => {
  for (const [name, value] of Object.entries({
    isolated: 0xff0000,
    shared: 0,
    knockout: 0x00807f,
    shape: 0x808000,
    groupAlpha: 0x008080,
    luminosity: 0xa5a5a5,
    alphaMask: 0x7f7f7f,
    highlight: 0x404000,
  })) {
    const data = Object.entries(transparency).find(([key]) => key === name)?.[1]
    if (!data) throw Error(name)
    const p = await read(data)
    expect(p.at(75), name).toBe(value)
    expect(p.notes).toEqual([])
    if (name === 'luminosity' || name === 'alphaMask') expect(p.at(90)).toBe(0xffffff)
  }
  expect((await read(transparency.page, { background: [0, 0, 255] })).at()).toBe(0xff0000)
})
it('uses the default screen preview when overprint is enabled', async () => {
  const p = await read(
    pageFile(`/O gs 1 0 0 rg ${full}`, '/ExtGState<</O<</OP true/op true/OPM 1>>>>'),
  )
  expect(p.at()).toBe(0xff0000)
  expect(p.notes).toEqual([])
})
it('applies an annotation blend to the whole appearance', async () => {
  const p = await read(
    pageFile(
      `.25 g ${full}`,
      '',
      [
        streamObject('/Subtype/Form/BBox[0 0 1 1]', '1 1 0 rg 0 0 1 1 re f'),
        '<</Rect[0 0 100 100]/BM/Multiply/AP<</N 5 0 R>>>>',
      ],
      '/Annots[6 0 R]',
    ),
  )
  expect(p.at()).toBe(0x404000)
})
it('evaluates all shading and function types in shading coordinates', async () => {
  for (const [name, data] of Object.entries(shadings)) {
    const page = await read(data)
    expect(page.notes, name).toEqual([])
    const g = (x: number, y = 50) => page.at(x, y) & 255
    switch (name) {
      case 'axial':
        expect([g(10), g(50), g(90)]).toEqual([0, 130, 255])
        break
      case 'radial':
        expect([g(50), g(99), g(0, 0)]).toEqual([4, 252, 255])
        break
      case 'shadingPattern':
        expect([g(1), g(10), g(50), g(90)]).toEqual([255, 77, 130, 77])
        break
      case 'calculator':
        expect(g(0)).toBe(254)
        break
      case 'stitched':
        expect([g(2), g(97)]).toEqual([13, 13])
        break
      default:
        for (const x of [3, 37, 88])
          for (const y of [7, 68, 94]) expect(g(x, y), name).toBe(Math.round((x + 0.5) * 2.55))
    }
  }
})
it('tiles rotated, colored, nested and uncolored patterns with gaps and overlaps', async () => {
  const results = {
    gaps: [0xff0000, 0xffffff, 0xff0000],
    rotated: [0xffffff, 0xff0000, 0xffffff],
    stencilTile: [0xff00, 0xffffff, 0xff00],
    overlapping: [0xff0000, 0xff0000, 0xff0000],
    nested: [255, 0xffffff, 0xffffff],
    large: [0xff0000, 0xffffff, 0xffffff],
    tiny: [0xbfbfbf, 0xbfbfbf, 0xbfbfbf],
  }
  for (const [key, values] of Object.entries(results)) {
    const data = Object.entries(tiles).find(([name]) => name === key)?.[1]
    if (!data) throw Error(key)
    const p = await read(data)
    expect(p.notes, key).toEqual([])
    expect([p.at(1, 98), p.at(14, 98), p.at(24, 98)], key).toEqual(values)
  }
})
it('draws a costly gradient in a cached cell, as browsers print a CSS background', async () => {
  // Color wheels and CSS gradients become calculations with many steps for each pixel.
  const steps = 'dup mul sqrt '.repeat(30)
  const cell = tiled(
    '/PatternType 1/PaintType 1/TilingType 1/BBox[0 0 60 60]/XStep 60/YStep 60/Resources<</Shading<</S 6 0 R>>>>',
    '/S sh',
    undefined,
    [
      `<</ShadingType 1/ColorSpace/DeviceRGB/Domain[0 60 0 60]/Function 7 0 R>>`,
      streamObject(`/FunctionType 4/Domain[0 60 0 60]${range}`, `{ pop 60 div ${steps} 0 exch 0 }`),
    ],
  )
  const p = await read(cell, { width: 400 })
  expect(p.notes).toEqual([])
  const pixels = [...p.pixels]
  const green = (x: number) => Number(pixels[(100 * 400 + x) * 3 + 1])
  expect(Math.abs(green(120) - 127)).toBeLessThan(4)
  expect(Math.abs(green(360) - 127)).toBeLessThan(4)
})
it('reads just the detail of a very large cell', async () => {
  const p = await read(tiles.large, {
    width: 1000000,
    region: { x: 99999, y: 12345, width: 2, height: 1 },
    limits: { maxWorkingBytes: 65536 },
  })
  expect([...p.pixels]).toEqual([255, 0, 0, 255, 255, 255])
})
it('draws both orders of highlight corners without a saved appearance', async () => {
  const p = await read(
    pageFile(
      `.25 g ${full}`,
      '',
      [
        '<</Subtype/Highlight/Rect[0 0 100 100]/C[1 1 0]/CA .5/QuadPoints[0 70 100 70 0 60 100 60 0 20 100 20 100 30 0 30]>>',
      ],
      '/Annots[5 0 R]',
    ),
  )
  expect([p.at(25, 35), p.at(), p.at(25, 75)]).toEqual([0x404020, 0x404040, 0x404020])
  expect(p.notes[0]?.kind).toMatch(/corners/)
})
it('anchors a shading pattern and its soft mask before local transforms', async () => {
  const pdf = pageFile(
    '1 0 0 1 10 0 cm /Pattern cs /P scn 10 0 80 100 re f',
    '/Pattern<</P<</PatternType 2/Shading<</ShadingType 2/ColorSpace/DeviceGray/Coords[0 0 100 0]/Function<</FunctionType 2/Domain[0 1]/N 1>>>>/ExtGState<</SMask<</S/Alpha/G 5 0 R>>>>>>>>',
    [streamObject('/Subtype/Form/BBox[0 0 50 100]/Group<</S/Transparency/I true>>', full)],
  )
  const p = await read(pdf)
  expect([p.at(15), p.at(40), p.at(55)]).toEqual([0xffffff, 0x676767, 0xffffff])
})
it('applies CA to patterned strokes and clips before shading a region', async () => {
  const p = await read(
    pageFile(
      '/S gs /Pattern CS /P SCN 20 w 10 50 m 90 50 l S',
      '/ExtGState<</S<</CA .5/ca 1>>>>/Pattern<</P<</PatternType 2/Shading<</ShadingType 2/ColorSpace/DeviceGray/Coords[0 0 100 0]/Function<</FunctionType 2/Domain[0 1]/N 1>>>>>>>>',
    ),
  )
  expect(p.at(50)).toBe(0xc0c0c0)
})

it('wraps a rotated tile when filtering the edge of a stripe', async () => {
  const pattern =
    '/PatternType 1/PaintType 1/TilingType 1/BBox[0 0 10 10]/XStep 10/YStep 10/Matrix[.8 .6 -.6 .8 0 0]'
  const solid = await read(tiled(pattern, '1 0 0 rg 0 0 10 10 re f'))
  for (let i = 0; i < solid.pixels.length; i += 3)
    if (solid.pixels[i + 1] || solid.pixels[i + 2]) throw Error('A seam crossed a red cell')
  const stripe = await read(tiled(pattern, '0 0 4 10 re f'))
  const row = stripe.pixels.slice(0, 300)
  expect(row.some((v) => v > 0 && v < 255)).toBe(true)
})
it('keeps a fixed device period for fast constant spacing tiles', async () => {
  const p = await read(
    tiled(
      '/PatternType 1/PaintType 1/TilingType 3/BBox[0 0 10.6 10.6]/XStep 10.6/YStep 10.6',
      '0 0 3 10.6 re f',
    ),
  )
  expect(p.at(0, 50)).toBe(0)
  for (let i = 0; i < 89; i++) expect(p.at(i + 11, 50)).toBe(p.at(i, 50))
})

it('leaves no line on the edge of an inverted solid alpha mask', async () => {
  const mask = streamObject(
    '/Subtype/Form/BBox[0 0 100 99.8]/Group<</S/Transparency/I true>>',
    '0 0 100 99.8 re f',
  )
  const res =
    '/ExtGState<</M<</SMask<</S/Alpha/G 5 0 R/TR<</FunctionType 2/C0[1]/C1[0]/Domain[0 1]/N 1>>>>>>>>'
  const p = await read(pageFile('/M gs 0 0 100 99.8 re f', res, [mask]))
  expect(p.at(20, 0)).toBe(0xffffff)
})

it('keeps the page visible through a picture with only the None ink', async () => {
  const picture = streamObject(
    '/Type/XObject/Subtype/Image/Width 1/Height 1/BitsPerComponent 8/ColorSpace/Spot',
    '\xff',
  )
  const page = await read(
    pageFile(
      `1 0 0 rg ${full} 100 0 0 100 0 0 cm /X Do`,
      `/ColorSpace<</Spot[/Separation/None/DeviceRGB ${red}]>>/XObject<</X 5 0 R>>`,
      [picture],
    ),
  )
  expect(page.at()).toBe(0xff0000)
})

it('uses the initial black ink of named CMYK and resolves short resource names', async () => {
  const resources = '/ColorSpace<</Ink/DeviceCMYK/G/DeviceRGB>>'
  const black = await read(pageFile(`/Ink cs ${full}`, resources))
  expect(black.at()).toBe(0x231f20)
  const green = await read(pageFile(`/G cs 0 1 0 sc ${full}`, resources))
  expect(green.at()).toBe(0x00ff00)
})

it('reports a replacement inside a repeating tile in picture coordinates', async () => {
  const cell = streamObject(
    '/Type/Pattern/PatternType 1/PaintType 1/TilingType 1/BBox[0 0 10 10]/XStep 10/YStep 10' +
      '/Resources<</Font<</F<</Type/Font/Subtype/Type1/BaseFont/Courier>>>>>>',
    'BT /F 8 Tf 1 2 Td (A) Tj ET',
  )
  const region = { x: 40, y: 30, width: 30, height: 30 }
  const page = await read(
    pageFile('/Pattern cs /P scn 40 40 30 30 re f', '/Pattern<</P 5 0 R>>', [cell]),
    { region },
  )
  expect(page.notes).toMatchObject([
    { kind: 'Font Courier replaced', box: { x: 0, y: 0, width: 30, height: 30 } },
  ])
})

it('leaves a vertical path with zero fill area empty', async () => {
  const page = await read(pageFile('50 0 m 50 100 l f'))
  expect(page.at()).toBe(0xffffff)
})

it('uses DefaultRGB for named paint, pictures and gradients', async () => {
  // Swap the red and blue primaries. Poppler and Ghostscript give blue in all four cases.
  const resources =
    '/ColorSpace<</C/DeviceRGB/DefaultRGB[/CalRGB<</WhitePoint[.95047 1 1.08883]' +
    '/Matrix[.18044 .07217 .95030 .35758 .71515 .11919 .41246 .21267 .01933]>>]>>' +
    '/XObject<</X 5 0 R>>/Shading<</S<</ShadingType 2/ColorSpace/DeviceRGB' +
    '/Coords[0 0 100 0]/Function<</FunctionType 2/Domain[0 1]/C0[1 0 0]/C1[1 0 0]/N 1>>>>>>'
  const picture = streamObject(
    '/Type/XObject/Subtype/Image/Width 1/Height 1/BitsPerComponent 8/ColorSpace/DeviceRGB',
    '\xff\0\0',
  )
  for (const code of [
    `/C cs 1 0 0 sc ${full}`,
    '100 0 0 100 0 0 cm /X Do',
    '100 0 0 100 0 0 cm BI /W 1 /H 1 /CS /RGB /BPC 8 ID \xff\0\0 EI',
    '/S sh',
  ]) {
    const page = await read(pageFile(code, resources, [picture]))
    expect(page.at(), code).toBe(0x0000ff)
  }
})

it('keeps the same budget across reads of a rotated large tile', async () => {
  const spec =
    '/Type/Pattern/PatternType 1/PaintType 1/TilingType 1/BBox[0 0 5000 5000]' +
    '/XStep 5000/YStep 5000/Matrix[1 .25 -.25 1 0 0]'
  const paper = await openPdfPages(tiled(spec, '0 0 5000 5000 re f'))
  const { dataset } = await paper.draw(1, { width: 8, limits: { maxWorkingBytes: 4096 } })
  paper.close()
  for (let i = 0; i < 40; i++) {
    for await (const band of dataset.readPlane({ displayAxes: ['x', 'y'], fixedIndices: [] })) {
      expect(band.data[0]).toBe(0)
      band.release?.()
    }
  }
})
