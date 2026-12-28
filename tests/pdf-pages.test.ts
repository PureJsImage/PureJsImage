import sharp from 'sharp'
import { expect, it } from 'vitest'
import { ImageError } from '../src/errors.ts'
import { pageInput } from '../src/inspect/drawn-page.ts'
import { openPdfPages } from '../src/pdf-pages/index.ts'
import { pdf, streamObject, twoPages } from './helpers/pdf.ts'
import { examples, layerPage, pageFile, sentinelFontPage } from './helpers/pdf-page.ts'

import { tableOffset, textFontFixture } from './text-font-fixture.ts'

const plane = { displayAxes: ['x', 'y'], fixedIndices: [] } as const
type Doc = Awaited<ReturnType<typeof openPdfPages>>
async function read(input: Uint8Array, options?: Parameters<Doc['draw']>[1]) {
  const doc = await openPdfPages(input)
  const result = await doc.draw(1, options)
  doc.close()
  const { width, height, dataset } = result
  const data = new Uint8Array(width * height * 3)
  for await (const block of dataset.readPlane(plane)) {
    data.set(block.data, block.y * width * 3)
    block.release?.()
  }
  return {
    ...result,
    data,
    at(x: number, y: number) {
      const p = (y * width + x) * 3
      return (Number(data[p]) << 16) | (Number(data[p + 1]) << 8) | Number(data[p + 2])
    },
  }
}
const white = 0xffffff
it('follows an indirect layer view state when reading and drawing a page', async () => {
  for (const state of ['ON', 'OFF'] as const) {
    const input = layerPage(state)
    const doc = await openPdfPages(input)
    const text = await doc.text(1)
    doc.close()
    expect(text.lines.flat().map((word) => word[0])).toEqual(state === 'ON' ? ['Visible'] : [])
    expect((await read(input)).at(50, 80)).toBe(state === 'ON' ? 0 : white)
  }
})
it.each([0, -1])(
  'keeps a TrueType character map with %i as delta of the end marker',
  async (delta) => {
    const page = await read(sentinelFontPage(delta))
    expect(page.notes).toEqual([])
    expect([page.at(42, 46), page.at(49, 53), page.at(50, 50)]).toEqual([0, 0, white])
  },
)
it('draws individual features at page coordinates', async () => {
  const samples: Record<keyof typeof examples, number[][]> = {
    winding: [
      [50, 50, white],
      [15, 15, 0],
    ],
    clip: [
      [20, 80, 0xff00],
      [70, 30, white],
    ],
    curve: [
      [50, 50, 0],
      [50, 10, white],
    ],
    dash: [
      [10, 50, 0],
      [90, 50, white],
    ],
    joins: [[50, 22, 0]],
    hair: [
      [50, 50, 0],
      [50, 49, white],
    ],
    inline: [
      [11, 55, 0],
      [60, 55, white],
    ],
    mirrored: [
      [11, 55, white],
      [60, 55, 0],
    ],
    skew: [
      [26, 65, 0],
      [63, 50, 0x444444],
    ],
    // The middle of the first sample is at 30 and that of the second at 70. The middle of column 49
    // is 0.4875 of the way: 255 * 0.4875 = 124.
    smooth: [
      [29, 50, 0],
      [49, 50, 0x7c7c7c],
      [70, 50, white],
    ],
    key: [
      [60, 50, 0xff0000],
      [20, 50, 0],
    ],
    soft: [[60, 50, 0x7f7f7f]],
    stencil: [
      [20, 50, 0xff0000],
      [60, 50, white],
    ],
    alpha: [[50, 50, 0x808080]],
    form: [
      [60, 70, 255],
      [20, 70, white],
    ],
    rotate: [
      [20, 20, 0],
      [40, 60, white],
    ],
    layer: [[50, 50, white]],
    annotation: [
      [11, 50, 255],
      [9, 50, white],
    ],
  }
  for (const [key, cases] of Object.entries(samples)) {
    const input = Object.entries(examples).find(([id]) => id === key)?.[1]
    if (!input) throw Error(key)
    const page = await read(input)
    expect(page.notes, key).toEqual([])
    for (const [x = 0, y = 0, color] of cases) expect(page.at(x, y), key).toBe(color)
  }
})
it('keeps nested clips across saves, winding reversals and restores', async () => {
  const page = await read(
    pageFile(
      '10 10 80 80 re 30 30 40 40 re W* n q 0 0 50 100 re W n 0 0 100 100 re f Q 1 0 0 rg 60 0 40 100 re f',
    ),
  )
  expect([page.at(20, 50), page.at(40, 50), page.at(80, 50), page.at(95, 50)]).toEqual([
    0,
    white,
    0xff0000,
    white,
  ])
  expect((await read(pageFile('0 0 100 100 re 10 10 80 80 re F'))).at(50, 50)).toBe(0)
})
it('uses inherited resources, stroke settings, indexed paint and alpha in a form', async () => {
  const form = streamObject('/Subtype/Form/BBox[0 0 100 100]', '/S gs /C CS 1 SC 10 50 m 80 50 l S')
  const p = await read(
    pageFile(
      '/X Do',
      '/XObject<</X 5 0 R>>/ExtGState<</S<</LW 8/CA .5/LC 2/LJ 1/ML 2/D [[10 10] 0]/FL .1>>>>/ColorSpace<</C[/Indexed/DeviceRGB 1 <000000ff0000>]>>',
      [form],
    ),
  )
  expect(p.at(7, 51)).toBe(0xff8080)
  expect(p.at(25, 51)).toBe(white)
})
it('reads only the chosen region after rotation and UserUnit', async () => {
  const doc = await openPdfPages(
    pageFile('10 10 10 10 re f', '', [], '/UserUnit 2/Rotate 270/CropBox[10 10 70 90]'),
  )
  expect(doc.pages[0]).toMatchObject({ width: 160, height: 120 })
  const result = await doc.draw(1, {
    height: 240,
    background: [1, 2, 3],
    region: { x: 270, y: 190, width: 50, height: 50 },
  })
  for await (const b of result.dataset.readPlane({ ...plane, x: 9, y: 10, width: 2, height: 1 }))
    expect([...b.data]).toEqual([1, 2, 3, 0, 0, 0])
  doc.close()
  await expect(doc.draw(1)).rejects.toThrow(/again/)
})
it('draws two pages independently and rejects a missing page or invalid limits', async () => {
  const doc = await openPdfPages(twoPages())
  const p = await doc.draw(2)
  for await (const b of p.dataset.readPlane(plane))
    expect([...b.data]).toEqual([255, 255, 255, 0, 0, 0])
  await expect(doc.draw(3)).rejects.toThrow(/through 2/)
  await expect(doc.draw(1, { width: 3, height: 4 })).rejects.toThrow(/Choose/)
  await expect(doc.draw(1, { limits: { maxPixels: 1 } })).rejects.toThrow(/smaller/)
  await expect(doc.draw(1, { region: { x: -1, y: 0, width: 1, height: 1 } })).rejects.toThrow(
    /region/,
  )
  const control = new AbortController()
  control.abort()
  await expect(doc.draw(1, { signal: control.signal })).rejects.toBe(control.signal.reason)
})
it('reuses released bands and respects cancellation during a read', async () => {
  const control = new AbortController()
  const page = await (await openPdfPages(examples.curve)).draw(1, {
    width: 1600,
    signal: control.signal,
  })
  const iterator = page.dataset.readPlane(plane)[Symbol.asyncIterator]()
  const buffers: ArrayBufferLike[] = []
  for (let i = 0; i < 2; i++) {
    const block = await iterator.next()
    if (block.done) throw Error('Expected another band')
    expect(block.value.data.length).toBeLessThan(4 << 20)
    buffers.push(block.value.data.buffer)
    block.value.release?.()
  }
  expect(buffers[1]).toBe(buffers[0])
  control.abort()
  await expect(iterator.next()).rejects.toBe(control.signal.reason)
})
it('explains skipped and substituted content and bounds its location', async () => {
  const { notes } = await read(
    pageFile(
      '10 10 50 60 re W n 10 10 5 5 re f BX Foo Foo EX /G gs /S sh /Pattern cs /P scn 10 10 5 5 re f',
      '/ExtGState<</G<</BM/Unknown/SMask<<>>/OP true>>>>',
    ),
  )
  expect(notes[0]).toEqual({
    kind: 'Unknown PDF operator Foo skipped',
    count: 2,
    box: { x: 10, y: 30, width: 50, height: 60 },
  })
  expect(notes.map((n) => n.kind).join(' ')).toMatch(/Blend.*soft mask.*Shading.*Pattern/)
})
const descriptor = '/FontDescriptor<</FontFile2 5 0 R>>'
const boxes = [
  streamObject(
    '',
    Buffer.from(
      textFontFixture({
        square: [
          [
            [0, 0],
            [0, 12],
            [10, 12],
            [10, 0],
          ],
        ],
      }),
    ).toString('latin1'),
  ),
]
const fonts = `/Font<</A<</Subtype/TrueType/BaseFont/Demo/FirstChar 65/Widths[600 200]/Encoding<</Differences[65 /g2 /g2]>>${descriptor}>>>>`

