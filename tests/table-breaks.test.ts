import { describe, expect, it } from 'vitest'
import { readTables } from '../src/cite/node.ts'
import { CsvTable } from '../src/cli/table-csv.ts'
import { drawn, line, sheets, type Written } from './helpers/cite.ts'

type Rows = readonly (readonly string[])[]
const x = [20, 140, 240, 340]
const head = ['Port', 'Power', 'Limit']
const high = 130

/** Small pages with a drawn table that fills each of them. A single text is a title above the rows. */
const pages = (...all: readonly Rows[]) =>
  sheets(
    all.map((rows) => {
      const [first = [], ...others] = rows
      const [title] = first.length === 1 ? first : []
      const own = title ? others : rows
      const top = high - (title ? 30 : 10)
      const { words, lines } = drawn(x.slice(0, (own[0]?.length ?? 0) + 1), top, own)
      return { words: title ? [...words, [title, 20, top + 8] as const] : words, lines }
    }),
    `400 ${high}`,
  )

const read = async (file: Uint8Array) => {
  const { tables } = await readTables(file)
  return tables.map(({ page, headingsOn, rows }) => ({
    page,
    headingsOn,
    cells: rows.flatMap(({ row, group, values }) =>
      values.flatMap(({ text, heading, sure, notes }) =>
        text
          ? [
              {
                text,
                names: [group, ...row, '|', ...heading].filter(Boolean).join(' '),
                sure,
                notes,
              },
            ]
          : [],
      ),
    ),
  }))
}
type Read = Awaited<ReturnType<typeof read>>
const cell = (tables: Read, text: string) =>
  tables.flatMap(({ cells }) => cells).filter((one) => one.text === text)

describe('two tables on two pages', () => {
  it('are two when the second one has a title and the first one has none', async () => {
    const tables = await read(
      pages(
        [
          head,
          ['Port A1', '10.2', '10.7'],
          ['Port A2', '11.2', '11.7'],
          ['Port A3', '12.2', '12.7'],
        ],
        [['Table 2. Antenna B'], ['Port', 'Limit', 'Power'], ['Port B1', '20.2', '20.7']],
      ),
    )
    expect(cell(tables, '20.2')).toMatchObject([{ names: 'Port B1 | Limit' }])
    expect(tables.at(-1)?.headingsOn).toBeUndefined()
  })

  it('do not share headings when the first line of the second one has other ones', async () => {
    const tables = await read(
      pages(
        [
          ['Port', 'Low', 'High'],
          ['Port A1', '10.2', '10.7'],
          ['Port A2', '11.2', '11.7'],
        ],
        [
          ['Port', '2100', '2600'],
          ['Port B1', '20.2', '20.7'],
          ['Port B2', '21.2', '21.7'],
        ],
      ),
    )
    for (const { names } of [...cell(tables, '20.2'), ...cell(tables, '2100')])
      expect(names).not.toContain('Low')
  })
})

