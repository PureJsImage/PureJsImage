import { expect, it, vi } from 'vitest'
import { Look } from '../src/cite/line-look.ts'
import { cite, readTables } from '../src/cite/node.ts'
import { readText } from '../src/pdf-pages/node.ts'
import { line, sheet, type Written } from './helpers/cite.ts'
import { streamObject } from './helpers/pdf.ts'
import { pageFile } from './helpers/pdf-page.ts'

const warning = 'A line runs through it, so it can be crossed out.'
const digit = 0.556

/** One row of the page: a number, what is drawn at it, and whether that is a line through it. */
interface Row {
  readonly name: string
  readonly text: string
  /** Drawing commands for a number of width `w` whose lower left corner is at 0 0. */
  readonly draw?: (w: number) => string
  readonly pt?: number
}

/** The marked rows of a page, as `text` and as `tables` report them. */
async function marked(
  rows: readonly Row[],
  attrs: (y: (i: number) => number) => string = () => '',
) {
  const y = (i: number) => 740 - 24 * i
  const words: Written[] = [
    ['Name', 50, 764],
    ['Load', 200, 764],
    ['Rate', 300, 764],
    ...rows.flatMap(({ text, name, pt = 10 }, i): Written[] => [
      [name, 50, y(i)],
      [text, 200, y(i), pt],
      ['35', 300, y(i)],
    ]),
  ]
  const lines = rows.map(({ text, pt = 10, draw }, i) =>
    draw ? `q 1 0 0 1 200 ${y(i)} cm ${draw(text.length * digit * pt)} Q` : '',
  )
  const file = pageFile(
    `BT ${words.map(([text, x, at, size = 10]) => `/F ${size} Tf 1 0 0 1 ${x} ${at} Tm (${text}) Tj`).join(' ')} ET ${lines.join(' ')}`,
    '/Font<</F<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>>>/ExtGState<</M<</BM/Multiply>>>>',
    [],
    attrs(y),
    '',
    '612 792',
  )
  const inText: string[] = [],
    inTables: string[] = []
  for await (const page of readText([{ name: 'a.pdf', input: file }])) {
    if ('error' in page) throw Error(page.error)
    for (const doubt of page.doubts) {
      const row = page.lines[doubt.line] ?? []
      expect(row[doubt.word]?.[0]).toBe(rows.find(({ name }) => name === row[0]?.[0])?.text)
      inText.push(`${row[0]?.[0]} ${doubt.kind}`)
    }
  }
  const { tables } = await readTables(file)
  for (const row of tables[0]?.rows ?? [])
    for (const value of row.values) {
      if (value.notes.some((note) => note.endsWith(warning))) inTables.push(`${row.row} crossed`)
      else if (value.notes.some((note) => note.includes('Check the original')))
        inTables.push(`${row.row} hidden`)
    }
  expect(inTables).toEqual(inText)
  return inText
}

it('finds each kind of line through a number in text and in tables', async () => {
  const level = (w: number, at = 3.4) => line(0, at, w, at)
  const rows: Row[] = [
    { name: 'single', text: '7', draw: (w) => `.6 w ${level(w)}` },
    { name: 'small', text: '1', pt: 4, draw: (w) => `.3 w ${level(w, 1.4)}` },
    { name: 'four', text: '4', draw: (w) => `.6 w ${level(w, 2.4)}` },
    { name: 'fours', text: '744', draw: (w) => `.6 w ${level(w, 3)}` },
    { name: 'pen', text: '6828', draw: (w) => `.7 w 1 4 m 6 1 14 7 ${w - 1} 3 c S` },
    { name: 'dashed', text: '12345', draw: (w) => `.6 w [2 1.5] 0 d ${level(w)}` },
    { name: 'dotted', text: '305', draw: (w) => `.8 w 1 J [0 1.7] 0 d ${level(w)}` },
    {
      name: 'pieces',
      text: '9031',
      draw: () => [0, 4, 8, 12, 16, 20].map((x) => `${x} 3 2.4 .6 re f`).join(' '),
    },
    { name: 'gray', text: '5120', draw: (w) => `.73 G .7 w ${level(w)}` },
    { name: 'short', text: '88000', draw: (w) => `.6 w ${line(2, 3.5, w - 2, 3.5)}` },
    { name: 'slash', text: '26', draw: () => `.6 w ${line(2, -1, 9, 8.5)}` },
    // The line of a drawing goes on, and leaves the number at its foot.
    { name: 'long', text: '602193', draw: () => `.6 w ${line(-40, -6.3, 80, 11.7)}` },
    {
      name: 'under',
      text: '61',
      draw: (w) => `.6 w ${level(w)} /M gs 1 1 0 rg -1 -2 ${w + 2} 11 re f`,
    },
  ]
  expect(await marked(rows)).toEqual(rows.map(({ name }) => `${name} crossed`))
})

it('finds a long line that digits of the same color are printed over', async () => {
  // Heavy digits hide most of the line, and look like the dark area below a border.
  const drawn = (more: string) =>
    sheet([], `${more} BT /F 14 Tf 2 Tr .9 w 1 0 0 1 200 700 Tm (96) Tj ET`)
  const kinds = async (more: string) => {
    for await (const page of readText([{ name: 'a.pdf', input: drawn(more) }]))
      return 'error' in page ? page.error : page.doubts.map(({ kind }) => kind)
    return
  }
  expect(await kinds(`.8 w ${line(60, 704.4, 500, 704.4)}`)).toEqual(['crossed'])
  expect(await kinds(`.8 w ${line(60, 696, 500, 696)}`)).toEqual([])
})

