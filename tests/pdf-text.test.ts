import { expect, it } from 'vitest'
import { ImageError } from '../src/errors.ts'
import { openPdfPages } from '../src/pdf-pages/index.ts'
import { streamObject } from './helpers/pdf.ts'
import { pageFile } from './helpers/pdf-page.ts'

const font = '/Font<</F<</Subtype/Type1/BaseFont/Courier>>>>'
const show = (text: string, x = 10, y = 80) => `BT /F 10 Tf ${x} ${y} Td (${text}) Tj ET`
async function read(
  code: string,
  resources = font,
  extra: string[] = [],
  attrs = '',
  catalog = '',
) {
  const doc = await openPdfPages(pageFile(code, resources, extra, attrs, catalog))
  try {
    return await doc.text(1)
  } finally {
    doc.close()
  }
}
type Page = Awaited<ReturnType<typeof read>>
const strings = (page: Page) => page.lines.map((line) => line.map((w) => w[0]).join(' '))

it('reads complete hex pairs, spaces and a last half byte in the same word', async () => {
  const page = await read('BT /F 10 Tf 10 80 Td [<4142> <4 3 44> <5>] TJ ET')
  expect(strings(page)).toEqual(['ABCDP'])
})

it('maps a phrase to the scaled drawing, including a crop across two lines', async () => {
  const paper = await openPdfPages(
    pageFile('BT /F 10 Tf 10 80 Td [(Figure) -260 (3)] TJ 0 -14 Td (shows this) Tj ET', font),
  )
  const full = await paper.text(1, { width: 200 })
  expect(strings(full)).toEqual(['Figure 3', 'shows this'])
  expect(JSON.parse(JSON.stringify(full))).toEqual(full)
  expect(full).toEqual(await paper.text(1, { height: 200 }))
  const region = { x: 20, y: 20, width: 90, height: 50 }
  const page = await paper.text(1, { scale: 2, region })
  const draw = await paper.draw(1, { scale: 2, region })
  expect(page).toMatchObject({ width: draw.width, height: draw.height, notes: [] })
  expect(page.lines[0]).toEqual([
    ['Figure', 0, 4, 72, 20],
    ['3', 77, 4, 12, 20],
  ])
  expect(page.lines[1]?.[0]).toEqual(['shows', 0, 32, 60, 18])
  await expect(paper.text(2)).rejects.toBeInstanceOf(ImageError)
  await expect(paper.text(1, { width: 1, height: 1 })).rejects.toBeInstanceOf(ImageError)
  await expect(paper.text(1, { region: { ...region, width: 999 } })).rejects.toBeInstanceOf(
    ImageError,
  )
  await expect(paper.text(1, { signal: AbortSignal.abort() })).rejects.toThrow()
  paper.close()
  await expect(paper.text(1)).rejects.toBeInstanceOf(ImageError)
})

it('clips the word and its font note to the same cropped picture', async () => {
  const paper = await openPdfPages(pageFile(show('ABC'), font))
  const region = { x: 12, y: 15, width: 7, height: 4 }
  const { lines } = await paper.text(1, { region })
  expect(lines.flat()).toEqual([['AB', 0, 0, 7, 4]])
  const { notes } = await paper.draw(1, { region })
  expect(notes).toEqual([
    { kind: 'Font Courier replaced', count: 2, box: { x: 0, y: 0, width: 7, height: 4 } },
  ])
  paper.close()
})