it('places boxes using font widths, text spacing, rise, TJ, leading and both quotes', async () => {
  const p = await read(
    pageFile(
      `BT /A 10 Tf 1 Tc 2 Tw 200 Tz 2 Ts 1 0 0 1 5 70 Tm [(A) -100 (B)] TJ 0 -15 TD (A) Tj (B) ' 3 0 (A A) " ET`,
      fonts,
      boxes,
    ),
  )
  expect(p.notes).toEqual([])
  expect([
    p.at(16, 25),
    p.at(18, 25),
    p.at(22, 25),
    p.at(7, 40),
    p.at(7, 55),
    p.at(34, 70),
  ]).toEqual([0, white, 0, 0, 0, 0])
})
it('applies text clips at ET and supports every render mode', async () => {
  for (let mode = 0; mode <= 7; mode++) {
    const p = await read(
      pageFile(
        `2 w BT /A 20 Tf ${mode} Tr 10 10 Td (A) Tj ET ${mode >= 4 ? '1 0 0 rg 0 0 100 100 re f' : ''}`,
        fonts,
        boxes,
      ),
    )
    expect(p.at(14, 80)).toBe(mode >= 4 ? 0xff0000 : mode === 1 || mode === 3 ? white : 0)
    expect(p.at(9, 80)).toBe(mode % 4 === 1 || mode % 4 === 2 ? 0 : white)
    expect(p.at(50, 80)).toBe(white)
  }
  await expect(read(pageFile('BT (lost) Tj ET'))).rejects.toThrow(/embedded fonts/)
})
it('stops recursive forms and tiny dash cycles', async () => {
  await expect(
    read(pdf('/X Do', streamObject('/Subtype/Form/BBox[0 0 2 1]', '/X Do'))),
  ).rejects.toBeInstanceOf(ImageError)
  await expect(
    read(pageFile('[.0000001 .0000001] 0 d 0 0 m 100 100 l S'), {
      limits: { maxWorkingBytes: 100000 },
    }),
  ).rejects.toBeInstanceOf(ImageError)
})
it('finishes 2000 seeded damaged content streams within a bounded draw', async () => {
  const src = [
    'q 0 0 10 10 re W n 0.5 w 0 0 m 1 2 4 5 3 3 c S Q',
    'BI /W 2 /H 1 /CS /G /BPC 8 ID \0\xff EI',
    'BT /A 8 Tf [(A) 3 (B)] TJ ET',
    '/OC << /Type /OCG >> BDC 1 0 0 rg 0 0 2 2 re f EMC',
  ]
  let seed = 73417,
    ok = 0
  const rand = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed
  }
  for (let i = 0; i < 2000; i++) {
    const chars = Array.from(src[i % src.length] ?? '')
    const count = 1 + (rand() % 4)
    for (let j = 0; j < count; j++) {
      const at = rand() % chars.length
      chars[at] = String.fromCharCode((chars[at]?.charCodeAt(0) ?? 0) ^ (1 + (rand() % 255)))
    }
    try {
      await read(pageFile(chars.join(''), fonts, boxes), {
        width: 8,
        limits: { maxWorkingBytes: 1 << 20, maxPixels: 64 },
      })
      ok++
    } catch (error) {
      if (!(error instanceof ImageError)) throw error
    }
  }
  expect(ok).toBeGreaterThan(0)
  expect(ok).toBeLessThan(2000)
})
it('uses the mask grid even on a one-pixel picture and when scaling a scan down', async () => {
  const img = streamObject(
    '/Subtype/Image/Width 1/Height 1/BitsPerComponent 8/ColorSpace/DeviceGray/Mask 6 0 R',
    '\0',
  )
  const mask = streamObject('/Subtype/Image/Width 4/Height 1/ImageMask true', '0')
  const p = await read(pdf('2 0 0 1 0 0 cm /X Do', img, '', [mask]))
  expect([...p.data]).toEqual([0, 0, 0, 255, 255, 255])
})
it('checks a JPEG color key before mapping the decoded colors', async () => {
  const jpeg = await sharp({ create: { width: 8, height: 8, channels: 3, background: 'black' } })
    .jpeg()
    .toBuffer()
  const img = streamObject(
    '/Subtype/Image/Width 8/Height 8/BitsPerComponent 8/ColorSpace/DeviceRGB/Mask[0 5 0 5 0 5]/Filter/DCTDecode',
    jpeg.toString('latin1'),
  )
  const p = await read(pdf('2 0 0 1 0 0 cm /X Do', img), { background: [20, 30, 40] })
  expect(p.notes).toEqual([])
  expect(p.at(0, 0)).toBe(0x141e28)
})
it('covers horizontal and vertical edges at all byte levels', async () => {
  const steps = Array.from({ length: 256 }, (_, i) => `${i} 0 1 ${(i / 255).toFixed(8)} re f`)
  const p = await read(pageFile(steps.join(' '), '', [], '', '', '256 1'))
  for (let i = 0; i < 256; i++) expect(p.data[3 * i]).toBe(255 - i)
})
it('adjusts a thin rule to a pixel and keeps its dash phase after scaling', async () => {
  const p = await read(
    pageFile(
      '2 0 0 2 0 0 cm /Pen gs 0 20 m 40 20 l S',
      '/ExtGState<</Pen<</D[[5 5] 2]/SA true/LW .6>>>>',
    ),
  )
  expect([p.at(4, 60), p.at(4, 59), p.at(8, 60), p.at(17, 60)]).toEqual([0, white, white, 0])
})
it('uses the default view of a layer expression on a form', async () => {
  const p = await read(
    pageFile(
      '/X Do',
      '/XObject<</X 5 0 R>>',
      [
        streamObject(
          '/Subtype/Form/BBox[0 0 100 100]/OC<</Type/OCMD/VE[/Not 6 0 R]>>',
          '0 0 100 100 re f',
        ),
        '<</Type/OCG/Name(Test)>>',
      ],
      '',
      '/OCProperties<</OCGs[6 0 R]/D<</BaseState/OFF/ON[6 0 R]>>>>',
    ),
  )
  expect(p.at(50, 50)).toBe(white)
})
it('reads the font from gs and uses a vertical origin and rotated text matrix', async () => {
  const p = await read(
    pageFile(
      'BT /G gs 0 1 -1 0 20 20 Tm [<0001> 100 <0002>] TJ ET',
      `/ExtGState<</G<</Font[<</Subtype/Type0/Encoding/Identity-V/BaseFont/V/DescendantFonts[<</DW 600/CIDToGIDMap 6 0 R${descriptor}>>]>> 10]>>>>`,
      [...boxes, streamObject('', '\0\0\0\x02\0\x02')],
    ),
  )
  expect([p.at(25, 80), p.at(36, 80), p.at(30, 80)]).toEqual([0, 0, white])
  expect(p.notes).toEqual([])
})
it('keeps screen annotations upright at the scale of the page and skips NoView', async () => {
  const appearance = streamObject('/Subtype/Form/BBox[0 0 1 1]', '0 0 1 1 re f')
  const page = await read(
    pageFile(
      '',
      '',
      [
        appearance,
        '<</Rect[10 20 30 30]/F 24/AP<</N 5 0 R>>>>',
        '<</Rect[0 0 100 100]/F 32/AP<</N 5 0 R>>>>',
      ],
      '/Annots[6 0 R 7 0 R]/Rotate 90',
    ),
    { scale: 2 },
  )
  expect([page.at(60, 20), page.at(99, 39), page.at(60, 40), page.at(59, 29)]).toEqual([
    0,
    0,
    white,
    white,
  ])
})
it('replicates samples to whole cells at a noninteger enlargement', async () => {
  const p = await read(pdf(), { width: 11 })
  expect(p.at(4, 2)).toBe(0)
  expect(p.at(5, 2)).toBe(white)
})

