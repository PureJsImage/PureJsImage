import { describe, expect, it } from 'vitest'
import { ImageError } from '../src/errors.ts'
import { openPageFont } from '../src/pdf-pages/fonts/index.ts'
import { File } from '../src/readers/pdf/file.ts'
import type { Dict, Stream, Value } from '../src/readers/pdf/syntax.ts'
import { tableOffset, textFontFixture } from './text-font-fixture.ts'

const name = (name: string) => ({ name })
const dict = (data: Record<string, Value>): Dict => new Map(Object.entries(data))
const bytes = (s: string) => new TextEncoder().encode(s)
const stream = (data: Uint8Array | string, fields: Record<string, Value> = {}): Stream => ({
  dict: dict(fields),
  id: 1,
  gen: 0,
  start: 0,
  inline: typeof data === 'string' ? bytes(data) : data,
})
const open = (data: Record<string, Value>, fonts?: Record<string, Uint8Array>) =>
  openPageFont(
    new File(new Uint8Array()),
    dict({ BaseFont: name('Helvetica'), ...data }),
    fonts ? { fonts } : {},
  )
const simple = (data: Uint8Array, fields: Record<string, Value> = {}) =>
  open({ FontDescriptor: dict({ FontFile: stream(data) }), ...fields })
const cid = (
  data: Uint8Array,
  enc: Value = name('Identity-H'),
  fields: Record<string, Value> = {},
  extra: Record<string, Value> = {},
) =>
  open({
    Subtype: name('Type0'),
    Encoding: enc,
    DescendantFonts: [dict({ FontDescriptor: dict({ FontFile3: stream(data) }), ...fields })],
    ...extra,
  })
function cff(cid?: 0 | 3) {
  const font = textFontFixture({ cff: cid === undefined ? {} : { cid } })
  return font.subarray(tableOffset(font, 'CFF '))
}

// An original Type 1 fixture. The A draws two lines through a subroutine.
// B is a flex and C adds the acute to A.
function type1(lenIV: number, hex: boolean) {
  function encode(key: number, skip: number, code: number[]) {
    if (skip === -1) return code
    return [...Array<number>(skip).fill(17), ...code].map((v) => {
      const b = v ^ (key >>> 8)
      key = ((key + b) * 52845 + 22719) & 65535
      return b
    })
  }
  const chars = (prefix: string, ops: number[]) => {
    const data = encode(4330, lenIV, ops)
    return [...bytes(`${prefix} ${data.length} RD `), ...data, ...bytes(' ND\n')]
  }
  const start = [139, 248, 136, 13, 139, 139, 21]
  const flex = [...start, 139, 140, 12, 16]
  for (let i = 0; i < 7; i++) flex.push(149, 149, 21, 139, 141, 12, 16)
  flex.push(189, 209, 209, 142, 139, 12, 16, 12, 17, 12, 17, 12, 33, 14)
  const body = encode(55665, 4, [
    ...bytes(`/lenIV ${lenIV} def /Subrs 2 array `),
    ...chars('dup 0', [139, 239, 5, 239, 139, 5, 11]),
    ...chars('dup 1', [139, 149, 1, 11]),
    ...bytes('/CharStrings 4 dict begin '),
    ...chars('/A', [...start, 140, 140, 142, 12, 16, 12, 17, 10, 139, 10, 9, 14]),
    ...chars('/B', flex),
    ...chars('/acute', [...start, 159, 169, 5, 14]),
    ...chars('/C', [139, 248, 136, 13, 139, 159, 239, 204, 247, 86, 12, 6]),
    ...bytes('end closefile'),
  ])
  return Uint8Array.from([
    ...bytes(
      '%!PS\n/FontMatrix [.001 0 0 .001 0 0] def /Encoding 256 array dup 65 /B put def /Encoding StandardEncoding def currentfile eexec\n',
    ),
    ...(hex ? bytes(body.map((b) => b.toString(16).padStart(2, '0')).join('')) : body),
  ])
}

