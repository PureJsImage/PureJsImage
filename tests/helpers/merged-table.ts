import { line, sheet, sheets, type Written } from './cite.ts'

/** A cell of a table with the rows and columns that it goes over. */
export type Merged = readonly [
  text: string,
  row: number,
  column: number,
  down?: number,
  across?: number,
]

/** Rows of 20 points with lines around each cell. A merged cell has its words in the middle. */
export function mergedTable(x: readonly number[], top: number, cells: readonly Merged[]) {
  const lines: string[] = []
  const words = cells.flatMap(([text, row, column, down = 1, across = 1]): Written[] => {
    const [left = 0, right = 0] = [x[column], x[column + across]]
    const [upper, lower] = [top - 20 * row, top - 20 * (row + down)]
    lines.push(
      line(left, upper, right, upper),
      line(left, lower, right, lower),
      line(left, lower, left, upper),
      line(right, lower, right, upper),
    )
    return text ? [[text, left + 6, (upper + lower) / 2 - 4]] : []
  })
  return { words, lines: lines.join(' ') }
}

const columns = [40, 150, 230, 290, 350, 410, 470]

/** One test and one limit over three loads, with three units under one wide heading. */
export const powerTable = (
  readings: readonly (readonly string[])[] = [
    ['412', '433', '398'],
    ['455', '512', '-'],
    ['', '487', '530'],
  ],
  top = 700,
) =>
  mergedTable(columns, top, [
    ['Test', 0, 0, 2],
    ['Load', 0, 1, 2],
    ['Measured \\(mW\\)', 0, 2, 1, 3],
    ['Limit \\(mW\\)', 0, 5, 2],
    ...['Unit 1', 'Unit 2', 'Unit 3'].map((text, i): Merged => [text, 1, 2 + i]),
    ['Standby power', 2, 0, 3],
    ['500', 2, 5, 3],
    ...['No load', 'Half load', 'Full load'].map((text, i): Merged => [text, 2 + i, 1]),
    ...readings.flatMap((row, i) => row.map((text, j): Merged => [text, 2 + i, 2 + j])),
    ['Start current', 5, 0],
    ['Cold', 5, 1],
    ...['120', '118', '121'].map((text, j): Merged => [text, 5, 2 + j]),
    ['150', 5, 5],
  ])

export const powerReport = (readings?: readonly (readonly string[])[], attrs = '') => {
  const { words, lines } = powerTable(readings)
  const gray = `0.9 g 40 660 430 40 re f 0 g ${lines}`
  return sheet([['Table 1. Power of the lamp', 40, 710], ...words], gray, attrs)
}

/** The same table on two pages. The second one has only rows. */
export const twoPages = () => {
  const first = powerTable()
  const second = mergedTable(columns, 700, [
    ['Leak current', 0, 0],
    ['Hot', 0, 1],
    ...['11', '12', '13'].map((text, j): Merged => [text, 0, 2 + j]),
    ['20', 0, 5],
    ['Run current', 1, 0],
    ['Hot', 1, 1],
    ...['14', '15', '16'].map((text, j): Merged => [text, 1, 2 + j]),
    ['20', 1, 5],
  ])
  return sheets([first, second])
}