describe('a table that goes on', () => {
  const start: Rows = [head, ...[1, 2, 3].map((i) => [`Port A${i}`, `1${i}.2`, `1${i}.7`])]

  it('asks for a check when the numbers start over without headings or a continuation mark', async () => {
    const next = [
      ['Port B1', '20.2', '20.7'],
      ['Port B2', '21.2', '21.7'],
    ]
    const { tables } = await readTables(pages(start.slice(0, 3), next))
    expect(tables.at(-1)).toMatchObject({
      headingsOn: 1,
      notes: [expect.stringContaining('Check that this is the same table')],
    })
    const marked = await readTables(pages(start.slice(0, 3), [['Continued'], ...next]))
    expect(marked.tables.at(-1)?.notes.join(' ')).not.toContain('Check that this is the same table')
  })

  it('keeps its headings when a column is empty on the next page', async () => {
    const tables = await read(
      pages(
        start,
        [1, 2, 3, 4].map((i) => [`Port B${i}`, '', `2${i}.7`]),
      ),
    )
    for (const i of [1, 2, 3, 4])
      expect(cell(tables, `2${i}.7`)).toMatchObject([{ names: `Port B${i} | Limit` }])
  })

  it('keeps the warning of a heading that is crossed out', async () => {
    const [first, second] = [
      start,
      [
        ['Port B1', '20.2', '20.7'],
        ['Port B2', '21.2', '21.7'],
      ],
    ].map((rows) => drawn(x, high - 10, rows))
    if (!first || !second) throw new Error('Two pages are needed.')
    const strike = line(144, high - 20.5, 178, high - 20.5)
    const tables = await read(
      sheets([{ ...first, lines: `${first.lines} ${strike}` }, second], `400 ${high}`),
    )
    expect(cell(tables, '20.2')).toMatchObject([
      { names: 'Port B1 | Power', sure: false, notes: [expect.stringContaining('On page 1: ')] },
    ])
    expect(cell(tables, '20.7')).toMatchObject([{ names: 'Port B1 | Limit', sure: true }])
  })

  it.each<{ last: readonly string[]; first: readonly string[]; cut: string }>([
    { last: ['Transmis-', '14.2', ''], first: ['sion 1', '', '24.7'], cut: '24.7' },
    { last: ['Transmis-', '14.2', '14.7'], first: ['sion 1', '', ''], cut: '' },
  ])('has a note when the break cuts the name $last.0', async ({ last, first, cut }) => {
    const tables = await read(
      pages([...start, last], [first, ['Port B1', '20.2', '20.7'], ['Port B2', '21.2', '21.7']]),
    )
    expect(cell(tables, '14.2')).toMatchObject([
      { sure: false, notes: [expect.stringContaining('"sion 1"')] },
    ])
    if (cut) expect(cell(tables, cut)).toMatchObject([{ sure: false }])
    expect(cell(tables, '20.2')).toMatchObject([{ names: 'Port B1 | Power', sure: true }])
  })

  it('says once in a CSV where its headings stand', async () => {
    const { tables } = await readTables(pages(start, [['Port B1', '20.2', '20.7']]))
    const csv = new CsvTable()
    csv.add('a.pdf', tables, () => undefined)
    const lines = csv.text(false, false).split('\r\n')
    expect(lines.filter((one) => one.includes('headings'))).toEqual([
      ',,,,,The headings on page 2 are those of page 1.',
    ])
  })
})

it('keeps a row whose number grows by one from page to page', async () => {
  const page = (letter: string, i: number): Rows => [
    head,
    ['Reference', `10${i}`, ''],
    [`Port ${letter}1`, `${i}1.2`, `${i}1.7`],
    [`Port ${letter}2`, `${i}2.2`, `${i}2.7`],
  ]
  const tables = await read(pages(page('A', 1), page('B', 2), page('C', 3)))
  for (const i of [1, 2, 3])
    expect(cell(tables, `10${i}`)).toMatchObject([{ names: 'Reference | Power', sure: true }])
})

it('leaves out a page number that stands in the header of each page', async () => {
  const page = (letter: string, i: number) => {
    const { words, lines } = drawn(x, 100, [
      ['Port', 'Power', 'Limit'],
      [`Port ${letter}1`, `${i}1.2`, `${i}1.7`],
      [`Port ${letter}2`, `${i}2.2`, `${i}2.7`],
    ])
    const top: Written[] = [
      ['Test report', 26, 118],
      [`${i + 4}`, 320, 118],
    ]
    return { words: [...top, ...words], lines }
  }
  const tables = await read(sheets([page('A', 1), page('B', 2), page('C', 3)], `400 ${high}`))
  expect(tables).toHaveLength(3)
  for (const { cells } of tables)
    expect(cells.map(({ names }) => names).join()).not.toContain('Test')
  for (const i of [5, 6, 7]) expect(cell(tables, `${i}`)).toEqual([])
})
