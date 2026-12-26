import { bottomOf, holdsX, middleX, middleY, ranked, rightOf, shared, spanOf } from './boxes.ts'
import { type Cell, hasNumber, isYear, type Line } from './cells.ts'
import { goesOn } from './headings.ts'
import type { Table } from './rows.ts'

const key = (line: Line) => line.cells.map(({ text }) => text.toLowerCase()).join('|')

export interface Heads {
  readonly lines: readonly Line[]
  readonly first: number
  /** Set when nothing marks the headings. */
  readonly guess: boolean
}

/** The lines of the headings that belong to a row: the nearest block above it. */
export function headingLines(table: Table): Heads {
  const { lines, at, numeric } = table
  const none = { lines: [], first: at, guess: false }
  const top = lines.findIndex(({ cells }) => cells.length > 1)
  const count = new Map<string, number>()
  for (const line of lines) count.set(key(line), (count.get(key(line)) ?? 0) + 1)
  const again = (line: Line | undefined) => !!line && (count.get(key(line)) ?? 0) > 1
  /** Whether an earlier line is a row, so that a heading here would be a second one. */
  const later = (index: number) =>
    lines
      .slice(0, index)
      .some(
        (line, i) =>
          table.kind(line) === 'body' &&
          !marksHeading(line, lines.slice(Math.max(0, i - 3), i), table),
      )
  // A table that starts with a row of numbers can have rows of words, such as "Scan type | Active".
  const plain = top >= 0 && table.kind(lines[top] ?? { y: 0, height: 0, cells: [] }) === 'body'
  // A single number in thick letters is a value, as in the first entry of a contents page.
  const values = ({ cells }: Line) => cells.filter(({ value }) => value).length
  /** The first lines of a table can be numbers with a line below them, as in "Hours | 1 | 2 | 4". */
  const standsFirst = (index: number) => {
    if (index < top || !lines.slice(top, index + 1).every((_, i) => table.stands(top + i)))
      return false
    // With lines between the rows too, the first of them is a row like the others.
    const below = lines.slice(index + 1, index + 9).map((_, i) => table.ruleBelow(index + 1 + i))
    return below.length > 2 && below.filter((ruled) => ruled).length < 0.2 * below.length
  }
  let last = -1
  let guess = false
  if (numeric.size) {
    for (let i = at - 1; i >= 0 && last < 0; i--) {
      const line = lines[i]
      if (!line || table.runsAcross(line) || line.cells.some(({ led }) => led)) continue
      if (countsOn(line, lines[i + 1]) || isPair(line)) continue
      const kind = table.kind(line)
      if (kind === 'heading') {
        // Words in a column of numbers can be a remark in a row. A second heading looks like one.
        const words = line.cells.filter(({ value }) => !value).length
        // In a list of names and values, words such as "Passive" are values too.
        const second =
          !later(i) ||
          (!line.cells.some(hasNumber) &&
            ((table.stands(i) && line.cells.length > 1 && table.columns.length > 2) ||
              (!plain && (again(line) || (words > 2 && words === line.cells.length)))))
        if (second) last = i
      } else if (kind === 'body' && values(line) > 1 && standsFirst(i)) last = i
    }
  }
  const isEntry = !!lines[top]?.cells.some(({ led }) => led)
  if (last < 0 && !numeric.size && top >= 0 && top < at && !isEntry) {
    // A table of words. The nearest line that stands out is its heading.
    for (let i = at - 1; i >= top && last < 0; i--)
      if ((lines[i]?.cells.length ?? 0) > 1 && (again(lines[i]) || (i === top && table.stands(i))))
        last = i
    if (last < 0 && table.columns.length > 2 && lines.length > 2) {
      last = top
      guess = true
    }
  }
  // A name in a line of its own below the headings of all columns starts a group of rows.
  const over = lines[last - 1]
  if (
    lines[last]?.cells.length === 1 &&
    over &&
    over.cells.length === table.columns.length &&
    table.ruleBelow(last - 1)
  )
    last--
  if (last < 0) return none
  let first = last
  while (first > 0) {
    const line = lines[first - 1]
    if (!line || table.runsAcross(line)) break
    const above = lines.slice(Math.max(0, first - 4), first - 1)
    if (
      table.kind(line) === 'body' &&
      !endsHeading(line, above.at(-1), table) &&
      !marksHeading(line, above, table) &&
      !(values(line) > 1 && standsFirst(first - 1))
    )
      break
    if (!numeric.size && (guess || !table.stands(first - 1))) break
    // The end of a text or a caption stands alone, and farther away than the lines of the headings.
    const gap = (lines[first]?.y ?? 0) - bottomOf(line)
    if (line.cells.length === 1 && table.kind(line) === 'other' && gap > 0.9 * table.look.letters)
      break
    first--
  }
  // Phrases such as "About 1500 sheets" below a full line of headings are the first row.
  const full = lines.findIndex(
    ({ cells }, i) =>
      i >= first &&
      i < last &&
      cells.length >= table.columns.length &&
      !cells.some(({ text }) => /\d/u.test(text)),
  )
  if (full >= 0) {
    // A heading that goes on, such as "at 3 m", starts with a small letter and has no name before it.
    const next = lines.findIndex((line, i) => {
      const phrases = line.cells.filter((cell) => hasNumber(cell) && !/^\p{Ll}/u.test(cell.text))
      const name = table.cellIn(line, table.columnAt(middleX(lines[full]?.cells[0] ?? noArea)))
      return i > full && phrases.length > (name ? 0 : 1)
    })
    if (next > 0 && next <= last) last = next - 1
  }
  return { lines: lines.slice(first, last + 1), first, guess }
}

