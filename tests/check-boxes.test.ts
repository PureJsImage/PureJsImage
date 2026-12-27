import { describe, expect, it } from 'vitest'
import { cite, readTables } from '../src/cite/index.ts'
import { collect } from '../src/collect/index.ts'
import { runCommand } from '../src/command/index.ts'
import { readText, type TextPage } from '../src/pdf-pages/index.ts'
import { drawn, sheet, type Written } from './helpers/cite.ts'
import { streamObject } from './helpers/pdf.ts'
import { pageFile } from './helpers/pdf-page.ts'

const read = async (input: Uint8Array) => {
  for await (const page of readText([{ name: 'a.pdf', input }])) {
    if ('error' in page) throw Error(page.error)
    return page
  }
  throw Error('Expected a page')
}
const rowsOf = ({ lines }: Pick<TextPage, 'lines'>) =>
  lines.map((line) => line.map(([text]) => text).join(' '))
const form = (words: readonly Written[], more: string, attrs = '') =>
  sheet(words, more, attrs, '300 200')
const shell = async (bytes: Uint8Array) => {
  const files = {
    stat: async (path: string) =>
      path === 'a.pdf' ? { bytes: bytes.length, folder: false } : undefined,
    read: async () => bytes,
    list: async () => [],
    write: async () => {},
  }
  return (await runCommand(['text', 'a.pdf'], files)).stdout.toString().split('\n').slice(1, -1)
}

const square = (x: number, y: number, side = 9) => `${x} ${y} ${side} ${side} re S`
const cross = (x: number, y: number) =>
  `${x} ${y} m ${x + 9} ${y + 9} l S ${x} ${y + 9} m ${x + 9} ${y} l S`
const tick = (x: number, y: number) =>
  `${x + 2} ${y + 5} m ${x + 4} ${y + 2} l ${x + 7} ${y + 7} l S`
const circle = (x: number, y: number, r: number, paint: string, parts = 4) => {
  const step = (2 * Math.PI) / parts
  const k = (4 / 3) * Math.tan(step / 4)
  // A point of the circle, or the end of its handle.
  const at = (i: number, handle = 0) =>
    [
      x + r * (Math.cos(i * step) - handle * Math.sin(i * step)),
      y + r * (Math.sin(i * step) + handle * Math.cos(i * step)),
    ]
      .map((v) => v.toFixed(4))
      .join(' ')
  const curves = Array.from(
    { length: parts },
    (_, i) => `${at(i, k)} ${at(i + 1, -k)} ${at(i + 1)} c`,
  )
  return `${at(0)} m ${curves.join(' ')} h ${paint}`
}
/** An option at (x, y) as Chrome prints it: a clip, a white disc, a ring and a dot when it is chosen. */
const option = (text: string, x: number, y: number, isChosen: boolean) => {
  const color = isChosen ? '0 .4588 1' : '.4627 .4627 .4627'
  const css = '3.125 0 0 3.125 115.625 115.625 cm'
  return [
    `q ${(x + 30.5) * 3.125} ${(y + 30.5) * 3.125} 40.625 40.625 re W* n q ${css}`,
    `1 1 1 RG 1 1 1 rg ${circle(x, y, 6.3, 'f', 32)}`,
    `${color} RG ${color} rg ${circle(x, y, 6, 'S', 32)}`,
    isChosen ? circle(x, y, 3.9, 'f', 16) : '',
    `Q Q q ${css} 0 g BT /F 14 Tf 1 0 0 -1 ${x + 9.5} ${y + 6.5} Tm ( ${text}) Tj ET Q`,
  ].join('\n')
}
const printed = (options: readonly string[], zoom = 0.24) =>
  pageFile(
    `${zoom} 0 0 ${-zoom} 0 792 cm ${options.join('\n')}`,
    '/Font<</F<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>>>',
    [],
    '',
    '',
    '612 792',
  )
const report = form(
  [
    ['Pass', 40, 160],
    ['Fail', 120, 160],
    ['Indoor', 40, 130],
    ['Outdoor', 120, 130],
  ],
  [
    square(25, 159),
    tick(25, 159),
    square(105, 159),
    square(25, 129),
    square(105, 129),
    cross(105, 129),
  ].join(' '),
)