it('places repeated masks on quarter pixels and respects a partial clip', async () => {
  const p = await read(
    pageFile('12 0 30 100 re W n BT /A 16 Tf 10.45 39.6 Td (A) Tj 20 0 Td (A) Tj ET', fonts, boxes),
  )
  expect([
    p.at(11, 59),
    p.at(12, 59),
    p.at(20, 59),
    p.at(30, 59),
    p.at(31, 59),
    p.at(31, 60),
  ]).toEqual([white, 0, 0xbfbfbf, 0x404040, 0, white])
  const part = await read(pageFile('BT /A 16 Tf 10.45 39.6 Td (A) Tj ET', fonts, boxes), {
    region: { x: 16, y: 58, width: 6, height: 2 },
  })
  expect([part.at(3, 1), part.at(4, 1), part.at(5, 1)]).toEqual([0, 0xbfbfbf, white])
})
it('keeps thin text strokes narrower than a device pixel', async () => {
  const p = await read(pageFile('.25 w BT /A 16 Tf 1 Tr 10 10 Td (A) Tj ET', fonts, boxes))
  expect(p.at(9, 85)).toBe(0xdfdfdf)
})
it('draws a visible code 32 and adds word spacing after it', async () => {
  const p = await read(
    pageFile('BT /A 16 Tf 5 Tw 10 10 Td ( A) Tj ET', fonts.replace('[65', '[32 /g2 65'), boxes),
  )
  expect([p.at(11, 85), p.at(21, 85), p.at(26, 85)]).toEqual([0, white, 0])
})
it('counts only the letters drawn with each replacement font', async () => {
  const p = await read(
    pageFile(
      'BT /A 12 Tf 10 60 Td (AZA) Tj /B 12 Tf 0 -20 Td (Hi Hi) Tj ET',
      fonts.replace('/A<<', '/B<</BaseFont/Helvetica>>/A<<'),
      boxes,
    ),
  )
  expect(p.notes.map((n) => [n.kind, n.count])).toEqual([
    ['Font Demo replaced', 1],
    ['Font Helvetica replaced', 4],
  ])
  expect(p.notes[0]?.box.x).toBeGreaterThan(16)
  expect(p.notes[1]?.box.width).toBeGreaterThan(18)
})
it('uses a tint value for solid spot colors', async () => {
  const p = await read(
    pageFile(
      '/Spot cs .5 scn 0 0 20 20 re f',
      '/ColorSpace<</Spot[/Separation/Ink/DeviceGray<</FunctionType 2/Domain[0 1]/N 1>>]>>',
    ),
  )
  expect(p.at(10, 90)).toBe(0x808080)
})
it('rounds both edges of an axis-aligned rule to pixels', async () => {
  const p = await read(pageFile('1.4 w 0 50 m 90 50 l S'))
  expect([p.at(10, 48), p.at(10, 49), p.at(10, 50), p.at(10, 51)]).toEqual([white, 0, 0, white])
})
it('rounds the mean of two samples in one pixel', async () => {
  const tiny = await read(pageFile('1 0 0 1 0 0 cm BI /W 2 /H 1 /CS /G /BPC 8 ID \0\xff EI'))
  expect(tiny.at(0, 99)).toBe(0x808080)
})
it('distinguishes substitute digits and letters at the same origin', async () => {
  const seen = new Set<string>()
  for (const c of '0123456789IlO') {
    const page = await read(
      pageFile(`BT /A 40 Tf 10 10 Td (${c}) Tj ET`, '/Font<</A<</BaseFont/Helvetica>>>>'),
    )
    expect(page.notes[0]?.count).toBe(1)
    seen.add(Buffer.from(page.data).toString('base64'))
    if (c === '0') expect(page.at(21, 76)).toBe(white)
  }
  expect(seen.size).toBe(13)
})