it('keeps a scan text layer, visible forms and Type 3 text without running paint programs', async () => {
  const form = streamObject(
    '/Subtype/Form/Group<</S/Transparency>>/BBox[0 0 90 95]/Matrix[1 0 0 1 20 0]',
    show('form'),
  )
  const broken = streamObject('/Subtype/Image/Filter/FlateDecode', 'broken')
  const proc = streamObject('', '/Missing Do')
  const page = await read(
    '/X Do /I Do /Bogus sh /P scn BT /F 10 Tf 3 Tr 10 50 Td (scan) Tj /T 10 Tf 0 Tr 0 -20 Td (A) Tj ET',
    '/XObject<</X 5 0 R/I 6 0 R>>/Font<</F<</Subtype/Type1/BaseFont/Courier>>/T<</Subtype/Type3/FirstChar 65/Widths[600]/CharProcs<</A 7 0 R>>>>>>',
    [form, broken, proc],
  )
  expect(strings(page)).toEqual(['form', 'scan', 'A'])
  expect(page.lines[0]?.[0]?.[1]).toBe(30)
  expect(page.notes.join()).toContain('OCR')
})
it('omits off-page, hidden and clipped words and restores the clip', async () => {
  const page = await read(
    `q 0 0 40 100 re W n ${show('hide', 50)} Q ${show('out', 110)} /OC /L BDC ${show('off')} EMC ${show('on')}`,
    `${font}/Properties<</L 5 0 R>>`,
    ['<</Type/OCG>>'],
    '',
    '/OCProperties<</D<</OFF[5 0 R]>>>>',
  )
  expect(strings(page)).toEqual(['on'])
  const empty = await read('10 10 20 20 re f')
  expect(empty.lines).toEqual([])
  expect(empty.notes).toEqual([expect.stringContaining('OCR')])
})
it('uses ActualText once across runs, then ToUnicode, glyph names and replacement marks', async () => {
  const page = await read(
    'BT /F 10 Tf 10 80 Td /Span <</ActualText (one two)>> BDC (AA) Tj (BB) Tj EMC 0 -20 Td (ABCC) Tj 0 -20 Td /Span /Label BDC (C) Tj EMC ET',
    '/Font<</F<</BaseFont/Example/Encoding<</Differences[65 /X /ffi /unknown]>>/ToUnicode 5 0 R>>>>/Properties<</Label<</ActualText <FEFF03A9>>>>>',
    [streamObject('', '1 beginbfchar <41> <FB01> endbfchar')],
  )
  expect(strings(page)).toEqual(['one two', 'fiffi��', 'Ω'])
  expect(page.notes).toEqual([expect.stringMatching(/2 .*Example/u)])
  expect(page.lines[0]?.[0]?.[1]).toBeLessThan(page.lines[0]?.[1]?.[1] ?? 0)
})
it('keeps column order, line-end hyphens, spaced letters, bold overprints and superscripts', async () => {
  const columns = await read(
    [show('C', 70), show('A-'), show('B', 10, 60), show('D', 70, 60)].join(' '),
  )
  expect(strings(columns)).toEqual(['A-', 'B', 'C', 'D'])
  const page = await read(
    `${show('Bold')} ${show('Bold', 10.2)} BT /F 10 Tf 10 60 Td 4 Tc (ABC) Tj 0 Tc 0 -20 Td (X) Tj 4 Ts /F 6 Tf (2) Tj ET`,
  )
  expect(strings(page)).toEqual(['Bold', 'ABC', 'X2'])
  const row = await read([show('7', 75), show('Item'), show('2', 55)].join(' '))
  expect(strings(row)).toEqual(['Item 2 7'])
  expect(
    row.lines
      .flat()
      .filter(([, x]) => x >= 50)
      .map((w) => w[0]),
  ).toEqual(['2', '7'])
})
it('reads a rotated page, arbitrary transforms and Identity-V in the direction of advance', async () => {
  const rotated = await read(show('up'), font, [], '/Rotate 90')
  expect(rotated.lines).toEqual([[['up', 78, 10, 10, 12]]])
  const skew = await read('BT /F 10 Tf .8 .6 -.3 .9 20 30 Tm (diagonal) Tj ET')
  expect(strings(skew)).toEqual(['diagonal'])
  const vertical = await read(
    'BT /F 10 Tf 60 80 Td <00010002> Tj ET',
    '/Font<</F<</Subtype/Type0/Encoding/Identity-V/DescendantFonts[<</DW 1000>>]/ToUnicode 5 0 R>>>>',
    [streamObject('', '2 beginbfchar <0001> <65e5> <0002> <672c> endbfchar')],
  )
  expect(vertical.lines).toEqual([[['日本', 55, 20, 10, 20]]])
})
it('orders Hebrew words and letters from the right', async () => {
  const page = await read(
    show('AB CD'),
    '/Font<</F<</BaseFont/Courier/Encoding<</Differences[65 /uni05D0 /uni05D1 /uni05D2 /uni05D3]>>>>>>',
  )
  expect(strings(page)).toEqual(['דג בא'])
  expect(page.notes.join()).toContain('right-to-left')
})
it('bounds repeated letters, long words, extreme scales and Unicode expansion', async () => {
  for (const size of ['0', '.000000001', '1000000000']) {
    const result = await read(`BT /F ${size} Tf 20 20 Td (A) Tj ET`)
    expect(result.notes.join()).toContain('size')
  }
  for (const spacing of ['-6', '0'])
    await expect(
      read(`BT /F 10 Tf ${spacing} Tc (${'A'.repeat(1000000)}) Tj ET`),
    ).rejects.toBeInstanceOf(ImageError)
  const huge = await read(show('A'), '/Font<</F<</BaseFont/Courier/ToUnicode 5 0 R>>>>', [
    streamObject('', `1 beginbfchar <41> <${'0042'.repeat(10000)}> endbfchar`),
  ])
  expect(huge.notes.join()).toContain('ToUnicode')
})
it('finishes 500 seeded damaged content streams with text or an ImageError', async () => {
  let seed = 23
  const next = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed
  }
  const original =
    'q 10 10 80 80 re W n /Span <</ActualText (abc)>> BDC BT /F 10 Tf 20 70 Td [(hi) -200 (you)] TJ ET EMC Q'
  for (let i = 0; i < 500; i++) {
    const data = [...original]
    for (let j = 0; j < 3; j++) data[next() % data.length] = String.fromCharCode(next() % 256)
    try {
      const result = await read(data.join(''))
      expect(result.lines).toBeDefined()
    } catch (error) {
      expect(error).toBeInstanceOf(ImageError)
    }
  }
})

