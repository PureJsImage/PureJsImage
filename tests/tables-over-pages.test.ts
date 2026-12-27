import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { readTables } from '../src/cite/node.ts'
import type { PageTable } from '../src/cite/table-types.ts'
import { tablesCommand } from '../src/cli/tables.ts'
import { drawn, line, rowsOfWords, sheets, type Written } from './helpers/cite.ts'

type Rows = readonly (readonly string[])[]
const x = [60, 160, 260, 340, 420, 500]
const head = ['Family', 'Code', 'Minimum', 'Stock', 'Order']

const linesTo = (rows: number) =>
  Array.from({ length: rows }, (_, i) => line(60, 694 - 18 * i, 560, 694 - 18 * i)).join(' ')

/** The header of each page, with its number at the right or at the bottom. */
const header = (page: number, bottom = false): readonly Written[] => [
  ['Parts register', 60, 750],
  ['Warehouse 2', 250, 750],
  [`Page ${page}`, 500, bottom ? 30 : 750],
]
const rowsOf = (names: string, first: number, count: number): Rows =>
  Array.from({ length: count }, (_, i) => [
    i ? '' : names,
    `B-${first + i}`,
    `${20 + (i % 5)}`,
    `${300 + 7 * i}`,
    `${60 - i}`,
  ])

/** A list with a line below each row: headings on the first page only, a name once for several rows. */
const register = (bottom = false) =>
  sheets([
    {
      words: [
        ...header(1, bottom),
        ...rowsOfWords(x, 700, [head, ...rowsOf('Bolt', 1100, 17), ...rowsOf('Nut', 1200, 16)]),
        ['Seal', 60, 88],
        ['B-1300', 160, 88],
        ['continued on next page', 260, 88],
      ],
      lines: linesTo(35),
    },
    {
      words: [
        ...header(2, bottom),
        ['Seal', 60, 700],
        ['B-1300', 160, 700],
        ['continued', 200, 718],
        ...rowsOfWords(x, 700, [
          ['', '', '31', '41', '59'],
          ...rowsOf('', 1301, 20),
          ...rowsOf('Gear', 1400, 14),
        ]),
      ],
      lines: linesTo(35),
    },
    {
      words: [...header(3, bottom), ...rowsOfWords(x, 700, rowsOf('', 1414, 8))],
      lines: linesTo(8),
    },
  ])

const valueIn = (tables: readonly PageTable[], row: string, heading: string) =>
  tables
    .flatMap(({ rows }) => rows)
    .filter((one) => one.row.at(-1) === row)
    .flatMap(({ values }) => values.filter((value) => value.heading.at(-1) === heading))
    .filter(({ text }) => text)

const drawnPages = (
  ...pages: readonly (readonly [top: number, rows: Rows, title?: string | undefined])[]
) =>
  sheets(
    pages.map(([top, rows, title]) => {
      const { words, lines } = drawn(
        [60, ...(rows[0] ?? []).map((_, i) => 160 + 90 * i)],
        top,
        rows,
      )
      return { words: [...words, ...(title ? [[title, 60, top + 8] as const] : [])], lines }
    }),
  )
const readings = (first: number, count: number): Rows =>
  Array.from({ length: count }, (_, i) => [
    `Sample ${first + i}`,
    `${5 + i}.2`,
    `${7 + i}.4`,
    `${90 + i}`,
  ])
const full = 32