describe('PDF page fonts', () => {
  it.each([
    [-1, false],
    [0, true],
    [4, false],
    [2, true],
  ] as const)(
    'reads Type 1 lenIV %i, hex %s, flex, hint replacement and seac',
    async (skip, hex) => {
      const font = await simple(type1(skip, hex))
      const [a, b, c] = font.glyphs(bytes('ABC'))
      expect(a?.width).toBe(0.5)
      expect(a?.outline?.length).toBe(3)
      expect(b?.outline?.flags).toEqual(Uint8Array.of(1, 4, 4, 1, 4, 4, 3))
      expect(c?.outline?.x[4]).toBe(0.04)
      expect(c?.outline?.y[4]).toBe(0.13)
      expect(font.substitute).toBeUndefined()
    },
  )
  it('reads a CFF subset marked Type 1 and OpenType CFF', async () => {
    for (const data of [cff(), textFontFixture({ cff: {} })]) {
      const font = await simple(data, { Subtype: name('Type1') })
      const [a] = font.glyphs(bytes('A'))
      expect(a?.width).toBe(0.625)
      expect(a?.outline?.x[2]).toBe(0.5)
      expect(font.substitute).toBeUndefined()
    }
  })
  it.each([0, 3] as const)('selects local CFF subroutines with FDSelect %i', async (format) => {
    const font = await cid(cff(format))
    const [a, b] = font.glyphs(Uint8Array.of(0, 34, 0, 36))
    expect(a?.outline?.x[2]).toBe(0.5)
    expect(b?.outline?.x[2]).toBe(0.25)
    expect(font.substitute).toBeUndefined()
  })
  it('uses the PDF width and a shared outline for a repeated name or glyph number', async () => {
    const f = await simple(textFontFixture(), {
      FirstChar: 10,
      Widths: [500, 600],
      Encoding: dict({ Differences: [10, name('uni0041'), name('g2')] }),
    })
    const [a, b] = f.glyphs(Uint8Array.of(10, 11))
    expect(a).toMatchObject({ code: 10, bytes: 1, width: 0.5, text: 'A' })
    expect(b?.width).toBe(0.6)
    expect(a?.outline?.length).toBe(4)
    expect(b?.outline).toBe(a?.outline)
    expect(f.glyphs(Uint8Array.of(10))[0]?.outline).toBe(a?.outline)
  })
  it.each([
    [3, 0],
    [1, 0],
    [3, 1],
  ])('reads a symbolic (%i,%i) map', async (platform, id) => {
    const data = textFontFixture({ cmap: 4 })
    const at = tableOffset(data, 'cmap')
    const view = new DataView(data.buffer)
    view.setUint16(at + 4, platform)
    view.setUint16(at + 6, id)
    if (!id && platform === 3) {
      view.setUint16(at + 14, 48) // stale length in a Symbol subset
      view.setUint16(at + 28, 0xf046)
      view.setUint16(at + 36, 0xf041)
      view.setUint16(at + 42, 0x1000 - 63)
    }
    const f = await open({ FontDescriptor: dict({ FontFile2: stream(data), Flags: 4 }) })
    expect(f.glyphs(bytes('A'))[0]?.outline?.length).toBe(4)
    expect(f.substitute).toBeUndefined()
  })
  it('uses physical offsets when directory lengths and checksums are stale, with no cmap or OS/2', async () => {
    const data = textFontFixture()
    const view = new DataView(data.buffer)
    for (let at = 12; at < 12 + 16 * view.getUint16(4); at += 16) {
      const tag = String.fromCharCode(...data.subarray(at, at + 4))
      if (tag === 'OS/2' || tag === 'cmap') view.setUint32(at, 0)
      view.setUint32(at + 4, 42)
      view.setUint32(at + 12, 2)
    }
    const f = await simple(data)
    expect(f.glyphs(Uint8Array.of(2))[0]?.outline?.x[2]).toBe(0.5)
    expect(f.substitute).toBeUndefined()
  })
  it('uses the next physical glyph for an unordered loca table', async () => {
    const data = textFontFixture()
    const at = tableOffset(data, 'loca'),
      v = new DataView(data.buffer)
    const x = v.getUint16(at + 6),
      y = v.getUint16(at + 8)
    v.setUint16(at + 6, y)
    v.setUint16(at + 8, x)
    const f = await simple(data)
    expect(f.glyphs(bytes('BC')).map((g) => g.outline?.length)).toEqual([8, 3])
  })
  it('returns Type 3 procedures with the font resources and matrix', async () => {
    const p = stream('10 0 d0'),
      res = dict({})
    const f = await open({
      Subtype: name('Type3'),
      FontMatrix: [0.02, 0, 0, 0.02, 0, 0],
      FirstChar: 65,
      Widths: [10],
      CharProcs: dict({ star: p }),
      Encoding: dict({ Differences: [65, name('star')] }),
      Resources: res,
    })
    const [g] = f.glyphs(bytes('A'))
    expect(g?.procedure?.content).toBe(p)
    expect(g?.procedure?.resources).toBe(res)
    expect(g?.procedure?.matrix[0]).toBe(0.02)
    expect(g?.width).toBe(0.2)
    expect(g?.outline).toBeUndefined()
  })
  it('reads mixed code lengths, ranges, arrays, empty strings and surrogate pairs', async () => {
    const enc = stream(
      '2 begincodespacerange <00> <7f> <8000> <ffff> endcodespacerange 1 begincidrange <20> <21> 2 endcidrange 1 begincidchar <8000> 4 endcidchar',
    )
    const to = stream(
      '2 beginbfrange <20> <21> <0041> <8000> <8001> [<d83dde00> <>] endbfrange 1 beginbfchar <22> <00660069> endbfchar',
    )
    const f = await cid(
      textFontFixture(),
      enc,
      { W: [2, 3, 500, 4, [650]], DW: 800 },
      { ToUnicode: to },
    )
    const glyphs = f.glyphs(Uint8Array.of(32, 33, 128, 0))
    expect(glyphs.map((g) => [g.code, g.bytes, g.text, g.width])).toEqual([
      [32, 1, 'A', 0.5],
      [33, 1, 'B', 0.5],
      [32768, 2, '😀', 0.65],
    ])
    expect(f.substitute).toBeUndefined()
    expect(f.glyphs(bytes('"'))[0]?.text).toBe('fi')
    expect(f.substitute).toBe('Helvetica')
  })
  it('inherits a vertical map and reads both forms of W2 and CIDToGIDMap', async () => {
    const enc = stream('1 begincidchar <0005> 1 endcidchar', {
      UseCMap: stream('/Identity-V usecmap'),
    })
    const f = await cid(textFontFixture(), enc, {
      CIDToGIDMap: stream(Uint8Array.of(0, 0, 0, 2, 0, 3, 0, 4)),
      W2: [1, 1, -1200, 300, 700, 2, [-900, 250, 800]],
      DW: 600,
      DW2: [820, -1100],
    })
    expect(f.vertical).toBe(true)
    const g = f.glyphs(Uint8Array.of(0, 5, 0, 2, 0, 3))
    expect(g.map((v) => [v.width, v.origin, v.outline?.length])).toEqual([
      [-1.2, [0.3, 0.7], 4],
      [-0.9, [0.25, 0.8], 3],
      [-1.1, [0.3, 0.82], 8],
    ])
    expect(f.substitute).toBeUndefined()
  })
  it('reports omitted CMaps and damaged fonts', async () => {
    expect((await cid(textFontFixture(), name('Unknown-UTF16-H'))).substitute).toBe('Helvetica')
    expect((await simple(bytes('bad'))).substitute).toBe('Helvetica')
  })
  it.each([
    ['StandardEncoding', 39, '’'],
    ['MacRomanEncoding', 128, 'Ä'],
    ['WinAnsiEncoding', 128, '€'],
    ['MacExpertEncoding', 97, 'A'],
  ] as const)('reads %s', async (enc, code, text) => {
    const font = await open({ Encoding: name(enc) })
    expect(font.glyphs(Uint8Array.of(code))[0]?.text).toBe(text)
  })
  it('matches caller aliases and reports the built-in alphabet', async () => {
    const f = await open({ BaseFont: name('ABCDEF+ArialMT') }, { Helvetica: textFontFixture() })
    expect(f.glyphs(bytes('A'))[0]?.outline?.length).toBe(4)
    expect(f.substitute).toBeUndefined()
    for (const [label, width] of [
      ['Helvetica', 0.667],
      ['Times-BoldItalic', 0.667],
      ['Courier-Bold', 0.6],
      ['Symbol', 0.722],
      ['ZapfDingbats', 0.692],
    ] as const) {
      const font = await open({ BaseFont: name(label) })
      const [a] = font.glyphs(bytes('A'))
      expect(a?.width).toBe(width)
      expect(a?.outline?.length).toBeGreaterThan(0)
      expect(font.substitute).toBe(label)
    }
  })
  it('reads the advance from the Type 3 procedure if Widths is absent', async () => {
    const f = await open({
      Subtype: name('Type3'),
      CharProcs: dict({ A: stream('500 0 0 0 400 700 d1'), B: stream('750 0 d0') }),
    })
    expect(f.glyphs(bytes('AB')).map((g) => g.width)).toEqual([0.5, 0.75])
    expect(f.substitute).toBeUndefined()
  })
  it('uses one code space for four-byte codes without expanding a range', async () => {
    const enc = stream(
      '1 begincodespacerange <00000000> <ffffffff> endcodespacerange 1 begincidchar <ffffffff> 2 endcidchar',
    )
    const to = stream('1 beginbfrange <fffffff0> <ffffffff> <00f8> endbfrange')
    const f = await cid(textFontFixture(), enc, {}, { ToUnicode: to })
    expect(f.glyphs(Uint8Array.of(255, 255, 255, 255))[0]).toMatchObject({
      text: 'ć',
      bytes: 4,
      code: 4294967295,
    })
    expect(f.substitute).toBeUndefined()
    f.glyphs(Uint8Array.of(255))
    expect(f.substitute).toBeDefined()
  })
  it('bounds cycles in UseCMap and repeated CID width ranges', async () => {
    const cyclic = stream('1 begincidchar <01> 2 endcidchar')
    cyclic.dict.set('UseCMap', cyclic)
    await expect(cid(textFontFixture(), cyclic)).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
    await expect(
      cid(textFontFixture(), name('Identity-H'), { W: [0, 65535, 1, 0, 65535, 1, 0, 65535, 1] }),
    ).rejects.toBeInstanceOf(ImageError)
  })
  it('keeps an empty Unicode mapping and uses the printed glyph', async () => {
    const f = await simple(textFontFixture(), {
      ToUnicode: stream('1 beginbfchar <41> <> endbfchar'),
    })
    const [a] = f.glyphs(bytes('A'))
    expect(a?.text).toBeUndefined()
    expect(a?.outline?.length).toBe(4)
    expect(f.substitute).toBeUndefined()
  })
  it('uses supplied fonts by style, honors cancellation and keeps the visible weight and slant', async () => {
    const supplied = await open(
      { BaseFont: name('TimesNewRomanPS-BoldItalicMT') },
      { 'Times-BoldItalic': textFontFixture() },
    )
    expect(supplied.glyphs(bytes('A'))[0]?.outline?.length).toBe(4)
    expect(supplied.substitute).toBeUndefined()
    const xs = await Promise.all(
      ['Helvetica', 'Helvetica-Bold', 'Helvetica-Oblique'].map(async (label) => {
        const font = await open({ BaseFont: name(label), Widths: [300], FirstChar: 73 })
        const [g] = font.glyphs(bytes('I'))
        expect(g?.width).toBe(0.3)
        return g?.outline?.x
      }),
    )
    expect(xs[0]).not.toEqual(xs[1])
    expect(xs[0]).not.toEqual(xs[2])
    const signal = new AbortController()
    const font = await openPageFont(new File(new Uint8Array()), dict({}), { signal: signal.signal })
    signal.abort()
    expect(() => font.glyphs(bytes('A'))).toThrow()
  })
  it('keeps the Symbol and Zapf code assignments distinct from Latin', async () => {
    const symbol = await open({ BaseFont: name('Symbol') })
    const ding = await open({ BaseFont: name('ZapfDingbats') })
    expect(symbol.glyphs(bytes('DW')).map((g) => g.text)).toEqual(['Δ', 'Ω'])
    expect(ding.glyphs(bytes('3'))[0]?.text).toBe('✓')
  })
  it('bounds 2,000 seeded font changes and 500 changes to CMaps', async () => {
    let seed = 555
    const next = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
      return seed
    }
    const sources = [
      textFontFixture(),
      type1(4, false),
      cff(),
      cff(3),
      bytes('1 begincodespacerange <00> <ff> endcodespacerange 1 begincidchar <41> 2 endcidchar'),
    ]
    for (const [i, source] of sources.entries()) {
      for (let n = 0; n < 500; n++) {
        const copy = source.slice()
        const pos = next() % copy.length
        copy[pos] = (copy[pos] ?? 0) ^ (1 << (next() >>> 29))
        try {
          const f =
            i === 4
              ? await cid(textFontFixture(), stream(copy))
              : i === 3
                ? await cid(copy)
                : await simple(copy)
          const glyphs = f.glyphs(i === 3 ? Uint8Array.of(0, 34, 0, 36) : bytes('ABC'))
          if (!glyphs.length || glyphs.some((g) => !Number.isFinite(g.width)))
            throw Error('Invalid advance')
        } catch (e) {
          if (!(e instanceof ImageError)) throw e
        }
      }
    }
  }, 20_000)
})