it('drops words beyond a diagonal or inside a rectangular hole', async () => {
  const triangle = await read(
    `0 0 m 100 0 l 0 100 l h W n ${show('hide', 65)} ${show('yes', 10, 10)}`,
  )
  expect(strings(triangle)).toEqual(['yes'])
  // The whole word lies inside of the triangle.
  expect(triangle.notes).toEqual([])
  const hole = await read(
    `0 0 100 100 re 40 40 40 40 re W* n ${show('hide', 45, 50)} ${show('yes', 10, 10)}`,
  )
  expect(strings(hole)).toEqual(['yes'])
  expect(hole.notes).toEqual([])
})

it('reports invalid characters and keeps a damaged form from replacing the next line', async () => {
  const content = streamObject(
    '/Subtype/Form/BBox[0 0 100 100]',
    `/Span <</ActualText (ok)>> BDC ${show('A')}`,
  )
  const page = await read(
    `/X Do ${show('AB', 10, 30)}`,
    '/XObject<</X 5 0 R>>/Font<</F<</BaseFont/Courier/ToUnicode 6 0 R>>>>',
    [content, streamObject('', '1 beginbfchar <41> <D800> endbfchar')],
  )
  expect(strings(page)).toEqual(['ok', '�B'])
  expect(page.notes.join()).toContain('Courier')
})

it('reads overlaid accents and evenly spaced TJ letters', async () => {
  const page = await read(
    'BT /F 10 Tf 10 80 Td [(A) -220 (B) -220 (C) -220 (D) -220 (E)] TJ 0 -20 Td [(P) <C2> 600 (erez)] TJ ET',
  )
  expect(strings(page)).toEqual(['ABCDE', 'Pérez'])
})

it('keeps numbers and operators apart when their gaps match', async () => {
  const page = await read('BT /F 10 Tf 10 80 Td [(3) -220 (+) -220 (7)] TJ ET')
  expect(strings(page)).toEqual(['3 + 7'])
})

it('reads successive invoice rows across before moving down', async () => {
  const rows = await read(
    [
      show('Part'),
      show('Qty', 50),
      show('Sum', 75),
      show('A', 10, 60),
      show('1', 50, 60),
      show('10', 75, 60),
      show('B', 10, 40),
      show('2', 50, 40),
      show('20', 75, 40),
    ].join(' '),
  )
  expect(strings(rows)).toEqual(['Part Qty Sum', 'A 1 10', 'B 2 20'])
})

it('reads Hebrew, Arabic forms, Latin and digits in either drawing order', async () => {
  const font =
    '/Font<</F<</BaseFont/Courier/Encoding<</Differences[65 /uni05D1 /uni05D0 /uni05D3 /uni05D2 /uniFE94 /uniFEF4 /uniFE91 /uniFEAE /uniFECC /uniFEDF /uniFE8D]>>>>>>'
  for (const backwards of [false, true]) {
    function row(text: string, y: number) {
      const letters = [...text].map((c, i) => show(c, 1 + 6 * i, y))
      return (backwards ? letters.reverse() : letters).join(' ')
    }
    const page = await read(
      [
        row('EFGHIJK', 85),
        row('AB 123 CD', 65),
        row('AB xy 45 CD', 45),
        row('xy AB12CD z', 25),
        row('AB 45', 10),
      ].join(' '),
      font,
    )
    expect(strings(page)).toEqual(['العربية', 'גד 123 אב', 'גד xy 45 אב', 'xy גד12אב z', '45 אב'])
  }
})