describe('check boxes that are drawings', () => {
  it('tells which one is chosen', async () => {
    const page = await read(report)
    expect(rowsOf(page)).toEqual(['☒ Pass ☐ Fail', '☐ Indoor ☒ Outdoor'])
    expect(page.notes).toEqual([])
    expect(page.lines[0]?.[0]?.slice(1)).toEqual([111, 142, 41, 41].map(() => expect.any(Number)))
    expect(await shell(report)).toEqual(['[x] Pass [ ] Fail', '[ ] Indoor [x] Outdoor'])
  })

  it('does not give the word after an empty box without a note', async () => {
    const said = 'The check box before "Fail" is empty. Look at the picture.'
    // A line that `text` printed is found again.
    const line = await cite(report, { find: '[x] Pass [ ] Fail' })
    expect(line).toMatchObject({ found: 'yes' })
    // The question can leave the boxes out.
    const both = await cite(report, { find: 'Pass Fail' })
    expect(both).toMatchObject({ found: 'yes' })
    expect(both.citations[0]?.notes).toContain(said)
    const job = { values: { a: { ask: [{ find: 'Fail' }] }, b: { ask: [{ find: 'Pass' }] } } }
    for await (const { lines } of collect([{ name: 'a.pdf', input: report }], job))
      expect(lines).toMatchObject([
        { name: 'a', state: 'look', notes: [said] },
        { name: 'b', state: 'yes' },
      ])
  })

  it('reads round options and a filled box with a white sign', async () => {
    const filled = (x: number, y: number) =>
      `q 0 0.4 0.9 rg ${x} ${y} 9 9 re f 1 G 1.5 w ${tick(x, y)} Q`
    const page = await read(
      form(
        [
          ['Class A', 40, 160],
          ['Class B', 120, 160],
          ['Indoor', 40, 130],
          ['Outdoor', 120, 130],
          ['Dry', 40, 100],
          ['Wet', 80, 100],
        ],
        [
          circle(30, 164, 5, 'S'),
          circle(110, 164, 5, 'S'),
          circle(110, 164, 2.5, 'f'),
          filled(25, 129),
          square(105, 129),
          square(25, 99),
          filled(65, 99),
        ].join(' '),
      ),
    )
    expect(rowsOf(page)).toEqual(['☐ Class A ☒ Class B', '☒ Indoor ☐ Outdoor', '☐ Dry ☒ Wet'])
  })

  it.each([
    ['the second of one pair', [['Class A', 'Class B']], 1, ['☐ Class A ☒ Class B']],
    ['the first of one pair', [['Class A', 'Class B']], 0, ['☒ Class A ☐ Class B']],
    ['the first of a column', [['Low'], ['Middle'], ['High']], 0, ['☒ Low', '☐ Middle', '☐ High']],
    ['the last of a column', [['Low'], ['Middle'], ['High']], 2, ['☐ Low', '☐ Middle', '☒ High']],
  ])('reads the options of a web form when %s is chosen', async (_, rows, chosen, expected) => {
    const options = rows.flatMap((row, j) =>
      row.map((text, i) => option(text, 41.5 + 75 * i, 107.5 + 24 * j, i + j === chosen)),
    )
    const page = await read(printed(options))
    expect(rowsOf(page)).toEqual(expected)
    expect(page.notes).toEqual([])
  })

  it('says when an option is too small to show its dot', async () => {
    const options = [option('Class A', 41.5, 107.5, false), option('Class B', 116.5, 107.5, true)]
    const page = await read(printed(options, 0.12))
    expect(rowsOf(page)).toEqual(['Class A Class B'])
    expect(page.notes.join()).toContain('A check box on this page was not read.')
  })

  it('keeps the boxes of a table in their rows', async () => {
    const rows = ['External photos', 'Block diagram', 'Schematics', 'Manual']
    const page = await read(
      form(
        [
          ['Exhibits', 20, 170],
          ['Long term', 140, 170],
          ['Short term', 220, 170],
          ...rows.map((text, i): Written => [text, 20, 150 - 20 * i]),
        ],
        rows
          .map((_, i) => {
            const y = 149 - 20 * i
            return `15 ${y - 5} 280 20 re S ${square(155, y)} ${square(235, y)} ${i % 2 ? cross(155, y) : cross(235, y)}`
          })
          .join(' '),
      ),
    )
    expect(rowsOf(page)).toEqual([
      'Exhibits Long term Short term',
      'External photos ☐ ☒',
      'Block diagram ☒ ☐',
      'Schematics ☐ ☒',
      'Manual ☒ ☐',
    ])
  })

  it('keeps each row of a table whose values are boxes, and finds its headings', async () => {
    // C is a chosen box and O an empty one.
    const rows = [
      'Label N N',
      'Photos N O',
      'Diagram C O',
      'Schematics C O',
      'Report N N',
      'Letter O N',
    ]
    const cells = rows.map((row) => row.split(' '))
    const { words, lines } = drawn([72, 182, 292, 402], 700, [
      ['Exhibits', 'Long term', 'Short term'],
      ...cells.map((row) => row.map((cell) => (cell === 'N' ? 'No' : cell.replace(/^[CO]$/u, '')))),
    ])
    const boxes = cells.flatMap((row, i) =>
      row.slice(1).flatMap((cell, j) => {
        const [left, bottom] = [230 + 110 * j, 665 - 20 * i]
        if (cell === 'N') return []
        return [square(left, bottom), ...(cell === 'C' ? [cross(left, bottom)] : [])]
      }),
    )
    const { tables } = await readTables(sheet(words, `${lines} ${boxes.join(' ')}`))
    expect(
      tables.map(({ rows }) =>
        rows.map(({ row, values }) => [row[0], ...values.map(({ text }) => text)]),
      ),
    ).toEqual([
      [
        ['Label', 'No', 'No'],
        ['Photos', 'No', '☐'],
        ['Diagram', '☒', '☐'],
        ['Schematics', '☒', '☐'],
        ['Report', 'No', 'No'],
        ['Letter', '☐', 'No'],
      ],
    ])
    const headings = tables[0]?.rows[2]?.values.map(({ heading }) => heading)
    expect(headings).toEqual([['Long term'], ['Short term']])
  })

  it('says when it cannot tell what is in a box', async () => {
    const page = await read(form([['Pass', 40, 160]], `${square(25, 159)} 29 162.5 1.1 1.1 re f`))
    expect(rowsOf(page)).toEqual(['Pass'])
    expect(page.notes.join()).toContain('A check box on this page was not read.')
  })

  it.each([
    ['bullets', '25 160 6 6 re f 25 130 6 6 re f'],
    ['round bullets', `${circle(28, 163, 3, 'f')} ${circle(35, 133, 3, 'S')}`],
    [
      'the cells of a table',
      '20 150 20 20 re S 40 150 20 20 re S 60 150 20 20 re S 20 130 20 20 re S 40 130 20 20 re S',
    ],
    ['a number in a box', `36 157 14 14 re S 36 127 14 14 re S`],
  ])('leaves out %s', async (_, more) => {
    const page = await read(
      form(
        [
          ['1', 40, 160],
          ['Handling', 70, 160],
          ['2', 40, 130],
          ['Storage', 70, 130],
        ],
        more,
      ),
    )
    expect(rowsOf(page).join(' ')).not.toMatch(/[☐☒]/u)
    expect(page.notes).toEqual([])
  })
})

