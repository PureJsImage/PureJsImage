import { describe, expect, it } from 'vitest'
import { Surroundings } from '../src/cite/context.ts'
import { placed } from '../src/cite/direction.ts'
import { readTables } from '../src/cite/node.ts'
import { Paper } from '../src/cite/paper.ts'
import { modelsOf } from '../src/cite/table-model.ts'
import { drawn, line, sheet, type Written } from './helpers/cite.ts'

const models = ['Model S', 'Model M', 'Model L']
const read = async (file: Uint8Array) => {
  const { tables } = await readTables(file)
  return tables.flatMap(({ rows }) =>
    rows.map(({ row, values }) => [
      row.join(' > '),
      ...values.flatMap(({ isName, heading, text }) =>
        isName ? [] : `${heading.join(' > ')}: ${text}`,
      ),
    ]),
  )
}
const under = (texts: readonly string[]) => models.map((name, i) => `${name}: ${texts[i]}`)

/** Rows of 11 points with lines between the columns, but not through a cell that goes over all. */
function lowRows() {
  const x = [40, 100, 180, 270, 360, 450] as const
  const at = (row: number) => 700 - 11 * row
  const cells = [
    ['', '', ...models],
    ['Frame', 'Length', '410 mm', '430 mm', '450 mm'],
    ['', 'Net weight', '8.6 kg', '9.0 kg', '9.6 kg'],
    ['', 'Load', '50 kg', '55 kg', '60 kg'],
    ['', 'Colour', '', 'Black and grey', ''],
    ['', 'Rating', '', 'IPX4', ''],
    ['Power', 'Cell', 'T2504-A', 'T2504-B', 'T2506-B'],
    ['', 'Voltage', '', '21.6 V', ''],
    ['', 'Energy', '55.0 Wh', '56.0 Wh', '110 Wh'],
  ]
  const isWide = ([, , first]: readonly string[]) => !first
  const words = cells.flatMap((row, i) =>
    row.flatMap((text, j): Written[] => {
      const left = (x[j] ?? 0) + (j < 2 ? 4 : isWide(row) ? 22 : 14)
      return text ? [[text, left, at(i + 1) + 2.5]] : []
    }),
  )
  const lines = [
    ...[...cells, []].map((_, i) => line([0, 1, 6, 9].includes(i) ? 40 : 100, at(i), 450, at(i))),
    ...[40, 100, 180, 450].map((left) => line(left, at(9), left, 700)),
    ...cells.flatMap((row, i) =>
      isWide(row) ? [] : [270, 360].map((left) => line(left, at(i + 1), left, at(i))),
    ),
  ]
  return sheet(words, lines.join(' '))
}

describe('a row of names between rows of numbers', () => {
  it('is no line of headings for the values above it', async () => {
    const paper = await Paper.open(lowRows(), {})
    const grid = await paper.grid(1)
    const words = placed((await paper.text(1)).words, grid)
    const [first] = words
    if (!first) throw new Error('The page has no words.')
    const { look } = await new Surroundings(paper, 1, grid, words).look(0, first)
    const values = modelsOf(look).flatMap(({ rows }) => rows.flatMap(({ values }) => values))
    expect(values.length).toBeGreaterThan(20)
    for (const { cell, table } of values)
      for (const heading of table.headings) {
        expect(heading.y + heading.height).toBeLessThan(cell.y + cell.height)
        expect(models).toContain(heading.text)
      }
    const rows = await read(lowRows())
    expect(rows).toContainEqual(['Frame > Length', ...under(['410 mm', '430 mm', '450 mm'])])
    expect(rows).toContainEqual(['Power > Voltage', ...under(['21.6 V', '21.6 V', '21.6 V'])])
    expect(rows).toHaveLength(8)
  })

  it('has its own values, and its first codes are no part of its name', async () => {
    const file = (codes: readonly string[]) => {
      const { words, lines } = drawn(
        [40, 100, 190, 290, 390, 490],
        700,
        [
          ['', '', ...models],
          ['Frame', 'Length', '410 mm', '430 mm', '450 mm'],
          ['', 'Net weight', '8.6 kg', '9.0 kg', '9.6 kg'],
          ['', 'Load', '50 kg', '55 kg', '60 kg'],
          ['Power', 'Cell', ...codes],
          ['', 'Energy', '55.0 Wh', '56.0 Wh', '110 Wh'],
        ],
        [
          [1, 0],
          [2, 0],
          [4, 0],
        ],
      )
      return sheet(words, lines)
    }
    for (const codes of [
      ['T2504-A', 'T2504-B', 'T2506-B'],
      ['T2504-A', 'T2504-A', 'T2506-B'],
    ])
      expect(await read(file(codes))).toContainEqual(['Power > Cell', ...under(codes)])
  })
})