it('joins touching superscripts and subscripts and leaves a margin number and another cell alone', async () => {
  const page = await read(
    'BT /F 10 Tf 10 80 Td (H) Tj /F 8 Tf -5 Ts (2) Tj /F 10 Tf 0 Ts (O, x) Tj /F 8 Tf 5 Ts (2) Tj /F 10 Tf 0 Ts (.) Tj 0 -25 Td (note) Tj /F 6 Tf 4 Ts (12) Tj 65 0 Td (7) Tj -74 0 Td (8) Tj ET',
  )
  expect(strings(page)).toEqual(['H2O, x2.', '8 note12 7'])
  expect(page.notes.join()).toContain('footnotes')
  expect(page.lines[0]?.[0]).toEqual(['H2O,', 10, 12, 23, 15])
})
it('keeps the main orientation first and follows a gently curved label', async () => {
  const short = await read(`BT /F 8 Tf 0 1 -1 0 10 20 Tm (a side label) Tj ET ${show('Title')}`)
  expect(strings(short)).toEqual(['Title', 'a side label'])
  const content = `BT /F 8 Tf 1 0 0 1 8 10 Tm (A) Tj .998 .06 -.06 .998 18 10 Tm (B) Tj .993 .12 -.12 .993 28 11 Tm (C) Tj ET ${show('Main title')} ${show('Body', 10, 60)}`
  for (const rotate of [0, 90, 180, 270]) {
    const page = await read(content, font, [], `/Rotate ${rotate}`)
    expect(strings(page)).toEqual(['Main title', 'Body', 'ABC'])
  }
})

it('keeps the running header and spanning caption outside both columns', async () => {
  const line = (s: string, x: number, y: number) => show(s, x, y).replace('/F 10', '/F 5')
  const page = await read(
    [
      line('Header', 72, 95),
      line('Left', 5, 78),
      line('Right', 55, 78),
      line('more', 5, 71),
      line('end', 55, 71),
      line('Figure 1. Blue sky', 22, 60),
      line('A', 5, 45),
      line('B', 55, 45),
      line('C', 5, 38),
      line('D', 55, 38),
      line('Page 1', 5, 5),
    ].join(' '),
  )
  expect(strings(page)).toEqual([
    'Header',
    'Left',
    'more',
    'Right',
    'end',
    'Figure 1. Blue sky',
    'A',
    'C',
    'B',
    'D',
    'Page 1',
  ])
})

it('distinguishes a narrow column gap from repeated wide spaces in a scan', async () => {
  const text = [80, 63, 46]
  const columns = await read(
    text.map((y) => `${show('left', 6, y)} ${show('right', 39, y)}`).join(' '),
  )
  expect(strings(columns)).toEqual(['left', 'left', 'left', 'right', 'right', 'right'])
  const scan = await read(
    text
      .map((y) => ['A', 'B', 'C', 'D', 'E'].map((w, i) => show(w, 6 + i * 15, y)).join(' '))
      .join(' '),
  )
  expect(strings(scan)).toEqual(text.map(() => 'A B C D E'))
})

it('keeps the logical order of several Hebrew words in one replacement', async () => {
  const page = await read(
    `/Span <</ActualText <FEFF05D005D1002005D205D3>>> BDC ${show('Hello')} EMC`,
  )
  expect(strings(page)).toEqual(['אב גד'])
  expect(page.lines[0]?.[0]?.[1]).toBeGreaterThan(page.lines[0]?.[1]?.[1] ?? 0)
})

it('keeps stacked digits separate from an opening bracket', async () => {
  const page = await read('BT /F 10 Tf 10 80 Td ([) Tj /F 6 Tf 4 Ts (3) Tj 6 0 Td -4 Ts (2) Tj ET')
  expect(page.lines.flat().map((w) => w[0])).toEqual(['[', '3', '2'])
})

it('bounds Arabic presentation forms after expanding them', async () => {
  await expect(
    read(`/Span <</ActualText <FEFF${'FDFA'.repeat(600)}>>> BDC ${show('a')} EMC`),
  ).rejects.toBeInstanceOf(ImageError)
})

it('follows the main direction when page rotation makes a margin label horizontal', async () => {
  const page = await read(
    `BT /F 8 Tf 0 1 -1 0 10 20 Tm (side) Tj ET ${show('Main title')}`,
    font,
    [],
    '/Rotate 90',
  )
  expect(strings(page)).toEqual(['Main title', 'side'])
})

it('charges CID width tables to the working limit when reading text', async () => {
  const resources =
    '/Font<</F<</Subtype/Type0/Encoding/Identity-H/DescendantFonts[<</W[2 [600]]>>]>>>>'
  const paper = await openPdfPages(pageFile('BT /F 12 Tf 10 60 Td <0002> Tj ET', resources))
  await expect(paper.text(1, { limits: { maxWorkingBytes: 100000 } })).rejects.toMatchObject({
    code: 'LIMIT_EXCEEDED',
  })
  paper.close()
})

