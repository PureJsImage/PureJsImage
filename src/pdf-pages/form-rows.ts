import type { Letter } from './words.ts'

/** Words closer than this belong to one cell, as in the heading "File size (kB)". */
export const gutter = 0.84

interface Cell {
  readonly words: readonly Letter[]
  readonly start: number
  readonly end: number
}
interface Column {
  start: number
  end: number
  readonly cells: Cell[]
}
interface Line {
  readonly row: Letter[]
  readonly cells: readonly Cell[]
  readonly base: number
  readonly size: number
}

function cellsOf(row: readonly Letter[]) {
  const cells: Cell[] = []
  let words: Letter[] = []
  const finish = () => {
    const [first, last] = [words[0], words.at(-1)]
    const name = cells.at(-1)
    // A colon between a name and its value belongs to the name.
    if (first === last && name && /^[:：]$/u.test(first?.text ?? '')) {
      cells.pop()
      words = [...name.words, ...words]
    }
    const [start] = words
    if (start && last) cells.push({ words, start: start.start, end: last.end })
    words = []
  }
  for (const word of row) {
    const before = words.at(-1)
    if (before && word.start - before.end > gutter * word.size) finish()
    words.push(word)
  }
  finish()
  return cells
}

/** Put the cells into the columns. The result is undefined when a cell lies in two of them. */
function placed(columns: readonly Column[], { cells, size }: Line): Column[] | undefined {
  // The lists of cells are shared until every cell has its place. They can be long.
  const next: Column[] = columns.map((one) => ({ ...one }))
  const own: (readonly [Column, Cell])[] = []
  for (const cell of cells) {
    const near = next.filter(
      (one) => cell.start < one.end + 0.3 * size && cell.end > one.start - 0.3 * size,
    )
    if (near.length > 1) return
    const column = near[0] ?? { start: cell.start, end: cell.end, cells: [] }
    if (!near.length) next.push(column)
    column.start = Math.min(column.start, cell.start)
    column.end = Math.max(column.end, cell.end)
    own.push([column, cell])
  }
  next.sort((a, b) => a.start - b.start)
  if (next.some((one, i) => i && one.start - (next[i - 1]?.end ?? 0) <= 0.3 * size)) return
  for (const [column, cell] of own) column.cells.push(cell)
  return next
}

const middle = (values: readonly number[]) =>
  values.toSorted((a, b) => a - b)[values.length >> 1] ?? 0
const isLow = ({ words }: Cell) => /^\p{Ll}\p{L}/u.test(words[0]?.text ?? '')
/** How far the last cell stands below the first one, and how much larger or smaller it is. */
function step({ cells, size }: Line) {
  const [a, b] = [cells[0]?.words[0], cells.at(-1)?.words[0]]
  if (!a || !b) return { down: 0, times: 1 }
  return { down: (b.base - a.base) / size, times: Math.max(a.size / b.size, b.size / a.size) }
}
const isBox = ({ words }: Cell) => words.length === 1 && /^[☐☑☒]$/u.test(words[0]?.text ?? '')
const isNumbered = ({ words }: Cell) =>
  words.length > 1 && /^(?:\(?\p{N}{1,2}[.):]?|[^\p{L}\p{N}☐☑☒])$/u.test(words[0]?.text ?? '')

/** A name with its value, such as "Date: 5 May". */
const isValue = ({ words }: Cell) => /^[:：]/u.test(words[0]?.text ?? '')
/** The words up to a colon. */
function nameOf({ words }: Cell) {
  const texts = words.map(({ text }) => text)
  const end = texts.findIndex((text) => /^[:：]|[:：]$/u.test(text))
  return end < 0 ? undefined : texts.slice(0, end + 1).join(' ')
}

/** Whether columns hold names and values and not the lines of a text. */
function isForm(columns: readonly Column[], lines: readonly Line[]) {
  const full = lines.filter(({ cells }) => cells.length > 1)
  if (columns.length < 2 || full.length < 3) return false
  // The names around a figure and the lines of two texts stand side by side only by chance.
  const steps = full.map(step)
  const down = middle(steps.map((one) => one.down))
  if (steps.filter((one) => Math.abs(one.down - down) < 0.12).length < 0.7 * full.length)
    return false
  if (middle(steps.map(({ times }) => times)) > 1.5) return false
  // Two lists beside each other have a number or a bullet before each entry.
  if (columns.every(({ cells }) => cells.filter(isNumbered).length > 0.6 * cells.length))
    return false
  // Two addresses or signatures beside each other have the names in each of them.
  const isMost = (cells: readonly Cell[], is: (cell: Cell) => boolean) =>
    cells.filter(is).length > 0.6 * cells.length
  const names = columns.filter(({ cells }) => !isMost(cells, isValue))
  const isNamed = (column: Column) =>
    isMost(column.cells, (cell) => nameOf(cell) !== undefined) ||
    isMost(columns[columns.indexOf(column) + 1]?.cells ?? [], isValue)
  if (names.length > 1 && names.every(isNamed)) return false
  const isTwice = ({ cells }: Line) => {
    const [own, ...others] = cells.filter((cell) => !isValue(cell)).map(nameOf)
    return own !== undefined && others.length > 0 && others.every((name) => name === own)
  }
  if (full.filter(isTwice).length > 1) return false
  // Short names on almost every line can have a long value. The lines of a text do not have them.
  const [first] = columns
  const isListed =
    first &&
    first.cells.length >= 0.8 * lines.length &&
    middle(first.cells.map((cell) => cell.words.length)) <= 3
  if (
    first &&
    first.cells.filter(({ words }) => words.length > 6).length > 0.2 * first.cells.length
  )
    return false
  return columns.every(({ start, cells }, i) => {
    const next = columns[i + 1]
    const words = middle(cells.map((cell) => cell.words.length))
    const fill = next
      ? middle(cells.map((cell) => cell.end - cell.start)) / (next.start - start)
      : 0
    return (
      cells.filter(isLow).length <= 0.2 * cells.length &&
      words <= (i && isListed ? 12 : 5) &&
      fill < 0.8
    )
  })
}

