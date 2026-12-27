import type { Area } from '../engine/types.ts'
import { bottomOf, holdsX, median, middleX, middleY, ranked, type Span } from './boxes.ts'
import { type Cell, cellOf } from './cells.ts'
import { remembered } from './once.ts'
import type { Table } from './rows.ts'
import { middleTo, runsOf } from './runs.ts'
import { boxOf } from './zone.ts'

/** A name with all of its lines, and the rows that it holds for. */
interface Name {
  readonly cell: Cell
  readonly rows: readonly number[]
}

interface Found {
  readonly cell: Cell
  /** Index of the row of values in the same line, or -1. */
  readonly row: number
  /** The line has words in a column of values, as in "Model | BF 17". */
  readonly isFilled?: boolean
}

const startsLow = (text: string) => /^(?:[(&/,]|\p{Ll})/u.test(text)
const staysOpen = (text: string) =>
  /(?:[-\u2010\u00ad,&/(]|\b(?:of|and|the|for|to|in|with|per|or|at|by|a|an))$/u.test(text)
const isRoman = (text: string) => /^[IVX]+$/u.test(text)
const goesOn = (a: Found, b: Found) =>
  startsLow(b.cell.text) ||
  staysOpen(a.cell.text) ||
  (isRoman(b.cell.text) && !isRoman(a.cell.text))

/** Letters below each other, as in names of groups in Asian tables. */
const isUpright = (cells: readonly Found[]) =>
  cells.length > 1 &&
  cells.every(({ cell }) =>
    /^[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af\uff21-\uff3a]$/u.test(cell.text),
  )

/** Boxes of the values of each row. Names beside them can have more lines. */
function valuesOf(table: Table, body: number): readonly Area[] {
  return table.rows(body).map((row) => {
    const cells = row.cells.filter(
      (cell) => cell.value && table.numeric.has(table.columnAt(middleX(cell))),
    )
    return cellOf((cells.length ? cells : row.cells).flatMap(({ words }) => words))
  })
}

const known = remembered<Table, readonly Name[]>()

/** The names in one column, for the rows of values of a table. */
export const namesIn = (table: Table, column: number, body: number): readonly Name[] =>
  known(table, `${column} ${body}`, () => namesOf(table, column, body))

function namesOf(table: Table, column: number, body: number): readonly Name[] {
  const { rules, letters } = table.look
  const span = table.columns[column]
  if (!span || column > 8) return []
  const rows = valuesOf(table, body)
  const end = Math.max(...rows.map(bottomOf))
  /** "1 Measured with the short cable." below the table names no rows. */
  const isFootnote = ({ text, words, y }: Cell) => y > end && words.length > 3 && /\.$/u.test(text)
  const cells = table.lines
    .slice(body)
    .flatMap((line) => {
      const isFilled = [...table.numeric].some((i) => i !== column && table.cellIn(line, i))
      return line.cells
        .filter((cell) => holdsX(span, middleX(cell)) && !isFootnote(cell))
        .map((cell) => ({ cell, isFilled }))
    })
    .sort((a, b) => a.cell.y - b.cell.y)
    .map(({ cell, isFilled }): Found => {
      const row = rows.findIndex(
        (one) => Math.abs(middleY(one) - middleY(cell)) < 0.3 * Math.max(one.height, cell.height),
      )
      return { cell, row, isFilled }
    })
  // The names of groups stand left of another column of names.
  const isGroup = column + 1 < table.columns.length && !table.numeric.has(column + 1)
  const names: Name[] = []
  const open: Found[] = []
  const boxed = new Map<string, Found[]>()
  for (const found of cells) {
    const { top, bottom } = boxOf(rules, { ...found.cell, x: middleX(found.cell) - 1, width: 2 })
    // At the end of a page no line can stand below the last name of a column with lines.
    const isLast =
      !!top && !bottom && boxed.size > 1 && [...boxed.keys()].at(-1)?.endsWith(` ${top.at}`)
    if (!top || (!bottom && !isLast)) {
      open.push(found)
      continue
    }
    const key = `${top.at} ${bottom?.at ?? end + 1}`
    boxed.set(key, [...(boxed.get(key) ?? []), found])
  }
  const steps = rows.slice(1).map((row, i) => middleY(row) - middleY(rows[i] ?? row))
  const step = Math.max(0.85 * (median(steps) ?? Infinity), 1.5 * letters)
  const isAlone = ({ row, isFilled }: Found) => row < 0 && !isFilled
  /** A name a whole row above or below the row is that of a group. The lines of one name are closer. */
  const nameIn = (inside: readonly Found[]) => {
    const isFar = (a: Found | undefined, b: Found | undefined) =>
      !!a && !!b && middleY(b.cell) - middleY(a.cell) > step
    const from = inside.findLastIndex((one, i) => isAlone(one) && isFar(one, inside[i + 1])) + 1
    const to = inside.findIndex((one, i) => i > from && isAlone(one) && isFar(inside[i - 1], one))
    return inside.slice(from, to < 0 ? inside.length : to)
  }
  for (const [key, inside] of boxed) {
    const [top = 0, bottom = 0] = key.split(' ').map(Number)
    const own = rows.flatMap((row, i) => (middleY(row) > top && middleY(row) < bottom ? [i] : []))
    // Between two lines of the drawing there is one name, or a list with one line for each row.
    const list =
      own.length > 1 &&
      !isUpright(inside) &&
      (chained(inside, table, rows, isGroup).length > 1 ||
        cells.some((found) => own.includes(found.row) && !inside.includes(found)))
    if (list || !own.length) open.push(...inside)
    else {
      const lines = own.length > 1 ? inside : nameIn(inside)
      names.push({ cell: cellOf(lines.flatMap(({ cell }) => cell.words)), rows: own })
    }
  }
  open.sort((a, b) => a.cell.y - b.cell.y)
  const rest: Cell[] = []
  for (const chain of chained(open, table, rows, isGroup)) {
    const cell = cellOf(chain.flatMap((one) => one.cell.words))
    const own = chain.filter(({ row }) => row >= 0)
    const [only] = own
    // Two lines can stand around the middle of their row.
    const row =
      only?.row ??
      rows.findIndex(
        (one) => chain.length > 1 && middleY(one) > cell.y && middleY(one) < bottomOf(cell),
      )
    if (own.length < 2 && row >= 0) names.push({ cell, rows: [row] })
    else rest.push(cell)
  }
  const free = rows.length - new Set(names.flatMap((name) => name.rows)).size
  // Names of single rows. What is left are the headings of sections.
  if (free < 0.34 * rows.length || rows.length < 2) return names
  // Names of single rows in the next column can have more lines than the values.
  const next = table.numeric.has(column + 1) ? [] : namesIn(table, column + 1, body)
  const tall = rows.map((row, i) => {
    const own = next.find((name) => name.rows.length === 1 && name.rows[0] === i)?.cell
    if (!own) return row
    const y = Math.min(row.y, own.y)
    return { ...row, y, height: Math.max(bottomOf(row), bottomOf(own)) - y }
  })
  return grouped(names, rest, rows, tall, letters)
}

/** Lines that belong to one name. */
function chained(
  cells: readonly Found[],
  table: Table,
  rows: readonly Area[],
  isGroup: boolean,
): readonly (readonly Found[])[] {
  const { rules, letters } = table.look
  const gapOf = (a: Found, b: Found) => b.cell.y - bottomOf(a.cell)
  const pairs = cells.slice(1).flatMap((b, i) => {
    const a = cells[i]
    const alike = a && Math.abs(a.cell.height - b.cell.height) < 0.35 * a.cell.height
    return alike ? [{ both: a.row >= 0 && b.row >= 0, gap: gapOf(a, b) }] : []
  })
  /** Two rows are at least this far apart, and the lines of one name this close to each other. */
  const rowGaps = rows.slice(1).map((row, i) => row.y - bottomOf(rows[i] ?? row))
  const outer = Math.min(
    ranked(rowGaps, 0.2) ?? 0.5 * letters,
    ...pairs.flatMap(({ both, gap }) => (both ? [gap] : [])),
  )
  const inner = Math.min(...pairs.flatMap(({ both, gap }) => (both ? [] : [gap])))
  const most =
    outer - inner > 0.06 * letters
      ? inner + Math.max(0.06 * letters, Math.min(0.15 * letters, 0.5 * (outer - inner)))
      : Number.NEGATIVE_INFINITY
  /** A row whose value has no number. It stands as far from the row above as from the next one. */
  const isRow = (one: Found) => {
    const at = cells.indexOf(one)
    const [before, next] = [cells[at - 1], cells[at + 1]]
    return (
      !!one.isFilled &&
      one.row < 0 &&
      !!next &&
      (!before || Math.abs(gapOf(before, one) - gapOf(one, next)) < 0.06 * letters)
    )
  }
  const isLinked = (a: Found, b: Found) => {
    if (!goesOn(a, b) && (isRow(a) || isRow(b))) return false
    const gap = gapOf(a, b)
    const x = middleX(a.cell)
    const drawn = rules.across.some(
      ({ at, from, to }) => at > middleY(a.cell) && at < middleY(b.cell) && from <= x && to >= x,
    )
    if (drawn || Math.abs(a.cell.height - b.cell.height) > 0.35 * a.cell.height) return false
    if (gap < most && gap < 0.6 * letters) return true
    const both = a.row >= 0 && b.row >= 0 && !(isGroup && startsLow(b.cell.text))
    const limit = isGroup ? 0.6 * letters : Math.min(outer + 0.1 * letters, 0.8 * letters)
    return !both && goesOn(a, b) && gap < Math.max(limit, 0)
  }
  const chains: Found[][] = []
  for (const cell of cells) {
    const last = chains.at(-1)?.at(-1)
    if (last && isLinked(last, cell)) chains.at(-1)?.push(cell)
    else chains.push([cell])
  }
  /** Names of two rows can stand as close as their lines do. They part at the widest gap. */
  const cut = (chain: readonly Found[]): readonly (readonly Found[])[] => {
    if (isGroup && chain.slice(1).every(({ cell }) => startsLow(cell.text))) return [chain]
    const from = chain.findIndex(({ row }) => row >= 0)
    const to = chain.findIndex(({ row }, i) => i > from && row >= 0)
    if (from < 0 || to < 0) return [chain]
    let [at, most, least] = [to, Number.NEGATIVE_INFINITY, Number.POSITIVE_INFINITY]
    let words = false
    for (let i = 1; i < chain.length; i++) {
      const [a, b] = [chain[i - 1], chain[i]]
      if (!a || !b) continue
      const gap = gapOf(a, b) / letters
      least = Math.min(least, gap)
      if (i <= from || i > to) continue
      const on = goesOn(a, b)
      if (!on) words = true
      if (gap - (on ? 0.05 : 0) >= most - 0.02) [at, most] = [i, Math.max(most, gap)]
    }
    // Lines at equal distances are one name for several rows.
    if (most - least < 0.06 && !(words && to - from > 1)) return [chain]
    return [chain.slice(0, at), ...cut(chain.slice(at))]
  }
  return chains.flatMap(cut)
}

const isEven = (runs: readonly { readonly from: number; readonly to: number }[]) =>
  new Set(runs.map(({ from, to }) => to - from)).size === 1

/** Names that hold for several rows. They stand at the first one or in the middle of them. */
function grouped(
  names: readonly Name[],
  rest: readonly Cell[],
  rows: readonly Area[],
  tall: readonly Area[],
  letters: number,
): readonly Name[] {
  const drawn = names.filter(({ rows: own }) => own.length > 1)
  const single = names.filter(({ rows: own }) => own.length <= 1)
  const taken = new Set(drawn.flatMap(({ rows: own }) => own))
  const all = [...single.map(({ cell }) => cell), ...rest].sort((a, b) => a.y - b.y)
  const left = rows.flatMap((row, i) => (taken.has(i) ? [] : [{ row, i }]))
  if (!all.length || !left.length) return names
  const items = left.map(({ row, i }): Span => {
    const { y, height } = tall[i] ?? row
    return { from: y, to: y + height }
  })
  const [first, last] = [items[0], items.at(-1)]
  const pitch =
    first && last && items.length > 1 ? (last.from - first.from) / (items.length - 1) : letters
  const middle = runsOf(all.length, items, middleTo(all.map(middleY), items), () => 3 * pitch)
  const exact = !!middle && middle.off < 0.15 * pitch * all.length
  const firsts = all.map(({ words: [word] }) =>
    left.findIndex(({ row }) => word && Math.abs(middleY(row) - middleY(word)) < 0.3 * row.height),
  )
  const fromTop =
    firsts[0] === 0 && firsts.every((row, i) => row >= 0 && row > (firsts[i - 1] ?? -1))
  const take = (
    runs: readonly { readonly from: number; readonly to: number }[],
  ): readonly Name[] => [
    ...drawn,
    ...all.map((cell, i) => {
      const run = runs[i]
      return { cell, rows: run ? left.slice(run.from, run.to).map((one) => one.i) : [] }
    }),
  ]
  const down = firsts.map((from, i) => ({ from, to: firsts[i + 1] ?? left.length }))
  // White space sets the groups apart: it is wider between them than inside of each one.
  const starts = new Set(firsts)
  const gaps = items.slice(1).map(({ from }, i) => from - (items[i]?.to ?? from))
  const [outer, inner] = [true, false].map((is) => gaps.filter((_, i) => starts.has(i + 1) === is))
  const isApart =
    fromTop && !!outer?.length && !!inner?.length && Math.max(...inner) < 0.6 * Math.min(...outer)
  // The middle of two or four rows lies between them. A name in line with a row is no such middle.
  const isMiddle = middle?.runs.every(({ from, to }, i) => {
    const [cell, top, end] = [all[i], items[from], items[to - 1]]
    return !cell || !top || !end || Math.abs(2 * middleY(cell) - top.from - end.to) < 0.5 * pitch
  })
  // By chance a middle can be right for a few names that stand at the first rows of their groups.
  if (fromTop && (!exact || !isMiddle || isApart || all.length > 3)) return take(down)
  if (!middle) return names
  // Both ways can fit. Groups of one size are the likely ones.
  const differs = fromTop && down.some(({ from }, i) => from !== middle.runs[i]?.from)
  if (differs && isEven(down) && !isEven(middle.runs)) return take(down)
  return take(middle.runs)
}