it('warns about uncertain letters even when the fallback encoding gives readable text', async () => {
  const page = await read(show('PAY 42'), font.replace('/Courier', '/Courier/Encoding/Unknown'))
  expect(page.notes).toContainEqual(expect.stringMatching(/Courier.*ToUnicode/u))
})

it('keeps the positions of ActualText words when a crop cuts the span', async () => {
  const code = 'BT /F 10 Tf 10 50 Td /Span <</ActualText(100 200)>> BDC (100 200) Tj EMC ET'
  const paper = await openPdfPages(pageFile(code, font))
  for (const x of [10, 34]) {
    const region = { x, y: 0, width: 18, height: 100 }
    const page = await paper.text(1, { region })
    expect(page.lines).toEqual([[[x === 10 ? '100' : '200', 0, 42, 18, 10]]])
  }
  paper.close()
})

it('reads TeX names, a Dingbats check and missing Computer Modern encodings', async () => {
  const page = await read(
    'BT 5 80 Td /M 8 Tf <0b> Tj /S 8 Tf <1421> Tj /E 8 Tf <5859> Tj /D 8 Tf (3) Tj ET',
    '/Font<</M<</BaseFont/ABCDEF+CMMI10>>/S<</BaseFont/CMSY8>>/E<</BaseFont/CMEX10>>/D<</BaseFont/Dingbats/Encoding<</Differences[51/a19]>>>>>>',
  )
  expect(strings(page)).toEqual(['α≤→∑∏✓'])
  expect(page.notes.join()).toContain('CMSY8')
  const mapped = await read(
    show('ABCDE'),
    '/Font<</F<</BaseFont/CMSY10/ToUnicode 5 0 R/Encoding<</Differences[65 /prime /lessmuch /therefore /summationtext.1 /phi1]>>>>>>',
    [streamObject('', '1 beginbfchar <45> <0041> endbfchar')],
  )
  expect(strings(mapped)).toEqual(['′≪∴∑A'])
})

it('finishes 512 seeded damaged Unicode maps within the time limit', async () => {
  let seed = 851
  const next = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed
  }
  for (let i = 0; i < 512; i++) {
    const map = [
      ...'1 begincodespacerange <00> <ff> endcodespacerange 2 beginbfrange <41> <42> [<0061> <0062>] <43> <44> <0063> endbfrange',
    ]
    for (let j = 0; j <= i % 5; j++) map[next() % map.length] = String.fromCharCode(next() >>> 24)
    try {
      const page = await read(show('ABCD'), font.replace('/Courier', '/Courier/ToUnicode 5 0 R'), [
        streamObject('', map.join('')),
      ])
      expect(page.lines.length + page.notes.length).toBeGreaterThan(0)
    } catch (error) {
      expect(error).toBeInstanceOf(ImageError)
    }
  }
})

it('keeps separately positioned citations and powers on the row with their own boxes', async () => {
  const page = await read(
    'BT /F 10 Tf 2 60 Td (Lin) Tj /F 7 Tf 18 4 Td (12) Tj /F 10 Tf 9 -4 Td (, 10) Tj /F 7 Tf 24 4 Td (3) Tj ET',
  )
  expect(strings(page)).toEqual(['Lin 12 , 10 3'])
  expect(page.lines[0]?.[1]).toEqual(['12', 20, 30, 8, 7])
  expect(page.notes.join()).toContain('raised')
})

it('joins small capitals, an accent over a dotless i and repeated strokes', async () => {
  const page = await read(
    'BT /F 10 Tf 5 80 Td (S) Tj /F 7 Tf (MALL) Tj /F 10 Tf (S) Tj 0 -20 Td [<c2> 600 <f5>] TJ 0 -20 Td [(A) 590 (A) (B) 590 (B)] TJ ET',
  )
  expect(strings(page)).toEqual(['SMALLS', 'í', 'AB'])
})

it('uses painted distances in an invisible OCR layer with changing letter spacing', async () => {
  const page = await read('BT /F 10 Tf 3 Tr 5 80 Td .7 Tc (a) Tj 0 Tc [-70 (b)] TJ ET')
  expect(strings(page)).toEqual(['a b'])
  expect(page.notes.join()).toContain('OCR')
})

