import { describe, expect, it } from 'vitest'
import { cite, readTables } from '../src/cite/node.ts'
import { drawn, line, sheet, type Written } from './helpers/cite.ts'

type Cell = string | readonly string[]
const x = [40, 170, 280, 390, 500]
const head = ['Model', 'Current (A)', 'Grid voltage', 'Power (kW)']

/** Rows whose cells can have several lines, with lines between the cells or with white space. */
function page(rows: readonly (readonly Cell[])[], space = false, pitch = 12) {
  const words: Written[] = []
  const lines = [line(40, 740, 500, 740)]
  let y = 740
  for (const row of rows) {
    const cells = row.map((cell) => (typeof cell === 'string' ? [cell] : cell))
    for (const [c, texts] of cells.entries())
      for (const [i, text] of texts.entries())
        words.push([text, (x[c] ?? 0) + 5, y - 14 - i * pitch])
    y -= Math.max(...cells.map(({ length }) => length)) * pitch + 12
    if (!space || row === rows[0]) lines.push(line(40, y, 500, y))
  }
  if (!space) lines.push(...x.map((at) => line(at, y, at, 740)))
  return sheet(words, `0.6 w ${lines.join(' ')}`)
}
const rowsOf = async (file: Uint8Array) =>
  (await readTables(file)).tables.flatMap(({ rows }) =>
    rows.map(({ row, values }) => [row.join(' > '), ...values.map(({ text }) => text)].join(' | ')),
  )
const doubts = async (file: Uint8Array) =>
  (await readTables(file)).tables.flatMap(({ rows }) =>
    rows.map(({ values }) => values.some(({ notes }) => notes.join().includes('the same names'))),
  )

describe('a cell with several lines', () => {
  const rows = [
    head,
    ['Alpha', '209.9', ['3/N/PE,', '220/230V'], '80'],
    ['Beta', '251.0', ['3/N/PE,', '480 V'], '100'],
    ['Gamma', '180.4', '480 V', '150'],
  ]
  const expected = [
    'Alpha | 209.9 | 3/N/PE, 220/230V | 80',
    'Beta | 251.0 | 3/N/PE, 480 V | 100',
    'Gamma | 180.4 | 480 V | 150',
  ]

  it('is one row when no other column has several lines', async () => {
    const file = page(rows)
    expect(await rowsOf(file)).toEqual(expected)
    const { tables } = await readTables(file)
    expect(tables[0]?.rows.every((row) => row.values.every(({ sure }) => sure))).toBe(true)
    const byName = await cite(file, { row: 'Alpha', heading: 'Grid voltage', maxTokens: 64 })
    expect(byName.found).toBe('yes')
    expect(byName.reason).toContain('"3/N/PE, 220/230V"')
    const byText = await cite(file, { find: '220/230V', maxTokens: 64 })
    expect(byText.reason).toContain('in the row "Alpha" under "Grid voltage"')
  })

  it('is one row with more space between its lines too', async () => {
    const file = page(rows, false, 24)
    expect(await rowsOf(file)).toEqual(expected)
    const { found } = await cite(file, { row: 'Alpha', heading: 'Grid voltage', maxTokens: 64 })
    expect(found).toBe('yes')
  })

  it('is one row when white space sets the rows apart', async () => {
    expect(await rowsOf(page(rows, true))).toEqual(expected)
  })

  it('stays several rows when another column has as many lines', async () => {
    const loads = [
      head,
      ['Alpha', ['1.5', '2.5', '3.5'], ['210', '220', '230'], '80'],
      ['Beta', ['1.7', '2.7', '3.7'], ['211', '221', '231'], '100'],
    ]
    expect(
      (await rowsOf(page(loads))).map((row) => row.split(' | ').slice(0, 3).join(' ')),
    ).toEqual([
      'Alpha 1.5 210',
      'Alpha 2.5 220',
      'Alpha 3.5 230',
      'Beta 1.7 211',
      'Beta 2.7 221',
      'Beta 3.7 231',
    ])
  })
})

describe('rows with the same name', () => {
  const table = (names: readonly string[]) => {
    const { words, lines } = drawn([40, 160, 280, 400], 700, [
      ['Part', 'Length', 'Width'],
      ...names.map((name, i) => [name, `${40 + i}.1`, `${70 + i}.2`]),
    ])
    return sheet(words, lines)
  }

  it('have no note when a single name comes again', async () => {
    expect(await doubts(table(['Screw', 'Plate', 'Screw', 'Cover']))).toEqual([
      false,
      false,
      false,
      false,
    ])
    const { tables } = await readTables(table(['Screw', 'Plate', 'Screw', 'Cover']))
    expect(tables[0]?.notes).toContain('2 rows are called "Screw".')
  })

  it('have a note when a block of names comes again, so the name above it is lost', async () => {
    expect(await doubts(table(['Screw', 'Plate', 'Screw', 'Plate', 'Cover']))).toEqual([
      true,
      true,
      true,
      true,
      false,
    ])
  })
})
