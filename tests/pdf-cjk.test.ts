import { expect, it, vi } from 'vitest'
import { ImageError } from '../src/errors.ts'
import { openPdfPages } from '../src/pdf-pages/index.ts'
import { streamObject } from './helpers/pdf.ts'
import { pageFile } from './helpers/pdf-page.ts'
import { textFontFixture } from './text-font-fixture.ts'

function page(
  encoding: string,
  hex: string,
  ordering = '',
  options = '',
  objects: string[] = [],
  commands = '',
  descendant = '',
  label = 'Test',
) {
  return pageFile(
    `BT /F 10 Tf 10 80 Td <${hex}> Tj ${commands} ET`,
    `/Font<</F<</Type/Font/Subtype/Type0/BaseFont/${label}/Encoding ${encoding}/DescendantFonts[<</Subtype/CIDFontType2/CIDSystemInfo<</Registry(Adobe)/Ordering(${ordering})/Supplement 0>>${descendant}>>]${options}>>>>`,
    objects,
  )
}

async function read(...args: Parameters<typeof page>) {
  const doc = await openPdfPages(page(...args))
  try {
    return await doc.text(1)
  } finally {
    doc.close()
  }
}

it.each([
  ['Japan1', '0cd40e8a07a0', '日本語'],
  ['Korea1', '0ce004b409af2475', '한국어갂'],
  ['GB1', '11cf0753', '中国'],
  ['CNS1', '107d1744', '臺灣'],
  ['KR', '00dd00de', '가각'],
])('reads %s CIDs without ToUnicode', async (ordering, hex, text) => {
  const result = await read('/Identity-H', hex, ordering)
  expect(result.lines.flat().map((w) => w[0])).toEqual([text])
  expect(result.notes).toEqual([])
})

it('keeps the small plus and minus signs in the GB1 collection', async () => {
  const result = await read('/Identity-H', '2742001227430013', 'GB1')
  expect(result.lines.flat().map((w) => w[0])).toEqual(['﹢1﹣2'])
  expect(result.notes.join()).not.toContain('Unknown letter')
})

it('keeps explicit ToUnicode and reports unknown CIDs', async () => {
  const result = await read('/Identity-H', '0cd4', 'Japan1', '/ToUnicode 5 0 R', [
    streamObject('', '1 beginbfchar <0cd4> <0041> endbfchar'),
  ])
  expect(result.lines.flat()[0]?.[0]).toBe('A')
  for (const ordering of ['Identity', 'Unknown', 'Japan1']) {
    const unknown = await read('/Identity-H', 'ffff', ordering)
    expect(unknown.lines.flat()[0]?.[0]).toBe('�')
    expect(unknown.notes.join()).toContain('ToUnicode')
  }
})

it.each([
  ['H', '467c4b5c', '日本'],
  ['EUC-H', '41c6fccbdc8eb142', 'A日本ｱB'],
  ['90ms-RKSJ-H', '4193fa967bb142', 'A日本ｱB'],
  ['90msp-RKSJ-H', '4193fa', 'A日'],
  ['90pv-RKSJ-H', '4193fa', 'A日'],
  ['UniJIS-UCS2-HW-H', '004165e5', 'A日'],
  ['UniJIS-UTF8-H', '41e697a5', 'A日'],
  ['UniJIS-UTF16-H', 'd840dc0065e5', '𠀀日'],
  ['UniKS-UTF32-H', '000000410000d55c', 'A한'],
  ['UniAKR-UTF16-H', 'ac00ac01', '가각'],
  ['KSC-EUC-H', '41c7d1b1db', 'A한글'],
  ['KSCms-UHC-H', '418141c7d1', 'A갂한'],
  ...['GB-EUC', 'GBK-EUC', 'GBKp-EUC', 'GBK2K'].map((n) => [`${n}-H`, '41d6d0cec4', 'A中文']),
  ['GBK2K-H', '419532823642', 'A𠀀B'],
  ...['B5pc', 'ETen-B5', 'ETenms-B5', 'HKscs-B5'].map((n) => [`${n}-H`, '41a4a4a4e5', 'A中文']),
])('reads %s with mixed code lengths', async (n, hex, text) => {
  const result = await read(`/${n}`, hex)
  expect(result.lines.flat().map((w) => w[0])).toEqual([text])
})
it('inherits a predefined map and applies local CID overrides', async () => {
  const result = await read('5 0 R', '4193fa', 'Japan1', '', [
    streamObject('', '/90ms-RKSJ-H usecmap 1 begincidchar <41> 3722 endcidchar'),
  ])
  expect(result.lines.flat()[0]?.[0]).toBe('本日')
})
it('keeps punctuation and mixed Latin between gaps, with the right column first', async () => {
  const result = await read(
    '/UniJIS-UTF16-V',
    '65e530020041',
    '',
    '',
    [],
    '50 0 Td <672c> Tj 0 -25 Td <0042> Tj',
  )
  expect(result.lines).toEqual([
    [
      ['本', 55, 20, 10, 10],
      ['B', 55, 45, 10, 10],
    ],
    [['日。A', 5, 20, 10, 30]],
  ])
})