it('reads the shown state of form fields', async () => {
  const font = '/Resources<</Font<</Z<</Type/Font/Subtype/Type1/BaseFont/ZapfDingbats>>>>>>'
  const look = (code: string) =>
    streamObject(`/Type/XObject/Subtype/Form/BBox[0 0 12 12]${font}`, code)
  const field = (x: number, y: number, state: string, on: number, more = '') =>
    `<</Subtype/Widget/FT/Btn/Rect[${x} ${y} ${x + 12} ${y + 12}]/AS/${state}/V/${state}/AP<</N<</Yes ${on} 0 R/Off ${on + 1} 0 R>>>>${more}>>`
  const fields = [
    field(20, 160, 'Yes', 5),
    field(100, 160, 'Off', 5),
    field(20, 130, 'Off', 7, '/Ff 32768'),
    field(100, 130, 'Yes', 7, '/Ff 32768'),
  ]
  const file = pageFile(
    'BT /F 12 Tf 1 0 0 1 40 162 Tm (Pass) Tj 80 0 Td (Fail) Tj 1 0 0 1 40 132 Tm (Class A) Tj 80 0 Td (Class B) Tj ET',
    '/Font<</F<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>>>',
    [
      look('0.5 0.5 11 11 re s BT /Z 11 Tf 2 2 Td (4) Tj ET'),
      look('0.5 0.5 11 11 re s'),
      look(`${circle(6, 6, 5.5, 's')} ${circle(6, 6, 2.5, 'f')}`),
      look(circle(6, 6, 5.5, 's')),
    ],
    `/Annots[${fields.join('')}]`,
    '',
    '200 200',
  )
  expect(rowsOf(await read(file))).toEqual(['☒ Pass ☐ Fail', '☐ Class A ☒ Class B'])
})

