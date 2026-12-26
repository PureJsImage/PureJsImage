import { expect, it } from 'vitest'
import { ImageError } from '../src/errors.ts'
import { openPdfPages } from '../src/pdf-pages/index.ts'
import { streamObject } from './helpers/pdf.ts'
import { annotation, samples, saved, widget } from './helpers/pdf-annotations.ts'
import { pageFile } from './helpers/pdf-page.ts'

async function read(input: Uint8Array) {
  const paper = await openPdfPages(input)
  const drawing = await paper.draw(1)
  const text = await paper.text(1)
  paper.close()
  const pixels = new Uint8Array(30000)
  for await (const band of drawing.dataset.readPlane({
    displayAxes: ['x', 'y'],
    fixedIndices: [],
  })) {
    pixels.set(band.data, band.y * 300)
    band.release?.()
  }
  function at(x: number, y: number) {
    const i = 3 * (y * 100 + x)
    return (Number(pixels[i]) << 16) | (Number(pixels[i + 1]) << 8) | Number(pixels[i + 2])
  }
  return {
    pixels,
    at,
    words: text.lines.flat().map((w) => w[0]),
    lines: text.lines,
    notes: drawing.notes,
  }
}
const white = 0xffffff,
  red = 0xff0000,
  green = 0x00ff00