const type3 =
  '/Font<</A<</Type/Font/Subtype/Type3/FontMatrix[.001 0 0 .001 0 0]/FontBBox[0 0 600 700]/Encoding<</Differences[65 /A]>>/FirstChar 65/LastChar 65/Widths[600]/CharProcs<</A 5 0 R>>>>>>'
it('replays a Type 3 stencil with the current color and position', async () => {
  const p = await read(
    pageFile('BT /A 20 Tf 10 20 Td (A) Tj 0 0 1 rg (A) Tj ET', type3, [
      streamObject('', '600 0 0 0 600 700 d1 1 0 0 rg 0 0 400 700 re f'),
    ]),
  )
  expect([p.at(11, 75), p.at(20, 75), p.at(23, 75)]).toEqual([0, white, 255])
  expect(p.notes).toEqual([])
})
it('strokes a Type 3 stencil with the fill color, and a colored glyph with its own', async () => {
  const draw = (start: string) =>
    read(
      pageFile('0 0 1 rg 1 0 0 RG BT /A 20 Tf 10 20 Td (A) Tj ET', type3, [
        streamObject('', `${start} 200 w 0 350 m 600 350 l S`),
      ]),
    )
  expect((await draw('600 0 0 0 600 700 d1')).at(15, 73)).toBe(255)
  expect((await draw('600 0 d0')).at(15, 73)).toBe(0xff0000)
})
it('does not move for a character that a Type 3 font does not list', async () => {
  const p = await read(
    pageFile('BT /A 20 Tf 10 20 Td (  A) Tj ET', type3, [
      streamObject('', '600 0 0 0 600 700 d1 0 0 400 700 re f'),
    ]),
  )
  expect([p.at(9, 75), p.at(11, 75), p.at(20, 75)]).toEqual([white, 0, white])
})
it('replays an inline image in a Type 3 glyph', async () => {
  const p = await read(
    pageFile('BT /A 20 Tf 10 20 Td (AA) Tj ET', type3, [
      streamObject('', '600 0 d0 400 0 0 700 0 0 cm BI /W 1 /H 1 /CS /G /BPC 8 ID \x22 EI'),
    ]),
  )
  expect([p.at(11, 75), p.at(23, 75)]).toEqual([0x222222, 0x222222])
})
it('warns when a form value may be missing from the saved appearance', async () => {
  const p = await read(
    pageFile(
      '',
      '',
      [
        streamObject('/Subtype/Form/BBox[0 0 20 20]', '/Tx BMC EMC'),
        '<</Subtype/Widget/FT/Tx/Rect[0 0 20 20]/V(Alice)/AP<</N 5 0 R>>>>',
      ],
      '/Annots[6 0 R]',
    ),
  )
  expect(p.notes[0]?.kind).toMatch(/form value/)
  expect(p.notes[0]?.box).toEqual({ x: 0, y: 80, width: 20, height: 20 })
})
it('bounds long strings, recursive Type 3 text and huge glyphs', async () => {
  const inputs = [
    pageFile(`BT /A 10 Tf (${'A'.repeat(1000000)}) Tj ET`, fonts, boxes),
    pageFile('BT /A 20 Tf (A) Tj ET', type3, [streamObject('', '600 0 d0 BT /A 12 Tf (A) Tj ET')]),
    pageFile('BT /A 1000000000 Tf (A) Tj ET', fonts, boxes),
  ]
  for (const input of inputs) {
    try {
      expect((await read(input)).data.length).toBe(30000)
    } catch (e) {
      expect(e).toBeInstanceOf(ImageError)
    }
  }
})
it('bounds a composite with 25 copies of a 4000 point contour', async () => {
  const parts = [65535, 0, 0, 8, 8]
  for (let i = 0; i < 25; i++) parts.push(i === 24 ? 3 : 35, 2, 0, 0)
  const bytes = textFontFixture({
    square: [Array.from({ length: 4000 }, (_, i) => [i % 8, i % 7] as const)],
    composite: parts.flatMap((n) => [n >> 8, n & 255]),
  })
  new DataView(bytes.buffer).setUint16(tableOffset(bytes, 'maxp') + 6, 4000)
  await expect(
    read(
      pageFile('BT /A 16 Tf 10 20 Td (C) Tj ET', fonts, [
        streamObject('', Buffer.from(bytes).toString('latin1')),
      ]),
    ),
  ).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
})
it('finishes 500 seeded changes to a cached Type 3 program', async () => {
  let seed = 73829
  for (let j = 0; j < 500; j++) {
    const code = Array.from('600 0 d0 0 0 300 700 re f BI /W 1 /H 1 /CS /G /BPC 8 ID x EI')
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    code[seed % code.length] = String.fromCharCode(seed >>> 24)
    try {
      await read(
        pageFile('BT /A 16 Tf 10 20 Td (AA) Tj ET', type3, [streamObject('', code.join(''))]),
        { width: 8, limits: { maxWorkingBytes: 1 << 20 } },
      )
    } catch (e) {
      if (!(e instanceof ImageError)) throw e
    }
  }
})
it('rounds each side of a thin frame independently', async () => {
  const p = await read(pageFile('1.1 w 10.5 10 40 50 re S'))
  expect([p.at(10, 60), p.at(11, 60), p.at(30, 39), p.at(30, 40), p.at(30, 41)]).toEqual([
    0,
    white,
    0,
    0,
    white,
  ])
})
it('keeps a baseline on its pixel through a decimal transform', async () => {
  const p = await read(pageFile('BT /A 16 Tf 10 40.0000000000001 Td (A) Tj ET', fonts, boxes))
  expect(p.at(11, 59)).toBe(0)
})
it('divides the samples of a scan by their part in each pixel', async () => {
  const p = await read(
    pageFile('3 0 0 1 0 0 cm BI /W 5 /H 1 /CS /G /BPC 8 ID \0\x0a\x14\x1e\x28 EI'),
  )
  // Each pixel shows one sample and two thirds of the next: (0 + 10 * 2 / 3) / (5 / 3) = 4.
  expect([p.at(0, 99), p.at(1, 99), p.at(2, 99)]).toEqual([0x040404, 0x141414, 0x242424])
})
it('reports an uncertain character map even when an embedded glyph exists', async () => {
  const resource = `/Font<</A<</Subtype/Type0/BaseFont/Asia/Encoding/UniJIS-UTF16-H/DescendantFonts[<<${descriptor}>>]>>>>`
  const page = await read(pageFile('BT /A 16 Tf 10 20 Td <0002> Tj ET', resource, boxes))
  expect(page.notes[0]?.kind).toMatch(/mapping.*Asia/)
})
it('warns about a truncated two byte code even if the shorter code has a glyph', async () => {
  const resource = `/Font<</A<</Subtype/Type0/BaseFont/Asia/Encoding/Identity-H/DescendantFonts[<<${descriptor}>>]>>>>`
  const page = await read(pageFile('BT /A 16 Tf 10 20 Td <000202> Tj ET', resource, boxes))
  expect(page.notes[0]?.kind).toMatch(/mapping.*Asia/)
  expect(page.notes[0]?.count).toBe(1)
})
it('refuses a page where no visible character can be identified', async () => {
  await expect(
    read(
      pageFile(
        'BT /A 16 Tf 10 20 Td <0002> Tj ET',
        '/Font<</A<</Subtype/Type0/BaseFont/Asia/Encoding/Identity-H/DescendantFonts[<<>>]>>>>',
      ),
    ),
  ).rejects.toThrow(/character maps/)
})
it('charges CID width tables against the page working limit', async () => {
  const resource = `/Font<</A<</Subtype/Type0/BaseFont/V/Encoding/Identity-H/DescendantFonts[<</W[2 [600]]${descriptor}>>]>>>>`
  await expect(
    read(pageFile('BT /A 16 Tf 10 20 Td <0002> Tj ET', resource, boxes), {
      limits: { maxWorkingBytes: 100000 },
    }),
  ).rejects.toBeInstanceOf(ImageError)
})
it('divides the rows of a scan in the same way', async () => {
  const p = await read(
    pageFile('1 0 0 3 0 0 cm BI /W 1 /H 5 /CS /G /BPC 8 ID \0\x0a\x14\x1e\x28 EI'),
  )
  expect([p.at(0, 97), p.at(0, 98), p.at(0, 99)]).toEqual([0x040404, 0x141414, 0x242424])
})
it('counts array entries on each use of a Type 3 glyph', async () => {
  const input = pageFile(`BT /A 10 Tf (${'A'.repeat(101)}) Tj ET`, type3, [
    streamObject('', `600 0 d0 [${'0 '.repeat(40000)}] d0`),
  ])
  // One use passes with this limit, 101 uses do not.
  const limits = { maxPageSteps: 160_000_000 }
  await expect(read(input, { limits })).rejects.toThrow(/work limit.*maxPageSteps/)
})
async function fourInks() {
  return sharp({ create: { width: 8, height: 8, channels: 3, background: '#ffffff' } })
    .toColourspace('cmyk')
    .jpeg()
    .toBuffer()
}
function inkPage(bytes: Buffer, reverse = false) {
  return pdf(
    '2 0 0 1 0 0 cm /X Do',
    streamObject(
      '/Subtype/Image/Width 8/Height 8/ColorSpace/DeviceCMYK/BitsPerComponent 8/Filter/DCTDecode' +
        (reverse ? '/Decode[1 0 1 0 1 0 1 0]' : ''),
      bytes.toString('latin1'),
    ),
  )
}
it('applies Decode to the four CMYK or YCCK samples before mixing the inks', async () => {
  const bytes = await fourInks()
  expect(bytes.subarray(6, 11).toString()).toBe('Adobe')
  expect((await read(inkPage(bytes))).at(0, 0)).toBe(0)
  expect((await read(inkPage(bytes, true))).at(0, 0)).toBe(white)
  const masked = pdf(
    '2 0 0 1 0 0 cm /X Do',
    streamObject(
      '/Subtype/Image/Width 8/Height 8/ColorSpace/DeviceCMYK/BitsPerComponent 8/Filter/DCTDecode/SMask 6 0 R',
      bytes.toString('latin1'),
    ),
    '',
    [
      streamObject(
        '/Subtype/Image/Width 8/Height 8/ColorSpace/DeviceGray/BitsPerComponent 8',
        '\x80'.repeat(64),
      ),
    ],
  )
  expect((await read(masked, { width: 16 })).at(0, 0)).toBe(0x7f7f7f)
  // Mark the same four constant samples as YCCK. Poppler gives 35, 14, 15
  // and 25, 112, 69. Its interpolation can differ by one level.
  bytes[17] = 2
  for (const [reverse, expected] of [
    [false, [35, 14, 15]],
    [true, [25, 112, 69]],
  ] as const) {
    const page = await read(inkPage(bytes, reverse))
    expect(page.notes).toEqual([])
    for (let i = 0; i < 3; i++)
      expect(Math.abs(Number(page.data[i]) - Number(expected[i]))).toBeLessThanOrEqual(1)
  }
})
it('bounds 500 damaged four component JPEGs on a page', async () => {
  const bytes = await fourInks()
  let seed = 7381
  for (let i = 0; i < 500; i++) {
    const copy = Buffer.from(bytes)
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    copy[seed % copy.length] = seed >>> 24
    try {
      await read(inkPage(copy))
    } catch (e) {
      expect(e).toBeInstanceOf(ImageError)
    }
  }
})
it('includes the outside of a stroked substitute in one font note', async () => {
  const p = await read(
    pageFile('8 w BT /A 24 Tf 2 Tr 20 20 Td (O) Tj ET', '/Font<</A<</BaseFont/Helvetica>>>>'),
  )
  expect(p.notes[0]?.count).toBe(1)
  const box = p.notes[0]?.box
  if (!box) throw Error('Expected a font box')
  expect(box.x).toBeLessThan(20)
  expect(box.y + box.height).toBeGreaterThan(80)
})
it('warns when the viewer may rebuild a saved button appearance', async () => {
  const p = await read(
    pageFile(
      '',
      '',
      [
        streamObject('/Subtype/Form/BBox[0 0 20 20]', '0 0 20 20 re S'),
        '<</Subtype/Widget/FT/Btn/Rect[10 10 30 30]/AP<</N 5 0 R>>>>',
      ],
      '/Annots[6 0 R]',
      '/AcroForm<</NeedAppearances true>>',
    ),
  )
  expect(p.notes[0]?.kind).toMatch(/form value/)
})
it('uses the full dash cycle for a negative phase and warns about viewer differences', async () => {
  const p = await read(pageFile('2 w [20 0 0 10 10] -1 d 0 50 m 100 50 l S'))
  expect([p.at(0, 50), p.at(10, 50), p.at(25, 50)]).toEqual([white, 0, white])
  expect(p.notes[0]?.kind).toMatch(/negative phase/)
})