describe('names and values beside each other', () => {
  it('keeps each value with its name and shows a gap before a value', async () => {
    const file = form(
      [
        ['Result', 20, 180],
        ['Rejected', 100, 180],
        ['Reason', 20, 165],
        ['Seal broken', 100, 165],
        ['Repair', 20, 150],
        ['Location', 20, 135],
        ['Building C', 100, 135],
        ['Device', 20, 90],
        ['State', 100, 90],
        ['Alarm', 180, 90],
        ['Fan', 20, 75],
        ['Running', 100, 75],
        ['Pump', 20, 60],
        ['Leak', 180, 60],
        ['Heater', 20, 45],
        ['Stopped', 100, 45],
        ['Too hot', 180, 45],
      ],
      '',
    )
    expect(await shell(file)).toEqual([
      'Result Rejected',
      'Reason Seal broken',
      'Repair [no text]',
      'Location Building C',
      'Device State Alarm',
      'Fan Running',
      'Pump [no text] Leak',
      'Heater Stopped Too hot',
    ])
  })

  it('reads values that start with a colon', async () => {
    const rows = ['Function', 'Reviewed by', 'Place'].flatMap((name, i): Written[] => [
      [name, 20, 180 - 14 * i],
      [`: ${['Team lead', 'Ann Lee', 'Oslo'][i]}`, 120, 180 - 14 * i],
    ])
    expect(rowsOf(await read(form(rows, '')))).toEqual([
      'Function : Team lead',
      'Reviewed by : Ann Lee',
      'Place : Oslo',
    ])
  })

  it('keeps two blocks with the same names apart', async () => {
    const block = (x: number, name: string, city: string): Written[] => [
      ['Name:', x, 180],
      [name, x, 166],
      ['City:', x, 152],
      [city, x, 138],
      ['Role:', x, 124],
      ['Engineer', x, 110],
    ]
    const file = form([...block(20, 'Ann Lee', 'Oslo'), ...block(170, 'Bo Berg', 'Turku')], '')
    expect(rowsOf(await read(file)).join(' ')).toBe(
      'Name: Ann Lee City: Oslo Role: Engineer Name: Bo Berg City: Turku Role: Engineer',
    )
  })

  it('keeps two columns of prose apart', async () => {
    const left = [
      'The pump was tested',
      'at full load and did',
      'not reach its limit.',
      'It was sent back to',
      'the maker in March.',
    ]
    const right = [
      'A second unit came',
      'in April. It passed',
      'all tests and is now',
      'in use at the plant',
      'near the harbor.',
    ]
    const file = form(
      left.flatMap((text, i): Written[] => [
        [text, 20, 180 - 14 * i],
        [right[i] ?? '', 160, 180 - 14 * i],
      ]),
      '',
    )
    expect(rowsOf(await read(file))).toEqual([...left, ...right])
  })
})

it('puts a backslash before words that look like its own marks', async () => {
  const file = form(
    [
      ['=== b.pdf p. 2', 20, 180],
      ['~~45~~ [hidden 31] [? 92] [x] [no text]', 20, 160],
      ['a === b [4] ~5', 20, 140],
    ],
    '',
  )
  expect(await shell(file)).toEqual([
    '\\=== b.pdf p. 2',
    '\\~~45~~ \\[hidden 31] \\[? 92] \\[x] \\[no text]',
    'a === b [4] ~5',
  ])
})