const noArea = { x: 0, y: 0, width: 0, height: 0 }

/** Whether a line is a row of a form, as in "Color: | Blue". */
const isPair = ({ cells: [name, ...others] }: Line) =>
  others.length === 1 && /\p{L}:$/u.test(name?.text ?? '')

/** Whether the first cells of two lines count the rows, as in "2.1" and "2.2". */
function countsOn(line: Line, next: Line | undefined) {
  const [, before, number] = /^(\D*(?:\d+\.)*)(\d+)\.?$/u.exec(line.cells[0]?.text ?? '') ?? []
  const [, same, after] = /^(\D*(?:\d+\.)*)(\d+)\.?$/u.exec(next?.cells[0]?.text ?? '') ?? []
  return !!number && before === same && Number(after) === Number(number) + 1
}

/** Whether the only numbers of a line are years and those of wrapped names, as in "Phase" over "2". */
function marksHeading({ cells }: Line, above: readonly Line[], { look: { letters } }: Table) {
  const isEnd = (cell: Cell) =>
    /^\d$/u.test(cell.text) &&
    above.some((line) =>
      line.cells.some(
        (one) =>
          (!one.value || isYear(one.text)) &&
          Math.abs(cell.y - bottomOf(one)) < 0.4 * letters &&
          one.x <= cell.x + 1 &&
          rightOf(one) >= rightOf(cell) - 1,
      ),
    )
  return cells.some(isEnd) && cells.every((cell) => !cell.value || isYear(cell.text) || isEnd(cell))
}

/** Whether a lone number is the last line of a heading, as in "Three months ended June" and "30". */
function endsHeading({ cells: [only, ...others] }: Line, above: Line | undefined, table: Table) {
  if (!only || others.length || !above || above.cells.some(({ value }) => value)) return false
  const { letters } = table.look
  return above.cells.some(
    (cell) =>
      only.y - bottomOf(cell) < 0.6 * letters &&
      cell.words.length > 1 &&
      Math.abs(middleX(cell) - middleX(only)) < letters,
  )
}

/** A heading with more words than that is a note or a sentence. */
const mostHeading = 14

