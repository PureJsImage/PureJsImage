import type { Area } from '../engine/types.ts'
import { middleX, middleY, rightOf, type Span } from './boxes.ts'
import { type Cell, type Line, sameLine } from './cells.ts'
import { remembered } from './once.ts'
import type { Rule } from './rules.ts'
import type { Look } from './table.ts'

/** Rows between two lines, or on a background of their own, that a table needs at least. */
const leastBands = 4
const mostBands = 200

interface Band {
  readonly top: number
  readonly bottom: number
  readonly cells: readonly Cell[]
}

/**
 * The page with borders between the columns of a table that has lines or backgrounds for its rows
 * only. Then its cells are known as if they were drawn. Nothing when a row of the drawing can hold
 * several rows of the table.
 */
export function banded(look: Look, place: Area): Look | undefined {
  const across = rowsAround(look, place)
  if (across.length <= leastBands) return
  // All rows of a table have the same lines around them.
  const known = tables(look, '', () => [])
  const isSame = (one: Rule, i: number) => {
    const other = across[i]
    return one.at === other?.at && one.from === other.from && one.to === other.to
  }
  let table = known.find((one) => one.across.length === across.length && one.across.every(isSame))
  if (!table) {
    table = { across, inside: bandsIn(look, across) }
    known.push(table)
  }
  if (!table.inside) return
  const { bands, borders, drawn } = table.inside
  const own = bands.find(({ top, bottom }) => middleY(place) > top && middleY(place) < bottom)
  if (!own || holdsRows(own, borders)) return
  return borders.some((x) => own.cells.some(crosses(x))) ? undefined : drawn
}

interface Banded {
  readonly bands: readonly Band[]
  readonly borders: readonly number[]
  readonly drawn: Look
}
const tables = remembered<
  Look,
  { readonly across: readonly Rule[]; readonly inside: Banded | undefined }[]
>()

const crosses = (x: number) => (cell: Cell) => cell.x < x - 1 && rightOf(cell) > x + 1

/** The bands between some lines, and the page with the borders between their columns. */
function bandsIn(look: Look, across: readonly Rule[]): Banded | undefined {
  const [first, second, third = second] = across
  if (!first) return
  const table = { from: first.from, to: first.to }
  // A short line under a heading joins several columns, which this drawing does not show.
  const joins = look.rules.across.some(
    ({ at, from, to }) =>
      at > first.at + 0.5 * look.letters &&
      at < (third?.at ?? 0) &&
      !across.some((rule) => Math.abs(rule.at - at) <= 0.5 * look.letters) &&
      to - from > 3 * look.letters &&
      from > table.from - look.letters &&
      to < table.to + look.letters,
  )
  // Names or values that hold for several rows have no lines between these. The rows go on below them,
  // and only some lines run over the whole table.
  const last = across.at(-1) ?? first
  const isPart = look.rules.across.some(
    ({ at, from, to }) =>
      at > first.at - look.letters &&
      at < last.at + look.letters &&
      from < table.to &&
      to > table.from &&
      (from < table.from - 3 * look.letters || to > table.to + 3 * look.letters),
  )
  if (joins || isPart) return
  const bands = across.slice(1).map((rule, i): Band => {
    const top = across[i]?.at ?? rule.at
    const cells = look.lines.flatMap((line) =>
      middleY(line) > top && middleY(line) < rule.at
        ? line.cells.filter((cell) => middleX(cell) > table.from && middleX(cell) < table.to)
        : [],
    )
    return { top, bottom: rule.at, cells }
  })
  const borders = bordersOf(bands, table, look.letters)
  if (!borders.length) return
  // The lines of a chart are no rows. Only one of them has numbers in most columns.
  const full = bands.filter(({ cells }) => cells.length > 1 && 2 * cells.length > borders.length)
  if (full.length < leastBands - 1) return
  const down: Rule[] = [table.from, ...borders, table.to].flatMap((at) => {
    // A name over all columns has no borders inside.
    const open = bands.filter(({ cells }) => !cells.some(crosses(at)))
    return open.map(({ top, bottom }) => ({ at, from: top, to: bottom }))
  })
  return { bands, borders, drawn: { ...look, rules: { across, down: joined(down) } } }
}

/** Whether the space between a line and the next one of its table is a row. */
const rows = remembered<
  readonly Line[],
  Map<Rule, { readonly next: Rule; readonly isRow: boolean }>
>()