describe('a table over several pages', () => {
  it.each([false, true])(
    'leaves the header out and takes headings and names along',
    async (bottom) => {
      const { tables } = await readTables(register(bottom))
      expect(
        tables.map(({ page, headingsOn, goesOnFrom }) => [page, headingsOn, goesOnFrom]),
      ).toEqual([
        [1, undefined, undefined],
        [2, 1, 1],
        [3, 1, 2],
      ])
      for (const { columns, title } of tables) {
        expect(columns.flat()).toEqual(['Code', 'Minimum', 'Stock', 'Order'])
        expect(title).toBeUndefined()
      }
      expect(tables.flatMap(({ rows }) => rows)).toHaveLength(77)
      expect(valueIn(tables, 'B-1421', 'Stock')).toMatchObject([
        { text: '349', row: ['Gear', 'B-1421'], heading: ['Stock'] },
      ])
      // This one stands on both sides of the break.
      expect(tables[0]?.rows.at(-1)).toMatchObject({ row: ['Seal', 'B-1300'], goesOnTo: 2 })
      expect(tables[1]?.rows[0]).toMatchObject({ row: ['Seal', 'B-1300'], startsOn: 1 })
    },
  )

  it('gives the same names when one page is read', async () => {
    const file = register()
    const [all, page] = [await readTables(file), await readTables(file, { page: 3 })]
    expect(page.tables).toEqual(all.tables.slice(2))
  })

  it('writes one line for each row, with the columns of the page', async () => {
    const folder = await mkdtemp(join(tmpdir(), 'purejsimage-pages-'))
    try {
      const path = join(folder, 'parts.pdf')
      await writeFile(path, register())
      const csv = String(await tablesCommand([path, '--csv'], new AbortController().signal))
      const [first, ...lines] = csv.split('\r\n')
      expect(first).toBe('page,Family,Code,Minimum,Stock,Order,sure,notes')
      expect(lines.filter((one) => /^\d/u.test(one))).toHaveLength(76)
      expect(lines.filter((one) => one.includes('B-1300'))).toEqual([
        expect.stringMatching(/^1,Seal,B-1300,31,41,59,/u),
      ])
      expect(lines.filter((one) => one.endsWith(',yes,'))).toHaveLength(76)
    } finally {
      await rm(folder, { recursive: true, force: true })
    }
  })

  it('takes the headings of a table with lines when its columns are the same', async () => {
    const { tables } = await readTables(
      drawnPages(
        [720, [['Name', 'Before', 'After', 'Load'], ...readings(1, full)], 'Table 1. Losses'],
        [720, readings(full + 1, 9)],
      ),
    )
    expect(tables[1]).toMatchObject({ page: 2, headingsOn: 1, title: 'Table 1. Losses' })
    expect(valueIn(tables, 'Sample 41', 'After')).toMatchObject([{ text: '15.4', sure: true }])
  })

  it.each<{ name: string; top: number; rows: Rows; title?: string }>([
    { name: 'one column more', top: 720, rows: readings(33, 9).map((row) => [...row, '3']) },
    { name: 'one column less', top: 720, rows: readings(33, 9).map((row) => row.slice(0, 3)) },
    { name: 'a title of its own', top: 700, rows: readings(33, 9), title: 'Table 2. Gains' },
    {
      name: 'headings of its own',
      top: 720,
      rows: [['Name', 'Voltage', 'Current', 'Load'], ...readings(33, 9)],
    },
    {
      name: 'words in place of numbers',
      top: 720,
      rows: readings(33, 9).map(([a = '']) => [a, 'open', 'shut', 'red']),
    },
  ])('takes no heading for a table with $name', async ({ top, rows, title }) => {
    const { tables } = await readTables(
      drawnPages(
        [720, [['Name', 'Before', 'After', 'Load'], ...readings(1, full)], 'Table 1. Losses'],
        [top, rows, title],
      ),
    )
    const others = tables.filter(({ page }) => page === 2).flatMap(({ rows }) => rows)
    const wrong = others
      .flatMap(({ values }) => values)
      .filter(({ sure, heading }) => sure && heading.some((name) => /Before|After/u.test(name)))
    expect(others.length).toBeGreaterThan(0)
    expect(wrong).toEqual([])
  })

  it('ends a table in the middle of a page and starts another one below it', async () => {
    const first = drawn([60, 160, 250, 340, 430], 720, readings(33, 5))
    const second = drawn([60, 160, 250, 340, 430], 540, [
      ['Part', 'Mass', 'Width', 'Depth'],
      ['Lid', '12', '40', '8'],
      ['Frame', '55', '61', '9'],
    ])
    const top = drawn([60, 160, 250, 340, 430], 720, [
      ['Name', 'Before', 'After', 'Load'],
      ...readings(1, full),
    ])
    const { tables } = await readTables(
      sheets([
        top,
        {
          words: [...first.words, ...second.words, ['Table 2. Sizes', 60, 548]],
          lines: `${first.lines} ${second.lines}`,
        },
      ]),
    )
    expect(valueIn(tables, 'Sample 37', 'Load')).toMatchObject([{ text: '94' }])
    expect(valueIn(tables, 'Frame', 'Width')).toMatchObject([{ text: '61', sure: true }])
    expect(tables.at(-1)).not.toHaveProperty('goesOnFrom')
  })

  it('keeps headings and rows that are printed again on each page', async () => {
    const page = (number: number) => ({
      words: [
        ...header(number),
        // Headings in the middle of columns that start at the left.
        ...rowsOfWords([90, 190, 455], 700, [['Town', 'Phone', 'Site']]),
        ...rowsOfWords(
          [60, 160, 400],
          682,
          ['Aston', 'Barton', 'Corby', 'Dover', 'Epsom'].map((town, i) => [
            `${town} ${number}`,
            `(0800) 555-01${number}${i}`,
            'www.town.example',
          ]),
        ),
      ],
      lines: linesTo(6),
    })
    const { tables } = await readTables(sheets([page(1), page(2), page(3), page(4)]))
    expect(tables.map(({ columns }) => columns.flat())).toEqual(
      Array.from({ length: 4 }, () => ['Phone', 'Site']),
    )
  })
})