it('keeps thin spaces inside values and leaves gaps between cells', async () => {
  const page = await read(
    'BT /F 6 Tf 2 60 Td [(A) -160 (1B234,56) -165 (%) -600 (+2) -600 (4)] TJ ET',
    '/Font<</F<</BaseFont/Courier/Encoding<</Differences[65 /minus /uni202F]>>>>>>',
  )
  expect(strings(page)).toEqual(['−1234,56% +2 4'])
  expect(page.lines[0]?.[0]?.[3]).toBe(38)
  const span = await read(
    `/Span <</ActualText <FEFF003120090032003300340025>>> BDC ${show('1234%')} EMC`,
  )
  expect(strings(span)).toEqual(['1234%'])
})

it('keeps punctuation in half-width code and separates neighboring cells', async () => {
  const page = await read(
    'BT /F 10 Tf 5 50 Td [(2) -102 (:) -102 (6) -500 (0) -102 (.) -102 (5)] TJ ET',
    '/Font<</F<</BaseFont/Courier/FirstChar 46/Widths[500 500 500 500 500 500 500 500 500 500 500 500 500]>>>>',
  )
  expect(strings(page)).toEqual(['2:6 0.5'])
  expect(page.notes.join()).toContain('word breaks')
})

it('reads short truth values and check marks by row', async () => {
  const page = await read(
    [80, 65, 50]
      .map((y) =>
        [5, 30, 56, 85].map((x, i) => show(y === 50 ? 'X' : i % 2 ? 'T' : 'F', x, y)).join(' '),
      )
      .join(' '),
    font.replace('/Courier', '/Courier/Encoding<</Differences[88 /uni2713]>>'),
  )
  expect(strings(page)).toEqual(['F T F T', 'F T F T', '✓ ✓ ✓ ✓'])
})

it('reads a table in one column separately from prose beside it', async () => {
  const line = (s: string, x: number, y: number) => show(s, x, y).replace('/F 10', '/F 5')
  const page = await read(
    [80, 70, 60, 50, 40]
      .map(
        (y) =>
          `${line(y > 60 ? 'this is text' : 'A 1 2 3 4', 5, y)} ${line('over in prose', 55, y)}`,
      )
      .join(' '),
  )
  expect(strings(page)).toEqual([
    'this is text',
    'this is text',
    'A 1 2 3 4',
    'A 1 2 3 4',
    'A 1 2 3 4',
    ...Array<string>(5).fill('over in prose'),
  ])
})

it('keeps a label of several words with the numbers of its row below two columns', async () => {
  const line = (s: string, x: number, y: number) => show(s, x, y).replace('/F 10', '/F 3')
  const prose = ['words on the left', 'words on the right']
  const page = await read(
    [
      ...[90, 85, 80, 75].flatMap((y) => prose.map((s, k) => line(s, [5, 55][k] ?? 0, y))),
      line('Fear of birth', 5, 60),
      line('66.9 1.2 (140)', 55, 60),
      line('Self confidence', 5, 55),
      line('41.4 9.0 (60)', 55, 55),
    ].join(' '),
  )
  expect(strings(page).slice(-2)).toEqual([
    'Fear of birth 66.9 1.2 (140)',
    'Self confidence 41.4 9.0 (60)',
  ])
})

it('keeps two columns of prose apart when one line has several numbers', async () => {
  const line = (s: string, x: number, y: number) => show(s, x, y).replace('/F 10', '/F 3')
  const left = ['Each copy was saved', 'at quality 90 to 20.', 'All have one size.', 'End of part']
  const right = [
    'The short answer is',
    '15.8 kB, mean of 2.57.',
    'See the next page.',
    'End of text',
  ]
  const page = await read(
    left
      .map((s, i) => `${line(s, 5, 80 - i * 5)} ${line(right[i] ?? '', 55, 80 - i * 5)}`)
      .join(' '),
  )
  expect(strings(page)).toEqual([...left, ...right])
})

it('keeps a table heading of several words in one line above two columns of prose', async () => {
  const line = (s: string, x: number, y: number) => show(s, x, y).replace('/F 10', '/F 3')
  const rows = [
    ['Quality', 'File size (kB)', 'Bits per pixel'],
    ['90', '77.7', '1.89'],
    ['80', '41.0', '1.00'],
  ]
  const prose = ['words on the left', 'words on the right']
  const page = await read(
    [
      ...rows.flatMap((row, i) => row.map((s, k) => line(s, [5, 24, 60][k] ?? 0, 90 - i * 5))),
      ...[60, 55, 50, 45].flatMap((y) => prose.map((s, k) => line(s, [5, 55][k] ?? 0, y))),
    ].join(' '),
  )
  expect(strings(page)).toEqual([
    ...rows.map((row) => row.join(' ')),
    ...Array<string>(4).fill('words on the left'),
    ...Array<string>(4).fill('words on the right'),
  ])
})