it('leaves numbers alone that no line goes through', async () => {
  const eight = (x: number) => `${x} -.1 4.8 7.3 re ${x + 1} .8 2.8 2.4 re ${x + 1} 4 2.8 2.4 re f*`
  const box = (w: number) => `.5 w -2 -2.5 ${w + 4} 12 re S`
  expect(
    await marked([
      { name: 'fours', text: '44', pt: 6 },
      { name: 'more', text: '444', pt: 7 },
      { name: 'under', text: '14', draw: (w) => `.6 w ${line(0, -1.6, w, -1.6)}` },
      { name: 'dots', text: '144', draw: (w) => `.8 w [.8 .8] 0 d ${line(0, -1.6, w, -1.6)}` },
      { name: 'box', text: '4', draw: box },
      { name: 'fill', text: '47', draw: (w) => `/M gs 1 1 0 rg -1 -2 ${w + 2} 11 re f` },
      // A second copy of the letters as shapes makes them bold.
      { name: 'bold', text: '88', draw: () => [0.4, 5.96].map(eight).join(' ') },
      { name: 'fraction', text: '4', draw: (w) => `.5 w ${line(-1, -2, w + 1, -2)}` },
    ]),
  ).toEqual([])
})

it('looks only at the words that a shape around the page comes near', async () => {
  // All crop marks of a print file are one path.
  const corners = [
    [10, 780, 30, 780],
    [582, 780, 602, 780],
    [10, 12, 30, 12],
    [582, 12, 602, 12],
    [20, 380, 20, 420],
    [592, 380, 592, 420],
  ] as const
  const path = (more: string) =>
    `q 1 0 0 1 -200 -740 cm .8 w ${corners.map(([a, b, c, d]) => `${a} ${b} m ${c} ${d} l`).join(' ')} ${more} S Q`
  const rows = (more: string) =>
    ['12.4', '35.1', '47.2'].map((text, i) => ({
      name: text,
      text,
      ...(i ? {} : { draw: () => path(more) }),
    }))
  const look = vi.spyOn(Look.prototype, 'isThrough')
  try {
    expect(await marked(rows(''))).toEqual([])
    expect(look).not.toHaveBeenCalled()
    // The ends of this line are far from the word that it goes through.
    expect(await marked(rows('100 719.5 m 290 719.5 l'))).toEqual(['35.1 crossed'])
    expect(look.mock.calls.length).toBeLessThan(12)
  } finally {
    look.mockRestore()
  }
})

it('finds annotations with a dashed line and a line by hand', async () => {
  const rows = ['StrikeOut', 'Line', 'Ink', 'Highlight'].map((name) => ({ name, text: '1234' }))
  const found = await marked(rows, (y) => {
    const spec = (i: number, more: string) =>
      `<</Type/Annot/Subtype/${rows[i]?.name}/Rect[196 ${y(i) - 4} 226 ${y(i) + 12}]/C[1 .8 0]${more}/BS<</W .8/S/D/D[2 1.5]>>>>`
    const quad = (i: number) =>
      `/QuadPoints[200 ${y(i) + 8} 222 ${y(i) + 8} 200 ${y(i) - 2} 222 ${y(i) - 2}]`
    return `/Annots[${[
      spec(0, quad(0)),
      spec(1, `/L[199 ${y(1) + 3} 224 ${y(1) + 4}]`),
      spec(2, `/InkList[[200 ${y(2) + 2} 207 ${y(2) + 5} 215 ${y(2) + 2} 222 ${y(2) + 5}]]`),
      spec(3, quad(3)),
    ].join('')}]`
  })
  expect(found).toEqual(['StrikeOut crossed', 'Line crossed', 'Ink crossed'])
})

it('marks a number only when its color is too close to the paper to be seen', async () => {
  const file = (tone: number) =>
    sheet(
      [],
      `${tone} g BT /F 10 Tf 1 0 0 1 200 700 Tm (4821) Tj ET 0 g BT /F 10 Tf 1 0 0 1 100 700 Tm (Load) Tj ET`,
    )
  const kinds = async (tone: number) => {
    for await (const page of readText([{ name: 'a.pdf', input: file(tone) }]))
      return 'error' in page ? page.error : page.doubts.map(({ kind }) => kind)
    return
  }
  expect(await kinds(0.99)).toEqual(['hidden'])
  expect(await kinds(0.9)).toEqual([])
})

// A bitmap of the digits 2323, as a scanner makes it, with the stored words of a reader.
function scan(at?: number) {
  const width = 400,
    height = 60
  let data = ''
  for (let y = 20; y > -40; y--)
    for (let x = -100; x < 300; x++) {
      const i = x % 14
      const isThree = x % 28 > 13
      const isDigit =
        (y > 17 || y < 2 || (y > 8 && y < 11) || (y > 9 || isThree ? i > 9 : i < 3)) &&
        i > 0 &&
        i < 12 &&
        y >= 0 &&
        y < 20
      const isLine = at !== undefined && Math.abs(y - at) < 2
      data += x >= 0 && x < 55 && (isDigit || isLine) ? '\0' : '\xff'
    }
  return pageFile(
    `q ${width} 0 0 ${height} 0 0 cm /X Do Q BT /F 28 Tf 3 Tr 90 Tz 100 39 Td (2323) Tj ET`,
    '/Font<</F<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>>>/XObject<</X 5 0 R>>',
    [
      streamObject(
        `/Type/XObject/Subtype/Image/Width ${width}/Height ${height}/BitsPerComponent 8/ColorSpace/DeviceGray`,
        data,
      ),
    ],
    '',
    '',
    `${width} ${height}`,
  )
}
it('finds a line in a scan that ends with the digits', async () => {
  const reasons = async (file: Uint8Array) =>
    (await cite(file, { find: '2323', maxTokens: 16 })).reason
  expect(await reasons(scan(9))).toContain(warning)
  expect(await reasons(scan())).not.toContain(warning)
})