/**
 * Whether something ties the headings to the column of a place. Notes on a drawing or in a form can
 * stand above a number by chance. Then no heading is better than a wrong one.
 */
export function areTied(
  table: Table,
  { lines: heads, first }: Heads,
  headings: readonly Cell[],
  x: number,
) {
  const { columns, look } = table
  if (headings.some(({ words, text }) => words.length > mostHeading || /^[•●▪■◦‣]/u.test(text)))
    return false
  const column = table.columnAt(x)
  const named = columns.filter((_, i) => heads.some((line) => table.cellIn(line, i))).length
  const last = first + heads.length - 1
  const marked = table.stands(last) || table.ruleBelow(last)
  const rows = table.rows(last + 1)
  const cells = rows.flatMap((line) => table.cellIn(line, column) ?? [])
  if (marked && (named > 1 || cells.length > 1)) return true
  const [row, ...more] = rows
  if (row && !more.length && row.cells.length > 2) {
    // A single row has a heading right above each of its cells.
    const names = heads.flatMap((line) => line.cells)
    return row.cells.every((cell) =>
      names.some(
        (name) =>
          Math.min(
            Math.abs(name.x - cell.x),
            Math.abs(rightOf(name) - rightOf(cell)),
            Math.abs(middleX(name) - middleX(cell)),
          ) <
          0.5 * look.letters,
      ),
    )
  }
  if (named < 2 || cells.length < 2) return false
  // Values below each other start, end or have their middle at one place, apart from a few of them.
  const spread = (values: readonly number[]) =>
    (ranked(values, 0.95) ?? 0) - (ranked(values, 0.1) ?? 0)
  const off = Math.min(
    spread(cells.map(({ x }) => x)),
    spread(cells.map(rightOf)),
    spread(cells.map(middleX)),
  )
  return off < 0.8 * look.letters
}

/** Whether a heading is only a unit, or starts with a small letter and the ones beside it do not. */
export function isRest({ text }: Cell, lines: readonly Line[]) {
  const others = lines
    .flatMap(({ cells }) => cells)
    .filter((cell) => /^\p{Lu}\p{Ll}/u.test(cell.text))
  return /^\(/u.test(text) || (/^\p{Ll}{3}/u.test(text) && others.length > 2)
}

/**
 * Whether a cell that stands alone above the headings names the whole table. It is a heading of some
 * columns when a line under it says so, or when it is centered over the columns with values.
 */
export function namesTable(
  cell: Cell,
  { lines, columns, numeric, look: { rules, letters } }: Table,
) {
  const cells = lines.flatMap((line) => (line.cells.length > 1 ? line.cells : []))
  const from = Math.min(...cells.map(({ x }) => x))
  const to = Math.max(...cells.map(rightOf))
  const x = middleX(cell)
  const under = rules.across.some(
    ({ at, from: start, to: end }) =>
      at > middleY(cell) &&
      at < bottomOf(cell) + 0.8 * letters &&
      start <= x &&
      end >= x &&
      end - start < 0.92 * (to - from),
  )
  // "Output power" over "(dBm)" goes on below.
  const next = lines[lines.findIndex(({ cells }) => cells.includes(cell)) + 1]
  const further = next?.cells.some(
    (one) =>
      (goesOn(cell.text, one.text) || /^\(/u.test(one.text)) &&
      shared(spanOf(one), spanOf(cell)) > 0,
  )
  if (further) return false
  const single = columns.find((span, index) => numeric.has(index) && holdsX(span, x))
  if (under || (single && cell.x > single.from && rightOf(cell) < single.to)) return false
  const held = columns.filter((_, column) => numeric.has(column))
  const own = held.length > 1 && { from: held[0]?.from ?? from, to: held.at(-1)?.to ?? to }
  if (!own) return true
  const off = Math.abs(x - (Math.max(own.from, from) + Math.min(own.to, to)) / 2)
  return off > 0.1 * (to - from) || Math.abs(x - (from + to) / 2) < off
}