it('reads a mark after a letter and a named ligature', async () => {
  const page = await read(
    'BT /F 8 Tf 5 70 Td [(e) 600 <c2> (X) -350 (.) -160 (.) -160 (.)] TJ ET',
    font.replace('/Courier', '/Courier/Encoding<</Differences[88 /f_f_i]>>'),
  )
  expect(strings(page)).toEqual(['éffi . . .'])
})

it('warns about inferred math signs, private glyphs and control bytes', async () => {
  const page = await read(
    show('ABC'),
    font.replace('/Courier', '/Courier/Encoding<</Differences[65 /equalx /uniE001 /uni0009]>>'),
  )
  expect(strings(page)).toEqual(['=��'])
  expect(page.notes.join()).toContain('character map')
  expect(page.notes.join()).toContain('Unknown letter')
})

it('keeps a single amount with its label in a two-column table', async () => {
  const page = await read(
    'BT /F 8 Tf 5 80 Td (West) Tj 50 0 Td (-12,5%) Tj -50 -15 Td (East) Tj 50 0 Td (+3,2%) Tj ET',
  )
  expect(strings(page)).toEqual(['West -12,5%', 'East +3,2%'])
})

it('places a zero-width combining mark on the preceding dotless i', async () => {
  const page = await read(
    'BT /F 10 Tf 5 80 Td [(GarcX) -150 (Y) 150 (a)] TJ ET',
    '/Font<</F<</BaseFont/Courier/FirstChar 88/Widths[240 0]/Encoding<</Differences[88 /dotlessi /uni0301]>>>>>>',
  )
  expect(strings(page)).toEqual(['García'])
})

it('reads a page number after leader dots and keeps an infix sign separate', async () => {
  const page = await read(
    'BT /F 10 Tf 5 80 Td (....) Tj 2.4 Tc [(.) (1) 240 (2)] TJ 0 Tc 0 -20 Td [(3) -160 (+) -160 (7)] TJ ET',
  )
  expect(strings(page)).toEqual(['..... 12', '3 + 7'])
})

it('flags angled labels and detached accents and expands ligatures within a span', async () => {
  const page = await read(
    `BT /F 8 Tf .8 .6 -.6 .8 18 20 Tm (Road) Tj ET /Span <</ActualText <FEFF0061FB0300200062>>> BDC ${show('aaaa b')} EMC BT /F 10 Tf 2 50 Td <C2> Tj ET`,
  )
  expect(strings(page)).toContain('affi b')
  expect(page.notes.join()).toContain('angled')
  expect(page.notes.join()).toContain('accent')
})

it('keeps repeated digits when a line is much narrower than its font size', async () => {
  const page = await read('BT /F 10 Tf 10 Tz 10 80 Td (11000.00) Tj ET')
  expect(strings(page)).toEqual(['11000.00'])
})

it('keeps two-word labels with a single amount on the same row', async () => {
  const page = await read(
    'BT /F 10 Tf 10 80 Td (New York) Tj 60 0 Td (123) Tj -60 -15 Td (New Town) Tj 60 0 Td (456) Tj ET',
  )
  expect(strings(page)).toEqual(['New York 123', 'New Town 456'])
})

it('warns when ToUnicode changes a printed digit', async () => {
  const input = pageFile(show('123'), font.replace('/Courier', '/Courier/ToUnicode 5 0 R'), [
    streamObject(
      '',
      '1 beginbfchar <31> <0039> endbfchar 1 beginbfrange <32> <33> <0032> endbfrange',
    ),
  ])
  const paper = await openPdfPages(input)
  const page = await paper.text(1)
  expect(strings(page)).toEqual(['923'])
  expect(page.notes.join()).toContain('character map')
  const plain = await openPdfPages(pageFile(show('123'), font))
  const ink = async (doc: typeof paper) => {
    const { dataset } = await doc.draw(1, { region: { x: 10, y: 10, width: 20, height: 12 } })
    const pixels: number[] = []
    for await (const band of dataset.readPlane({ displayAxes: ['x', 'y'], fixedIndices: [] })) {
      pixels.push(...band.data)
      band.release?.()
    }
    return pixels
  }
  expect(await ink(paper)).toEqual(await ink(plain))
  paper.close()
  plain.close()
})