it('names the font to supply for a box and keeps the PDF widths', async () => {
  const doc = await openPdfPages(
    page('/90ms-RKSJ-H', '4193fa', '', '', [], '', '/W[264[500]3284[800]]'),
  )
  try {
    expect((await doc.text(1)).lines.flat()).toEqual([['A日', 10, 12, 13, 10]])
    expect((await doc.draw(1)).notes.map((n) => n.kind).join()).toContain(
      'Noto Sans CJK JP for Test through fonts',
    )
  } finally {
    doc.close()
  }
})

it('keeps the embedded font cmap for Adobe Identity', async () => {
  const font = Buffer.from(textFontFixture()).toString('latin1')
  const result = await read(
    '/Identity-H',
    '0002',
    'Identity',
    '',
    [streamObject('', font)],
    '',
    '/FontDescriptor<</FontFile2 5 0 R>>',
  )
  expect(result.lines.flat()[0]?.[0]).toBe('A')
})

it('bounds 512 seeded changes to names, CIDSystemInfo and font files', async () => {
  let seed = 2341
  function random() {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0
    return seed
  }
  function damage(s: string) {
    const at = random() % s.length
    return s.slice(0, at) + String.fromCharCode(33 + (random() % 94)) + s.slice(at + 1)
  }
  const font = Buffer.from(textFontFixture({ cff: { cid: 3 } })).toString('latin1')
  for (let i = 0; i < 512; i++) {
    const input = page(
      `/${damage(i % 2 ? '90ms-RKSJ-H' : 'UniGB-UTF16-V')}`,
      '0041',
      damage('Japan1'),
      '',
      [streamObject('', damage(font))],
      '',
      '/FontDescriptor<</FontFile3 5 0 R>>',
    )
    try {
      const doc = await openPdfPages(input)
      try {
        await doc.draw(1)
      } finally {
        doc.close()
      }
    } catch (error) {
      expect(error).toBeInstanceOf(ImageError)
    }
  }
}, 20_000)

it('warns about strokes that can depend on TrueType instructions', async () => {
  const bytes = page(
    '/Identity-H',
    '0002',
    'Identity',
    '',
    [streamObject('', Buffer.from(textFontFixture()).toString('latin1'))],
    '',
    '/FontDescriptor<</FontFile2 5 0 R>>',
    'DFKaiShu',
  )
  const doc = await openPdfPages(bytes)
  try {
    expect((await doc.draw(1)).notes[0]?.kind).toContain('TrueType instructions')
  } finally {
    doc.close()
  }
})

it('uses the vertical bracket CIDs and advances from W2', async () => {
  const parsed = await read('/Identity-V', '1edb1ee71ee81edc', 'Japan1')
  expect(parsed.lines.flat()[0]?.[0]).toBe('︵﹁﹂︶')
  const custom = await read(
    '/UniJIS-UCS2-V',
    'ff08ff09',
    '',
    '',
    [],
    '',
    '/W2[7899 7900 -1200 300 880]',
  )
  expect(custom.lines.flat()).toEqual([['（）', 7, 20, 10, 22]])
})
it('reports a conflict between a Unicode CMap and ToUnicode', async () => {
  const result = await read('/UniGB-UCS2-H', '4e2d', 'GB1', '/ToUnicode 5 0 R', [
    streamObject('', '1 beginbfchar <4e2d> <0041> endbfchar'),
  ])
  expect(result.lines.flat()[0]?.[0]).toBe('A')
  expect(result.notes.join()).toContain('Check the character map')
})

it('distinguishes proportional, half width and Unicode variants for PDF advances', async () => {
  for (const [name, hex, cid] of [
    ['UniJIS-UCS2-H', '007c', 93],
    ['UniJIS-UTF16-H', '007c', 99],
    ['UniJIS-UCS2-HW-H', '0041', 264],
    ['90msp-RKSJ-H', '41', 34],
    ['UniGB-UCS2-H', '3127', 734],
    ['UniGB-UTF16-H', '3127', 737],
  ] as const) {
    const result = await read(`/${name}`, hex, '', '', [], '', `/W[${cid}[600]]`)
    expect(result.lines.flat()[0]?.[3], name).toBe(6)
  }
})
it('warns if the named map and font use different collections', async () => {
  const result = await read('/UniGB-UCS2-H', '4e2d', 'CNS1')
  expect(result.lines.flat()[0]?.[0]).toBe('中')
  expect(result.notes.join()).toContain('Check the character map')
})

it('reads the name of a font in the encoding of its language', async () => {
  const name = '#82#6C#82#72#83#53#83#56#83#62#83#4E'
  const doc = await openPdfPages(page('/90ms-RKSJ-H', '93fa', 'Japan1', '', [], '', '', name))
  try {
    expect((await doc.draw(1)).notes[0]?.kind).toBe(
      'Supply Noto Sans CJK JP for MSゴシック through fonts.',
    )
  } finally {
    doc.close()
  }
})