it('reads glyph names for math and falls back to the font cmap when reading text', async () => {
  const math = await open({
    Encoding: dict({
      Differences: [65, name('equalx'), name('arrowright'), name('parenleftbigg')],
    }),
  })
  expect(math.glyphs(bytes('ABC')).map((g) => g.text)).toEqual(['=', '→', '('])
  const font = await openPageFont(
    new File(new Uint8Array()),
    dict({
      Encoding: name('Identity-H'),
      DescendantFonts: [
        dict({ DW: 500, FontDescriptor: dict({ FontFile2: stream(textFontFixture()) }) }),
      ],
      ToUnicode: stream('1 beginbfchar <0002> <12> endbfchar'),
    }),
    {},
    true,
  )
  expect(font.missingMap).toBe(true)
  expect(font.glyphs(Uint8Array.of(0, 2))[0]).toEqual({ code: 2, bytes: 2, width: 0.5, text: 'A' })
})

it('does not infer printed digits from private codes in an embedded subset', async () => {
  const font = await openPageFont(
    new File(new Uint8Array()),
    dict({
      BaseFont: name('ABCDEF+Example'),
      Subtype: name('TrueType'),
      Encoding: name('WinAnsiEncoding'),
      FontDescriptor: dict({ FontFile2: stream(textFontFixture()) }),
      ToUnicode: stream('1 beginbfchar <41> <0039> endbfchar'),
    }),
    {},
    true,
  )
  const [letter] = font.glyphs(bytes('A'))
  expect(letter?.text).toBe('9')
  expect(letter?.issue).toBeUndefined()
})