/** All lines of one table that run over its whole width, from the top. */
function rowsAround({ rules, letters, lines }: Look, place: Area): readonly Rule[] {
  const [x, y] = [middleX(place), middleY(place)]
  const all = rules.across.filter(({ from, to }) => from < x && to > x)
  const above = all.findLast(({ at }) => at < y)
  const below = all.find(({ at }) => at > y)
  if (!above || !below) return []
  const isSame = (a: Span, b: Span) =>
    Math.abs(a.from - b.from) < letters && Math.abs(a.to - b.to) < letters
  if (!isSame(above, below) || above.to - above.from < 12 * letters) return []
  const same = all.filter((rule) => isSame(rule, above))
  // Text or a drawing between two tables is no row.
  const known = rows(lines, letters, () => new Map())
  const isRow = (a: Rule, b: Rule) => {
    const old = known.get(a)
    if (old?.next === b) return old.isRow
    const cells = lines.flatMap((line) =>
      middleY(line) > a.at && middleY(line) < b.at ? line.cells : [],
    )
    const isRow =
      (cells.length > 1 || b.at - a.at <= 4 * letters) &&
      !cells.some(({ width, words }) => width > 0.7 * (a.to - a.from) && words.length > 9)
    known.set(a, { next: b, isRow })
    return isRow
  }
  const at = same.indexOf(above)
  let [from, to] = [at, at + 1]
  while (from > 0 && isRow(same[from - 1] ?? above, same[from] ?? above)) from--
  while (to < same.length - 1 && isRow(same[to] ?? below, same[to + 1] ?? below)) to++
  // Both edges of a line, and those of a background below it, are one border.
  const found: Rule[] = []
  for (const rule of same.slice(from, to + 1).slice(0, mostBands)) {
    const last = found.at(-1)
    if (!last || rule.at - last.at > 0.5 * letters)
      found.push({ at: rule.at, from: above.from, to: above.to })
  }
  return found
}

/** The middles of the gaps that nearly all rows leave open. */
function bordersOf(bands: readonly Band[], table: Span, letters: number): readonly number[] {
  const parts = bands.filter(({ cells }) => cells.length > 1)
  if (parts.length < leastBands - 1) return []
  const cover = new Uint16Array(Math.ceil(table.to) + 2)
  for (const { cells } of parts) {
    const own = new Uint8Array(cover.length)
    for (const cell of cells) own.fill(1, Math.max(0, Math.floor(cell.x)), Math.ceil(rightOf(cell)))
    for (let x = 0; x < own.length; x++) cover[x] = (cover[x] ?? 0) + (own[x] ?? 0)
  }
  const few = Math.floor(0.1 * parts.length)
  const borders: number[] = []
  let end = -1
  for (let x = Math.floor(table.from); x < table.to; x++) {
    if ((cover[x] ?? 0) <= few) continue
    if (end >= 0 && x - end > 0.5 * letters) borders.push((x + end) / 2)
    end = x
  }
  return borders
}

/** Whether the columns of a row have the same number of lines, side by side. */
function holdsRows({ cells }: Band, borders: readonly number[]) {
  const columns = [...borders, Infinity].map((to, i) =>
    cells.filter((cell) => middleX(cell) < to && middleX(cell) > (borders[i - 1] ?? 0)),
  )
  // Some columns of a row can be empty, but numbers below each other in two columns are rows. An error
  // in brackets can stand below its number.
  const isNumber = ({ value, text }: Cell) => value && !/^[([±]/u.test(text)
  const stacked = columns.filter((column) => column.filter(isNumber).length > 1)
  if (stacked.length > 1) return true
  const [names = [], ...others] = columns
  const [one, ...more] = others.filter((column) => column.length)
  // With a single column behind the names, several lines beside one name are one value.
  const beside = more.length ? more : [names]
  return (
    !!one &&
    one.length > 1 &&
    beside.every(
      (column) =>
        column.length === one.length &&
        column.every((cell, i) => {
          const other = one[i]
          return other && sameLine(cell, other)
        }),
    )
  )
}

/** Pieces of a line that follow each other. */
function joined(rules: readonly Rule[]): readonly Rule[] {
  const found: Rule[] = []
  for (const rule of rules) {
    const last = found.at(-1)
    if (last && last.at === rule.at && last.to === rule.from)
      found[found.length - 1] = { ...last, to: rule.to }
    else found.push(rule)
  }
  return found
}
