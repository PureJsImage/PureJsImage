import { type Line, type Phrase, phrases, textOf, type Word } from './lines.ts'
import type { Box } from './places.ts'

/** A dash of an empty cell names no row. */
export const isName = ({ words }: Phrase) => words.some(({ text }) => /[\p{L}\p{N}]/u.test(text))

/** The cells of a page that stand at one height, from left to right. */
export interface Row {
  readonly cells: Phrase[]
  readonly middle: number
  readonly height: number
}

const known = new WeakMap<readonly Line[], Row[]>()

/** The rows of a page. A file can store a table column by column, so its lines are no rows. */
export function rowsOf(lines: readonly Line[]): Row[] {
  const before = known.get(lines)
  if (before) return before
  const rows: Row[] = []
  const middle = ({ box }: Phrase) => box[1] + box[3] / 2
  for (const cell of phrases(lines).sort((a, b) => middle(a) - middle(b))) {
    const row = rows.at(-1)
    // The lines of a heading are joined, and such a cell is as high as all of them.
    if (row && middle(cell) - row.middle < 0.4 * Math.max(row.height, cell.box[3]))
      row.cells.push(cell)
    else rows.push({ cells: [cell], middle: middle(cell), height: cell.box[3] })
  }
  for (const { cells } of rows) cells.sort((a, b) => a.box[0] - b.box[0])
  known.set(lines, rows)
  return rows
}

/** How much two boxes share from left to right. */
export const besides = ([x, , w]: Box, [u, , v]: Box) => Math.min(x + w, u + v) - Math.max(x, u)

const number = /^[-+±<>≤≥~\p{Pd}]?[\d.,]*\d[\d.,]*%?$/u
export const isNumber = ({ text }: Word) => number.test(text)
const hasNumber = ({ cells }: Row) => cells.some(({ words }) => words.every(isNumber))

/** The row and the cell of a word. */
export function cellOf(word: Word, rows: readonly Row[]) {
  for (const [at, { cells }] of rows.entries()) {
    const cell = cells.find(({ words }) => words.includes(word))
    if (cell) return { at, cell }
  }
  return
}

/** The cell of a row that stands above or below another one, unless two of them do. */
function inColumn({ cells }: Row, box: Box) {
  const [first, second] = cells
    .map((cell) => ({ cell, by: besides(cell.box, box) }))
    .filter(({ by }) => by > 0)
    .sort((a, b) => b.by - a.by)
  return first && (second?.by ?? 0) < first.by / 2 ? first.cell : undefined
}

/** The names of columns are no numbers, and all of them are different. */
const couldHead = (row: Row) =>
  !hasNumber(row) && new Set(row.cells.map(({ words }) => textOf(words))).size === row.cells.length

/** A larger gap between two rows, in heights of the text, ends a table. */
const mostGap = 4
const mostRows = 60

/**
 * The heading over a cell: the top row of its table, and a second line of the heading below it. Gives
 * nothing when it is not sure, because a cell of another row would name the wrong thing.
 */
export function headingOf(
  cell: Phrase,
  at: number,
  rows: readonly Row[],
): { readonly text: string; readonly first: Phrase } | undefined {
  const own = rows[at]
  const label = own?.cells[0]
  if (!own || !label) return
  let top = -1
  let titled: Phrase | undefined
  // A word that comes back below, or that the cell has itself, is a value of the table.
  const comesAgain = (text: string, from = top + 1) =>
    rows
      .slice(from, at + 1)
      .some(({ cells }) =>
        cells.some((one) => besides(one.box, cell.box) > 0 && textOf(one.words) === text),
      )
  for (let k = at - 1; k >= Math.max(0, at - mostRows); k--) {
    const [row, below] = [rows[k], rows[k + 1]]
    if (!row || !below) return
    const gap = below.middle - row.middle
    if (gap > mostGap * row.height) break
    // "Model: X" and "Serial: Y" above a table are no headings.
    if (row.cells.some(({ words }) => words.slice(0, -1).some(({ text }) => text.endsWith(':'))))
      break
    if (row.cells.length > 1) {
      if (row.cells.length >= own.cells.length - 1) top = k
      continue
    }
    // One cell alone is a title, or a name with empty cells beside it. Below a title, a new heading
    // can begin.
    const [alone] = row.cells
    if (alone && besides(alone.box, cell.box) <= 0) {
      if (top !== k + 1 || !couldHead(below)) continue
      if (cell.words.every(isNumber)) break
      const name = inColumn(below, cell.box)
      if (name && !comesAgain(textOf(name.words), k + 2)) titled ??= name
      continue
    }
    // Or the second line of a cell, when it stands close to the row above.
    const above = rows[k - 1]
    if (above && above.cells.length > 1 && row.middle - above.middle < 1.4 * gap) return
    break
  }
  const first = rows[top]
  const found = first && inColumn(first, cell.box)
  if (!first || !found || hasNumber(first)) return
  const text = textOf(found.words)
  let [named, words] = [besides(first.cells[0]?.box ?? cell.box, label.box) > 0, text]
  for (let k = top + 1; k < at; k++) {
    const row = rows[k]
    if (!row) break
    const names = besides(row.cells[0]?.box ?? cell.box, label.box) > 0
    // Below the names of all columns, the next row with a name of its own holds values.
    if ((named && names) || hasNumber(row)) break
    named ||= names
    const more = inColumn(row, cell.box)
    if (more) words += ` ${textOf(more.words)}`
  }
  if (titled) return textOf(titled.words) === text ? { text: words, first: found } : undefined
  return comesAgain(text) ? undefined : { text: words, first: found }
}