it('draws dense map contours with a bounded error in page pixels', async () => {
  const code = `%${' '.repeat(8 << 20)}\n10 10 m 20 10.1 l 40 10 l 80 10 l 80 90 l 10 90 l h f`
  const p = await read(pageFile(code))
  expect(p.notes[0]?.kind).toContain('Dense paths')
  expect([p.at(20, 20), p.at(81, 20)]).toEqual([0, white])
})

it('reduces a spot color JPEG and reads the opacity rows on their own grid', async () => {
  const bytes = await sharp({ create: { width: 16, height: 8, channels: 3, background: 'white' } })
    .toColourspace('b-w')
    .jpeg()
    .toBuffer()
  const base = '/Subtype/Image/Width 16/Height 8/BitsPerComponent 8'
  const tint =
    '/ColorSpace[/Separation/Black/DeviceGray<</FunctionType 2/Domain[0 1]/C0[1]/C1[0]/N 1>>]'
  const picture = streamObject(
    `${base + tint}/Filter/DCTDecode/SMask 6 0 R`,
    bytes.toString('latin1'),
  )
  const mask = streamObject(
    `${base}/ColorSpace/DeviceGray`,
    ('\xff'.repeat(8) + '\0'.repeat(8)).repeat(8),
  )
  const p = await read(pdf(undefined, picture, '', [mask]))
  expect([p.at(0, 0), p.at(1, 0)]).toEqual([0, white])
})