it('uses the field font, alignment, colors and automatic size for words and ink', async () => {
  const right = await read(samples.single)
  expect(right.lines[0]?.[0]).toEqual(['Alice', 64, 46, 22, 10])
  expect([right.at(10, 50), right.at(13, 50)]).toEqual([red, 0xffff00])
  const center = await read(samples.auto)
  expect(center.lines[0]?.[0]).toEqual(['Hello', 27, 42, 46, 18])
  expect(center.pixels.some((v, i) => v === 0 && i % 3 === 0 && center.pixels[i + 2] === 255)).toBe(
    true,
  )
  expect((await read(samples.multi)).lines.map((row) => row.map((w) => w[0]))).toEqual([
    ['One', 'two', 'three'],
    ['four'],
    ['Five'],
  ])
  expect((await read(samples.comb)).lines[0]?.[0]).toEqual(['1234', 17, 46, 66, 10])
  expect((await read(widget('/FT/Tx/MaxLen 2/V(Too)'))).words).toEqual(['To'])
})
it('reads a UTF-16 value and DA through two parents and groups the field notes', async () => {
  const p = await read(
    pageFile(
      '',
      '',
      [
        '<</FT/Tx/V<feff00430061006600e9>/DA(/Cour 10 Tf 0 g)>>',
        '<</Parent 5 0 R/Q 2>>',
        '<</Subtype/Widget/Parent 6 0 R/Rect[10 70 90 90]>>',
        '<</Subtype/Widget/Parent 6 0 R/Rect[10 10 90 30]/V(Tea)>>',
      ],
      '/Annots[7 0 R 8 0 R]',
    ),
  )
  expect(p.words).toEqual(['Café', 'Tea'])
  expect(p.lines[0]?.[0]?.[1]).toBe(64)
  expect(p.notes.find((n) => n.kind.includes('Drawn from'))).toMatchObject({
    count: 2,
    box: { x: 10, y: 10, width: 80, height: 80 },
  })
})
it('keeps matching saved artwork and reports which version won when text differs', async () => {
  const same = await read(samples.matching)
  expect(same.at(15, 42)).toBe(red)
  expect(same.words).toEqual(['Old'])
  expect(same.notes.some((n) => n.kind.includes('form value'))).toBe(false)
  const updated = await read(samples.stale)
  expect(updated.at(15, 42)).toBe(white)
  expect(updated.words).toEqual(['New'])
  expect(updated.notes.find((n) => n.kind.includes('Drew the value'))?.box).toEqual({
    x: 10,
    y: 40,
    width: 80,
    height: 20,
  })
  expect(updated.notes.find((n) => n.kind.includes('Helvetica'))?.count).toBe(3)
  const kept = await read(saved('New', false))
  expect(kept.words).toEqual(['Old'])
  expect(kept.notes.some((n) => n.kind.includes('Drew the saved appearance'))).toBe(true)
})
it('shows only dots for passwords even with a saved value', async () => {
  for (const input of [samples.password, saved('Test', false, 8192)]) {
    const p = await read(input)
    expect(p.words).toEqual(['••••'])
    expect(p.pixels.some((v) => v < 255)).toBe(true)
  }
})
it('selects the display label, shows the list from TI and centers a push caption', async () => {
  expect((await read(samples.combo)).words).toEqual(['Blue'])
  const p = await read(samples.list)
  expect(p.words).toEqual(['Green', 'Blue', 'Cyan', 'Black'])
  expect([p.at(80, 48), p.at(80, 59)]).toEqual([0, white])
  expect((await read(samples.push)).lines[0]?.[0]).toEqual(['Go', 43, 46, 14, 10])
})
it('draws check and radio signs, follows AS and handles conflicting button states', async () => {
  expect((await read(samples.radio)).at(50, 50)).toBe(0)
  expect((await read(samples.check)).at(48, 52)).toBeLessThan(white)
  for (const c of ['4', '8', 'l', 'n', 'H', 'u']) {
    const p = await read(widget(`/FT/Btn/AS/Yes/MK<</CA(${c})>>`))
    expect(
      p.pixels.some((v) => v < 255),
      c,
    ).toBe(true)
  }
  const off = await read(widget('/FT/Btn/AS/Off/MK<</CA(l)>>'))
  expect(off.pixels.every((v) => v === 255)).toBe(true)
  const button = await read(
    widget('/FT/Btn/V/Yes/AS/Off/MK<</CA(l)>>/AP<</N<</Yes 6 0 R/Off 6 0 R>>>>', [
      streamObject('/BBox[0 0 1 1]', ''),
    ]),
  )
  expect(button.at(50, 50)).toBe(0)
  expect(button.notes.some((n) => n.kind.includes('differs'))).toBe(true)
})
it('draws and reads plain and rich FreeText, comments and small signs', async () => {
  const free = await read(samples.free)
  expect(free.words).toEqual(['Blue', 'note'])
  expect(free.lines[0]?.[0]?.[1]).toBe(48)
  const rich = await read(samples.rich)
  expect(rich.words).toEqual(['New', '&', 'red'])
  expect(rich.lines[0]?.[0]?.[1]).toBe(27)
  // Codes become letters once. Text that looks like a tag stays text.
  const codes = await read(
    annotation(
      'FreeText/DA(/F 6 Tf 0 g)/RC(<body><p>a &lt;b&gt; 1 < 2&#13;&#x41;&amp;lt; &constructor;<br/>end</p></body>)',
    ),
  )
  expect(codes.lines.map((line) => line.map(([word]) => word))).toEqual([
    ['a', '<b>', '1', '<', '2'],
    ['A&lt;', '&constructor;'],
    ['end'],
  ])
  const note = await read(samples.text)
  expect(note.lines).toEqual([
    [
      ['Check', 10, 20, 80, 60],
      ['this', 10, 20, 80, 60],
    ],
  ])
  expect(note.at(14, 23)).toBe(0xffff00)
  const stamp = await read(samples.stamp)
  expect(stamp.words).toEqual(['Approved'])
  expect(stamp.at(14, 23)).toBe(red)
})
it('draws both quad orders, multiplies highlights and positions text marks', async () => {
  expect((await read(samples.highlight)).at(30, 55)).toBe(0x404020)
  for (const [name, y] of [
    ['underline', 62],
    ['strike', 57],
    ['squiggle', 64],
  ] as const) {
    const p = await read(samples[name])
    expect(p.at(30, y), name).toBeLessThan(white)
    expect(p.at(30, 52)).toBe(white)
  }
})
it('draws interiors, line endings, ink strokes and dashed link borders', async () => {
  const square = await read(samples.square),
    circle = await read(samples.circle)
  expect([square.at(10, 40), square.at(15, 25), circle.at(15, 25), circle.at(50, 50)]).toEqual([
    red,
    green,
    white,
    green,
  ])
  expect((await read(samples.polygon)).at(50, 50)).toBe(green)
  const poly = await read(samples.polyline)
  expect([poly.at(50, 30), poly.at(50, 50)]).toEqual([red, white])
  const line = await read(samples.line)
  expect([line.at(20, 53), line.at(70, 51), line.at(40, 50)]).toEqual([green, green, red])
  const ink = await read(samples.ink)
  expect([ink.at(40, 70), ink.at(40, 40), ink.at(40, 55)]).toEqual([red, red, white])
  const link = await read(samples.link)
  expect([link.at(12, 79), link.at(15, 79)]).toEqual([red, white])
})
it('skips hidden and NoView fields and preserves Print on screen', async () => {
  for (const flags of [0, 2, 4, 32, 36]) {
    const p = await read(
      pageFile('', '', [], `/Annots[<</Subtype/Widget/FT/Tx/V(See)/Rect[5 10 90 40]/F ${flags}>>]`),
    )
    expect(p.words).toEqual(flags & 34 ? [] : ['See'])
    expect(p.pixels.some((v) => v < 255)).toBe(!(flags & 34))
  }
})
it('keeps later fields after a cyclic parent and a damaged appearance', async () => {
  const p = await read(
    pageFile(
      '',
      '',
      [
        '<</Subtype/Widget/Rect[20 20 40 40]/Parent 5 0 R>>',
        '<</Subtype/Text/Rect[40 40 60 60]/AP<</N 7 0 R>>>>',
        streamObject('/BBox[0 0 1 1]', '0 0 1 1 re f 0 cm'),
        '<</Subtype/Widget/FT/Tx/Rect[10 70 90 90]/V(OK)>>',
      ],
      '/Annots[5 0 R 6 0 R 8 0 R]',
    ),
  )
  expect(p.words).toEqual(['OK'])
  expect(p.at(50, 50)).toBe(white)
  expect(p.notes.find((n) => n.kind.includes('Damaged annotation'))?.count).toBe(2)
  expect((await read(annotation('Sound'))).notes[0]?.kind).toContain('skipped')
})
it('uses the value after a damaged appearance', async () => {
  const p = await read(
    widget('/FT/Tx/V(Safe)/AP<</N 6 0 R>>', [
      streamObject('/BBox[0 0 80 20]', '1 0 0 rg 0 0 80 20 re f 0 cm'),
    ]),
  )
  expect(p.words).toEqual(['Safe'])
  expect(p.at(15, 42)).toBe(white)
  expect(p.notes.some((n) => n.kind.includes('Damaged saved'))).toBe(true)
})
it('keeps both selected labels when a list has duplicate exports', async () => {
  const p = await read(
    widget(
      '/FT/Ch/Ff 2097152/Opt[[(a)(Apple)][(a)(Apricot)][(b)(Blue)]]/I[1 2]/V[(a)(b)]',
      [],
      true,
      '10 30 90 70',
    ),
  )
  expect(p.words).toEqual(['Apple', 'Apricot', 'Blue'])
  expect([p.at(80, 38), p.at(80, 48), p.at(80, 59)]).toEqual([white, 0, 0])
})
it('charges generated letters to the page working limit', async () => {
  const doc = await openPdfPages(widget(`/FT/Tx/V(${'A'.repeat(4000)})`))
  for (const fn of [doc.draw, doc.text])
    await expect(fn(1, { limits: { maxWorkingBytes: 200000 } })).rejects.toMatchObject({
      code: 'LIMIT_EXCEEDED',
    })
  doc.close()
})
it('bounds 1,024 damaged fields and annotations plus 512 damaged DA strings', async () => {
  let seed = 27646
  function pick(n: number) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return Math.floor((seed / 4294967296) * n)
  }
  const kinds = [
    'Widget/FT/Tx/V(Hello)/DA(/F 9 Tf 0 g)',
    'Widget/FT/Ch/Opt[(A)(B)]/I[1]',
    'Widget/FT/Btn/AS/On',
    'FreeText/Contents(Text)/DA(/F 8 Tf)',
    'Line/L[20 40 60 40]',
    'Ink/InkList[[20 30 40 50]]',
    'Highlight/QuadPoints[10 20 60 20 60 30 10 30]',
    'Square/BS<</W 1>>',
  ]
  for (let i = 0; i < 1536; i++) {
    const da = i >= 1024
    const source = da ? '/F 10 Tf 0 1 0 rg' : (kinds[i % kinds.length] ?? '')
    const pos = pick(source.length)
    const corrupted =
      source.slice(0, pos) +
      String.fromCharCode((source.charCodeAt(pos) + 1 + pick(255)) % 256) +
      source.slice(pos + 1)
    const body = da
      ? `Widget/FT/Tx/V(Hi)/DA<${Buffer.from(corrupted, 'latin1').toString('hex')}>`
      : corrupted
    try {
      await read(annotation(body, '0 0 2 2 re f'))
    } catch (error) {
      expect(error).toBeInstanceOf(ImageError)
    }
  }
}, 20_000)