it('warns when ActualText crosses lines, even if only the second line is visible', async () => {
  const paper = await openPdfPages(
    pageFile(
      'BT /F 10 Tf 10 80 Td /Span <</ActualText (12 34)>> BDC (12) Tj 0 -20 Td (34) Tj EMC ET',
      font,
    ),
  )
  try {
    for (const options of [{}, { region: { x: 10, y: 32, width: 5, height: 10 } }]) {
      const page = await paper.text(1, options)
      expect(page.notes.join()).toContain('ActualText')
      expect(strings(page)).toEqual(['12 34'])
      expect(page.lines[0]?.[0]?.slice(1)).toEqual(page.lines[0]?.[1]?.slice(1))
    }
  } finally {
    paper.close()
  }
})

it('reads named Greek vowels and Latin letters with accents without ToUnicode', async () => {
  const page = await read(
    show('ABCD EFGH'),
    '/Font<</F<</BaseFont/Courier/Encoding<</Differences[65 /alphatonos /epsilontonos /Omegatonos /iotadieresis /aogonek /gbreve /sacute /zdotaccent]>>>>>>',
  )
  expect(strings(page)).toEqual(['άέΏϊ ąğśż'])
  expect(page.notes).toEqual([])
})

it('reads a number set with repeated narrow gaps, including its decimal point', async () => {
  const page = await read(
    'BT /F 10 Tf 5 80 Td [(9) -220 (1) -220 (.) -220 (5)] TJ 0 -20 Td [(0) -165 (2) -180 (7) -600 (6) -165 (4)] TJ ET',
  )
  expect(strings(page)).toEqual(['91.5', '027 6 4'])
  expect(page.notes.join()).toContain('word breaks')
  expect(page.lines[0]?.[0]).toEqual(['91.5', 5, 12, 31, 10])
})

it('keeps the characters around a spaced date separate from its digits', async () => {
  const page = await read(
    'BT /F 10 Tf 5 80 Td [(1) -120 (2) -120 (X) -120 (3) -120 (4) -120 (Y)] TJ ET',
    '/Font<</F<</BaseFont/Courier/Encoding<</Differences[88 /uni6708 /uni65E5]>>>>>>',
  )
  expect(strings(page)).toEqual(['12 月 34 日'])
})

it('keeps a kerned decimal point between digits and leaves an overlapping label alone', async () => {
  const page = await read('BT /F 10 Tf 5 80 Td [(37) 205 (.50) -500 (8) 205 (A)] TJ ET')
  expect(strings(page)).toEqual(['37.50 8 A'])
  expect(page.notes.join()).toContain('decimal point')
})

it('ignores spaces under touching digits in a mixed line', async () => {
  const page = await read(
    `${show('X      ', 5)} ${show('3.75 6', 13)}`,
    '/Font<</F<</BaseFont/Courier/Encoding<</Differences[88 /uni05D0]>>>>>>',
  )
  expect(page.lines[0]?.map((w) => w[0])).toContain('3.75')
  expect(page.lines[0]?.map((w) => w[0])).toContain('6')
  expect(page.notes.join()).toContain('right-to-left')
})

it('keeps a raised digit after a number in its own box even with explicit text rise', async () => {
  const page = await read('BT /F 10 Tf 10 60 Td (10) Tj 4 Ts /F 6 Tf (23) Tj ET')
  expect(strings(page)).toEqual(['10 23'])
  expect(page.lines[0]?.[1]).toEqual(['23', 22, 31, 7, 6])
  expect(page.notes.join()).toContain('raised')
})

it('keeps distant columns together when their stored boxes slope across the page', async () => {
  const code = [0, 1, 2]
    .map((i) =>
      ['A', '124', '276', '315']
        .map((value, j) => show(value, 4 + 24 * j, 84 - 18 * i + 0.8 * j))
        .join(' '),
    )
    .join(' ')
  const page = await read(code.replaceAll('/F 10 Tf', '/F 4 Tf'))
  expect(strings(page)).toEqual(Array(3).fill('A 124 276 315'))
  expect(page.lines[0]?.at(-1)?.[2]).toBeLessThan(page.lines[0]?.[0]?.[2] ?? 0)
})

it('keeps two level columns with few words apart from sloping rows', async () => {
  const columns = [
    ['Art. no.', '6079-611', 'USD 22.02', 'Last pieces'],
    ['Art. no.', '6009-833', 'USD 7.66'],
  ]
  const code = columns
    .flatMap((rows, i) => rows.map((text, j) => show(text, 4 + 60 * i, 80 - 3 * j)))
    .join(' ')
  const page = await read(code.replaceAll('/F 10 Tf', '/F 2 Tf'))
  expect(strings(page)).toEqual([
    'Art. no. Art. no.',
    '6079-611 6009-833',
    'USD 22.02 USD 7.66',
    'Last pieces',
  ])
})