it('keeps good drawing around a damaged detail and names the missing part', async () => {
  const form = streamObject('/Subtype/Form/Group<</S/Transparency>>', '0 0 90 90 re f')
  const cases = [
    ['Form', '/X Do', '/XObject<</X 5 0 R>>', ''],
    ['Pattern', '/Pattern cs /P scn 30 30 10 10 re f', '/Pattern<</P<</PatternType 9>>>>', ''],
    ['Shading', '/S sh', '/Shading<</S<</ShadingType 2>>>>', ''],
    ['annotation', '', '', '/Annots[<</Subtype/Highlight/Rect[30 30 40 40]/QuadPoints[1]>>]'],
    ['font', 'BT /F 15 Tf (X) Tj ET', '/Font<</F<</Subtype/Type0/DescendantFonts[]>>>>', ''],
  ] as const
  for (const [label, code, res, attrs] of cases) {
    const p = await read(
      pageFile(
        `0 0 10 10 re f q 20 20 60 60 re W n ${code} Q 90 90 10 10 re f`,
        res,
        [form],
        attrs,
      ),
    )
    expect([p.at(4, 96), p.at(34, 66), p.at(96, 4)]).toEqual([0, white, 0])
    const note = p.notes.find((n) => n.kind.includes(label))
    expect(note?.box, label).toEqual(
      label === 'Pattern' || label === 'annotation'
        ? { x: 30, y: 60, width: 10, height: 10 }
        : { x: 20, y: 20, width: 60, height: 60 },
    )
    await expect(read(pageFile(code, res, [form], attrs))).rejects.toBeInstanceOf(ImageError)
  }
})