/** Where a row has no value although others have one: the number of words before each place. */
export const missingIn = new WeakMap<Letter[], readonly number[]>()

/** A name can go on in the next line, and a heading can stand between two rows. */
function findMissing(
  rows: readonly Letter[][],
  columns: readonly Column[],
  lines: readonly Line[],
) {
  const [names, ...values] = columns
  const full = lines.filter(({ cells }) => cells.length > 1)
  // A row without a value makes the distance larger, so the smaller half counts.
  const steps = full.slice(1).map(({ base }, i) => base - (full[i]?.base ?? 0))
  const pitch = steps.toSorted((a, b) => a - b)[(steps.length - 1) >> 1] ?? 0
  const isNext = (a: Line | undefined, b: Line | undefined) =>
    !a || !b || Math.abs(b.base - a.base - pitch) < 0.2 * pitch
  const usual = values.filter(({ cells }) => cells.length >= 0.6 * full.length)
  const at = new Map(rows.map((row, i) => [row, i]))
  /** Whether a word stands there a little higher or lower, such as in the middle of two rows. */
  const isNear = ({ row, base }: Line, { start, end }: Column) => {
    const own = at.get(row) ?? 0
    for (const step of [-1, 1])
      for (let i = own + step; rows[i]; i += step) {
        const [first] = rows[i] ?? []
        if (!first || Math.abs(first.base - base) > 0.9 * pitch) break
        if (rows[i]?.some((word) => word.start < end && word.end > start)) return true
      }
    return false
  }
  const isIn = (cell: Cell, { start, end }: Column) => cell.start < end && cell.end > start
  for (const [i, line] of lines.entries()) {
    const [name, ...others] = line.cells
    const [before, after] = [lines[i - 1], lines[i + 1]]
    if (!names || !name || !isIn(name, names)) continue
    if (!isNext(before, line) || !isNext(line, after)) continue
    const low = after?.cells[0]
    if (isLow(name) || (low && isLow(low)) || /[-,]$/u.test(name.words.at(-1)?.text ?? '')) continue
    // A row that only ends early is clear. A gap before a value is not.
    const end = others.at(-1)?.start ?? (columns.length === 2 ? Infinity : -Infinity)
    const missing = usual.filter(
      (column) =>
        column.start < end && !others.some((cell) => isIn(cell, column)) && !isNear(line, column),
    )
    if (missing.length)
      missingIn.set(
        line.row,
        missing.map(({ start }) => line.row.filter((word) => word.start < start).length),
      )
  }
}

/**
 * Rows of names and values that stay whole, such as those of a form and of a small table without
 * lines. The rows with one cell only are among them.
 */
export function formRows(rows: Letter[][]): ReadonlySet<Letter[]> {
  const whole = new Set<Letter[]>()
  let columns: Column[] = []
  let lines: Line[] = []
  const finish = () => {
    let isWhole = isForm(columns, lines)
    if (!isWhole && (lines.at(-1)?.cells.length ?? 2) < 2) {
      // The text below a form is not a part of it.
      lines.length = lines.findLastIndex(({ cells }) => cells.length > 1) + 1
      isWhole = isForm(columns, lines)
    }
    if (isWhole) {
      for (const { row } of lines) whole.add(row)
      findMissing(rows, columns, lines)
    }
    columns = []
    lines = []
  }
  for (const row of rows) {
    const [first] = row
    if (!first) continue
    const line = { row, cells: cellsOf(row), base: first.base, size: first.size }
    // A check box far from its words says nothing without them.
    if (line.cells.length === 2 && line.cells.some(isBox)) whole.add(row)
    const last = lines.at(-1)
    const isNear = last && line.base - last.base < 4 * Math.max(line.size, last.size)
    let next = isNear ? placed(columns, line) : undefined
    if (!next) {
      finish()
      if (line.cells.length < 2) continue
      // The first row of a form can fit the table above it too.
      const both =
        isNear && last.cells.length > 1 ? placed(placed([], last) ?? [], line) : undefined
      if (both && last) lines.push(last)
      next = both ?? placed([], line)
    }
    if (!next) continue
    columns = next
    lines.push(line)
  }
  finish()
  return whole
}