it.each([
  ['SimSun', 'GB1', 'Serif', 'SC'],
  ['SimHei', 'GB1', 'Sans', 'SC'],
  ['Batang', 'Korea1', 'Serif', 'KR'],
  ['Dotum', 'Korea1', 'Sans', 'KR'],
])('asks for the right kind of replacement for %s', async (label, ordering, style, language) => {
  const doc = await openPdfPages(
    page('/Identity-H', '0753', ordering, '', [], '', '/FontDescriptor<</Flags 6>>', label),
  )
  try {
    const kinds = (await doc.draw(1)).notes.map((note) => note.kind)
    expect(kinds).toContain(`Supply Noto ${style} CJK ${language} for ${label} through fonts.`)
  } finally {
    doc.close()
  }
})

it('reads yen and won in legacy prices and keeps Unicode backslashes', async () => {
  for (const [name, hex, price] of [
    ['90ms-RKSJ', '5c313030', '¥100'],
    ['90msp-RKSJ', '5c313030', '¥100'],
    ['EUC', '5c313030', '¥100'],
    ['KSC-EUC', '5c313030', '₩100'],
    ['KSCms-UHC-HW', '5c313030', '₩100'],
    ['KSCms-UHC', '5c313030', '\\100'],
    ['UniJIS-UTF16', '005c003100300030', '\\100'],
  ] as const) {
    const result = await read(`/${name}-H`, hex)
    expect(result.lines.flat()[0]?.[0], name).toBe(price)
  }
})

it('turns marks in vertical text that is drawn with another font', async () => {
  // Every glyph is a bar on the left of its square, close to the bottom.
  const bar = (character: string) => ({
    name: character,
    height: 1,
    outline: {
      x: Float64Array.of(0, 0, 0.6, 0.6),
      y: Float64Array.of(0, 0.1, 0.1, 0),
      flags: Uint8Array.of(1, 1, 1, 3),
      length: 4,
    },
  })
  async function ink(encoding: string, hex: string, forms = '', ordering = 'Japan1') {
    const asked: string[] = []
    const doc = await openPdfPages(page(encoding, hex, ordering), {
      fonts: () => (letter) => {
        asked.push(letter)
        return /[︐-﹈]/u.test(letter) && !forms.includes(letter) ? undefined : bar(letter)
      },
    })
    try {
      const { dataset, width } = await doc.draw(1, { scale: 1 })
      const xs = new Set<number>(),
        ys = new Set<number>()
      for await (const part of dataset.readPlane({ displayAxes: ['x', 'y'], fixedIndices: [] }))
        for (let i = 0; i < part.data.length; i += 3)
          if (Number(part.data[i]) < 128) {
            xs.add((i / 3) % width)
            ys.add(part.y + Math.floor(i / 3 / width))
          }
      return { x: Math.min(...xs), wide: xs.size > ys.size, asked }
    } finally {
      doc.close()
    }
  }
  // The wave dash is mirrored too, so its bar is on the other side.
  const wave = await ink('/UniJIS-UTF16-V', '301c')
  const dash = await ink('/UniJIS-UTF16-V', '2014')
  expect(wave.wide).toBe(false)
  expect(dash).toMatchObject({ wide: false, asked: ['︱', '—'] })
  expect(wave.x).toBeGreaterThan(dash.x)
  // A font with the vertical form needs no turn, and other letters keep their direction.
  expect(await ink('/UniJIS-UTF16-V', '2014', '︱')).toMatchObject({ wide: true, asked: ['︱'] })
  expect((await ink('/UniJIS-UTF16-V', '3042')).wide).toBe(true)
  expect((await ink('/UniJIS-UTF16-H', '301c')).wide).toBe(true)
  // A comma moves to the top right in Japan and stays in the middle in Taiwan.
  expect((await ink('/UniJIS-UTF16-V', 'ff0c')).asked[0]).toBe('︐')
  expect((await ink('/UniCNS-UTF16-V', 'ff0c', '', 'CNS1')).asked).toEqual(['，'])
  // These codes name the glyph itself, once for each direction.
  expect((await ink('/Identity-V', '0299')).wide).toBe(true)
  expect((await ink('/Identity-V', '1ed6')).wide).toBe(false)
})

it('names TextDecoder for a collection and reads it when the host adds the class', async () => {
  // A fresh copy of the reader has no tables from the tests above.
  vi.resetModules()
  const fresh = await import('../src/pdf-pages/index.ts')
  const letters = async (...args: Parameters<typeof page>) =>
    (await (await fresh.openPdfPages(page(...args))).text(1)).lines.flat()[0]?.[0]
  const japanese = () => letters('/Identity-H', '0cd4', 'Japan1')
  vi.stubGlobal('TextDecoder', undefined)
  try {
    await expect(japanese()).rejects.toMatchObject({ details: { missing: 'TextDecoder' } })
    const map = streamObject('', '1 beginbfchar <0cd4> <0041> endbfchar')
    expect(await letters('/Identity-H', '0cd4', 'Japan1', '/ToUnicode 5 0 R', [map])).toBe('A')
  } finally {
    vi.unstubAllGlobals()
  }
  expect(await japanese()).toBe('日')
})