it('discards a partly drawn group and still enforces limits in a nested form', async () => {
  const input = (code: string) =>
    pageFile('0 0 10 10 re f /X Do /X Do', '/XObject<</X 5 0 R>>', [
      streamObject('/Subtype/Form/BBox[0 0 100 100]/Group<</S/Transparency>>', code),
    ])
  const p = await read(input('0 0 100 100 re f 0 cm'))
  expect(p.at(50, 50)).toBe(white)
  expect(p.notes[0]?.count).toBe(2)
  await expect(read(input('q '.repeat(1025)))).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
  const control = new AbortController()
  control.abort()
  await expect(read(input('Q'), { signal: control.signal })).rejects.toBe(control.signal.reason)
})

it('uses whole pixel origins for a font with a tall math box', async () => {
  const bytes = textFontFixture()
  new DataView(bytes.buffer).setInt16(tableOffset(bytes, 'head') + 42, 64)
  const page = await read(
    pageFile('BT /A 16 Tf 10.45 40 Td (A) Tj ET', fonts, [
      streamObject('', Buffer.from(bytes).toString('latin1')),
    ]),
  )
  expect(page.at(20, 59)).toBe(white)
})
it('aligns narrow filled table borders to the pixel grid', async () => {
  const p = await read(pageFile('10.1 30.4 80 1.4 re f 20.1 40 1.6 30 re f'))
  expect([p.at(12, 68), p.at(12, 69), p.at(21, 55)]).toEqual([0, 0, 0])
})

it('adds serifs to a substitute by name or by its font descriptor', async () => {
  const sample = async (label: string, flags: number) =>
    read(
      pageFile(
        'BT /F 70 Tf 12 24 Td (H) Tj ET',
        `/Font<</F<</BaseFont/${label}/Widths[720]/FirstChar 72/Encoding/WinAnsiEncoding/FontDescriptor<</Flags ${flags}>>>>>>`,
      ),
    )
  const times = await sample('Times-Roman', 32)
  expect((await sample('Unknown', 34)).data).toEqual(times.data)
  const sans = await sample('SansSerif', 32)
  expect(sans.at(22, 75)).toBe(white)
  expect(times.at(22, 75)).toBeLessThan(white)
  expect(times.notes[0]?.kind).toBe('Font Times-Roman replaced')
})

it('shares a diagonal mask sample between adjacent reduced pixels', async () => {
  const base = '/Subtype/Image/Width 5/Height 1/BitsPerComponent 8/ColorSpace/DeviceGray'
  const img = streamObject(`${base}/SMask 6 0 R`, '\0'.repeat(5))
  const mask = streamObject(base, '\0\0\xff\0\0')
  const p = await read(pdf(undefined, img, '', [mask]))
  expect([p.at(0, 0), p.at(1, 0)]).toEqual([0xcccccc, 0xcccccc])
})
it('lets the soft mask of a picture take the place of the current one', async () => {
  const base =
    '/Type/XObject/Subtype/Image/Width 1/Height 1/BitsPerComponent 8/ColorSpace/DeviceGray'
  const half = streamObject(
    '/Type/XObject/Subtype/Form/BBox[0 0 100 100]/Group<</S/Transparency/CS/DeviceGray>>',
    '.5 g 0 0 100 100 re f',
  )
  const file = pageFile(
    '/G gs q 40 0 0 40 0 50 cm /X Do Q q 40 0 0 40 50 50 cm /Y Do Q 0 0 40 40 re f',
    '/ExtGState<</G<</SMask<</S/Luminosity/G 8 0 R>>>>>>/XObject<</X 5 0 R/Y 7 0 R>>',
    [
      streamObject(`${base}/SMask 6 0 R`, '\0'),
      streamObject(base, '\x80'),
      streamObject(base, '\0'),
      half,
    ],
  )
  const p = await read(file)
  const levels = [p.at(20, 30), p.at(70, 30), p.at(20, 80)].map((color) => color & 255)
  // Each of the two masks lets half of the black through. Together they would leave 191.
  for (const level of levels) expect(Math.abs(level - 127)).toBeLessThan(3)
})
it('keeps a strip thinner than one alpha step from covering a whole row', async () => {
  const img = streamObject(
    '/Subtype/Image/Width 1/Height 1/BitsPerComponent 8/ColorSpace/DeviceGray',
    '\0',
  )
  expect((await read(pdf('2 0 0 .00001 0 0 cm /X Do', img))).at(0, 0)).toBe(white)
})

it('keeps subpixel slope coverage when adjustment is on for a map', async () => {
  const p = await read(
    pageFile(
      '/G gs .35 w 10 89.1 m 85 62.2 l S 10 60.2 m 80 60.2 l S',
      '/ExtGState<</G<</SA true>>>>',
    ),
  )
  let ink = 0
  for (let y = 0; y < 39; y++) ink += 255 - (p.at(41, y) & 255)
  // Poppler gives 119 levels in the sloping column and a full pixel on the rule.
  expect(ink).toBeGreaterThan(70)
  expect(ink).toBeLessThan(145)
  expect(p.at(41, 40)).toBe(0)
})
it('avoids a second round of snapping on the edges of a subpixel frame', async () => {
  const p = await read(pageFile('.5 w 10 10 50 50 re S'))
  expect([p.at(30, 39), p.at(30, 40)]).toEqual([0x7f7f7f, 0x7f7f7f])
})

it('reduces even a whole scan to one pixel within a row budget', async () => {
  const image = streamObject(
    '/Subtype/Image/Width 1600/Height 1000/ColorSpace/DeviceGray/BitsPerComponent 8',
    '\xff'.repeat(800000) + '\0'.repeat(800000),
  )
  const p = await read(pdf('1 0 0 1 0 0 cm /X Do', image), { limits: { maxWorkingBytes: 1 << 20 } })
  expect(p.at(0, 0)).toBe(0x808080)
})

it('reports a damaged picture at its own position and rejects it if it is the only mark', async () => {
  const img = streamObject(
    '/Subtype/Image/Width 5/Height 4/BitsPerComponent 8/ColorSpace/DeviceGray',
    '',
  )
  const draw = (code: string) =>
    read(pageFile(`${code} 35 0 0 20 30 10 cm /X Do`, '/XObject<</X 5 0 R>>', [img]))
  const p = await draw('0 0 5 5 re f')
  expect(p.notes[0]?.kind).toContain('Picture skipped')
  expect(p.notes[0]?.box).toEqual({ x: 30, y: 70, width: 35, height: 20 })
  await expect(draw('')).rejects.toBeInstanceOf(ImageError)
})

it('advances a full em when a CID font omits both W and DW', async () => {
  const resources = `/Font<</F<</Subtype/Type0/Encoding/Identity-H/DescendantFonts[<</Subtype/CIDFontType2${descriptor}>>]/ToUnicode 6 0 R>>>>`
  const input = pageFile('BT /F 20 Tf 10 50 Td <00020002> Tj ET', resources, [
    ...boxes,
    streamObject('', '1 beginbfchar <0002> <0041> endbfchar'),
  ])
  const page = await read(input)
  expect([page.at(25, 45), page.at(38, 45)]).toEqual([white, 0])
  const paper = await openPdfPages(input)
  expect((await paper.text(1)).lines[0]?.[0]?.[3]).toBe(40)
  paper.close()
})

it('knocks out overlapping transparent letters unless TK is false', async () => {
  for (const setting of ['', '/TK true', '/TK false']) {
    const page = await read(
      pageFile(
        '/G gs BT /A 20 Tf 10 50 Td (A) Tj 5 0 Td (A) Tj ET',
        `${fonts}/ExtGState<</G<</ca .5${setting}>>>>`,
        boxes,
      ),
    )
    const single = page.at(12, 45)
    expect(Math.abs((single & 255) - 127)).toBeLessThanOrEqual(1)
    expect(page.at(18, 45)).toBe(setting === '/TK false' ? 0x404040 : single)
  }
})

it('draws thousands of small clips on a large page', async () => {
  const clips = Array.from(
    { length: 3000 },
    (_, i) => `q ${(i % 60) * 30} ${Math.floor(i / 60) * 30} 10 10 re W n 0 0 1800 1500 re f Q`,
  )
  const page = await read(pageFile(clips.join(' '), '', [], '', '', '1800 1500'), { scale: 1 })
  expect([page.at(5, 1495), page.at(15, 1495), page.at(1775, 25)]).toEqual([0, white, 0])
})

it('releases painted paths and shapes outside the drawn part', async () => {
  // The lines of 40,000 large dots on the right take more than the limit if they stay.
  const dots = Array.from({ length: 40_000 }, (_, i) => {
    const place = `${1000 + (i % 200) * 5} ${Math.floor(i / 200) * 3}`
    return `${place} m ${place} l S`
  })
  const input = pageFile(`1 J 500 w ${dots.join(' ')} 0 0 20 20 re f`, '', [], '', '', '2000 600')
  const page = await read(input, { region: { x: 0, y: 580, width: 50, height: 20 }, scale: 1 })
  expect([page.at(5, 5), page.at(30, 5)]).toEqual([0, white])
})

it('says nothing about settings that only a printing press uses', async () => {
  const settings = '/ExtGState<</S<</BG 5 0 R/UCR 5 0 R/HT 5 0 R/TR 5 0 R>>>>'
  const code = [streamObject('/FunctionType 4/Domain[0 1]/Range[0 1]', '{}')]
  const page = await read(pageFile('/S gs 0 0 50 50 re f', settings, code))
  expect(page.notes.map((note) => note.kind)).toEqual(['Graphics setting /TR skipped'])
})

it('identifies pages drawn with fractional image placement', async () => {
  const doc = await openPdfPages(examples.curve)
  const page = await doc.draw(1, { width: 58 })
  expect((await pageInput(page).openSession({})).inspection.reader).toEqual({
    id: 'purejsimage/pdf-pages',
    version: '2',
  })
  doc.close()
})
