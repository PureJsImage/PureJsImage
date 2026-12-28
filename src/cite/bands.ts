import type { Area } from '../engine/types.ts'
import { isBar } from './bars.ts'
import { bottomOf, middleX, middleY, ranked, rightOf, type Span } from './boxes.ts'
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

/**
 * When every second row has a background, the headings and the first row lie on one band. The space
 * between them is the border.
 */
function withFirstRow(look: Look, across: readonly Rule[]): readonly Rule[] {
  const { lines, letters } = look
  return across.flatMap((rule, i) => {
    const next = across[i + 1]
    if (!next) return [rule]
    const inside = lines.filter((line) => middleY(line) > rule.at && middleY(line) < next.at)
    const at = inside.findIndex((line, k) => {
      const heads = inside.slice(0, k)
      const isHeads =
        heads.some(({ cells }) => cells.length > 1) &&
        heads.every((head, i) => {
          const before = heads[i - 1]
          // "5 m" ends "Output noise at".
          const goesOn =
            !!before && head.cells.length === 1 && head.y < bottomOf(before) + 0.3 * letters
          return goesOn || head.cells.every(({ value }) => !value)
        })
      const above = heads.at(-1)
      if (!isHeads || !above) return false
      const values = line.cells.filter(({ value }) => value).length
      // The name of a group can stand alone in the first row. The next line of a heading is closer.
      const gap = line.y - bottomOf(above)
      const isMiddle = line.cells.some(
        (cell) => Math.abs(middleX(cell) - (rule.from + rule.to) / 2) < 0.3 * letters,
      )
      const isGroup =
        line.cells.length === 1 &&
        k === inside.length - 1 &&
        gap > (above.cells.length > 1 || isMiddle ? 0.35 : 0.6) * letters
      return isGroup || (line.cells.length > 1 && 2 * values >= line.cells.length)
    })
    const [above, below] = [inside[at - 1], inside[at]]
    if (!above || !below) return [rule]
    return [rule, { ...rule, at: (bottomOf(above) + below.y) / 2 }]
  })
}

/**
 * The name of a group can stand on one band with the first row below it or with the row above. Then the
 * band is as high as two rows, and the name is one row away from its neighbors. The lines of one name
 * are closer.
 */
function withGroups(look: Look, across: readonly Rule[]): readonly Rule[] {
  const heights = across.slice(1).map((rule, i) => rule.at - (across[i]?.at ?? 0))
  // Rows with two lines and the headings are higher than the other ones.
  const height = ranked(heights, 0.3) ?? 0
  return across.flatMap((rule, i) => {
    const next = across[i + 1]
    if (!next || next.at - rule.at < 1.7 * height) return [rule]
    const lines = look.lines
      .filter((line) => middleY(line) > rule.at && middleY(line) < next.at)
      .map(({ cells }) =>
        cells.filter((cell) => middleX(cell) > rule.from && middleX(cell) < rule.to),
      )
      .filter((cells) => cells.length)
    const isGroup = ([cell, ...others]: readonly Cell[]) =>
      !!cell && !others.length && !cell.value && /\p{L}{2}/u.test(cell.text)
    const borders = lines.slice(1).flatMap((lower, k) => {
      const [[a] = [], [b]] = [lines[k], lower]
      const isBorder =
        !!a && !!b && isGroup(lines[k] ?? []) !== isGroup(lower) && b.y - a.y > 0.9 * height
      return isBorder ? [{ ...rule, at: (bottomOf(a) + b.y) / 2 }] : []
    })
    return [rule, ...borders]
  })
}

/**
 * Each row can have one line below it, and then none is above the headings. The words right above the
 * first line are the headings when a row of values follows below it.
 */
function withHeadings({ lines, letters, titles }: Look, across: readonly Rule[]): readonly Rule[] {
  const [first, second] = across
  if (!first || !second) return across
  const inTable = ({ cells }: Line) =>
    cells.filter((cell) => middleX(cell) > first.from && middleX(cell) < first.to)
  const row = lines
    .filter((line) => middleY(line) > first.at && middleY(line) < second.at)
    .flatMap(inTable)
  const numbers = row.filter(({ value }) => value)
  if (row.length < 2 || !numbers.length || 3 * numbers.length < row.length) return across
  let top = first.at
  const heads: (readonly Cell[])[] = []
  for (const line of lines.filter((one) => middleY(one) < first.at).toReversed()) {
    const cells = inTable(line)
    if (!cells.length || top - bottomOf(line) > (heads.length ? 0.5 : 0.9) * letters) break
    if (cells.some(({ words: [word] }) => word && titles.has(word))) break
    heads.push(cells)
    top = line.y
  }
  // A line with fewer words above the others can go over several columns.
  const most = Math.max(...heads.map((cells) => cells.length))
  const isHeads =
    heads.length < 4 &&
    most > 1 &&
    heads.at(-1)?.length === most &&
    heads.flat().every(({ value, width }) => !value && width < 0.5 * (first.to - first.from))
  return isHeads ? [{ ...first, at: top - 0.2 * letters }, ...across] : across
}

/** The bands between some lines, and the page with the borders between their columns. */
function bandsIn(look: Look, drawn: readonly Rule[]): Banded | undefined {
  const all = withHeadings(look, drawn)
  if (all === drawn) return bandsOf(look, drawn)
  const found = bandsOf(look, all)
  const [head] = found?.bands ?? []
  if (!found || !head) return found
  // Each heading must stand over a column of its own.
  const heads = new Set(head.cells)
  const { borders } = found
  const columnOf = (cell: Cell) => borders.filter((at) => at < middleX(cell)).length
  const isOver = look.lines
    .filter((line) => middleY(line) > head.top && middleY(line) < head.bottom)
    .every(({ cells }) => {
      const own = cells.filter((cell) => heads.has(cell))
      return new Set(own.map(columnOf)).size === own.length
    })
  return isOver && !borders.some((x) => head.cells.some(crosses(x))) ? found : bandsOf(look, drawn)
}

function bandsOf(look: Look, drawn: readonly Rule[]): Banded | undefined {
  const across = withGroups(look, withFirstRow(look, drawn))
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
  const middle = (table.from + table.to) / 2
  const isOverAll = (cell: Cell) =>
    isBar(look, cell) ||
    (!cell.value &&
      (borders.some((at) => crosses(at)(cell)) ||
        Math.abs(middleX(cell) - middle) < 0.3 * look.letters))
  const down: Rule[] = [table.from, ...borders, table.to].flatMap((at) => {
    // A name over all columns has no borders inside.
    const open = bands.filter(
      ({ cells }) =>
        at === table.from ||
        at === table.to ||
        !(cells.some(crosses(at)) || (cells.length === 1 && cells.some(isOverAll))),
    )
    return open.map(({ top, bottom }) => ({ at, from: top, to: bottom }))
  })
  return { bands, borders, drawn: { ...look, rules: { across, down: joined(down) } } }
}

/** Whether the space between a line and the next one of its table is a row. */
const rows = remembered<
  readonly Line[],
  Map<Rule, { readonly next: Rule; readonly isRow: boolean }>
>()

/**
 * A title can lie on one band with the last row of a table and the headings of the next one. Its upper
 * and its lower side are borders.
 */
function withTitles(across: readonly Rule[], { captions, titles }: Look): readonly Rule[] {
  const [first, last] = [across[0], across.at(-1)]
  if (!first || !last) return across
  // "Exhibits" with other headings beside it is no title.
  const inside = captions.filter(
    ({ y, words: [word] }) => !!word && titles.has(word) && y > first.at && y < last.at,
  )
  if (!inside.length) return across
  const borders = inside.flatMap((title) => {
    const above = across.findLast(({ at }) => at < middleY(title))
    const below = across.find(({ at }) => at > middleY(title))
    return above && below
      ? [
          { ...above, at: Math.max(above.at + 0.5, title.y - 1) },
          { ...below, at: Math.min(below.at - 0.5, bottomOf(title) + 1) },
        ]
      : []
  })
  return [...across, ...borders].sort((a, b) => a.at - b.at)
}

/** All lines of one table that run over its whole width, from the top. */
function rowsAround(look: Look, place: Area): readonly Rule[] {
  const { rules, letters, lines, titles } = look
  const [x, y] = [middleX(place), middleY(place)]
  const all = withTitles(
    rules.across.filter(({ from, to }) => from < x && to > x),
    look,
  )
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
    const [first] = cells[0]?.words ?? []
    const isTitle = cells.length === 1 && !!first && titles.has(first)
    const isRow =
      !isTitle &&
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
  const cells = parts.flatMap((band) => band.cells)
  const borders: number[] = []
  /** The borders in a gap. A column can have words in a few rows only, as the names of groups. */
  const part = (from: number, to: number) => {
    const inside = cells.filter((cell) => cell.x > from && rightOf(cell) < to)
    const [left, right] = [
      Math.min(...inside.map((cell) => cell.x)),
      Math.max(...inside.map(rightOf)),
    ]
    const isColumn =
      inside.length > 1 &&
      [(cell: Cell) => cell.x, rightOf, middleX].some((edge) => {
        const at = inside.map(edge)
        return Math.max(...at) - Math.min(...at) < 0.35 * letters
      })
    const gaps = isColumn
      ? [
          { from, to: Math.floor(left) },
          { from: Math.ceil(right), to },
        ]
      : [{ from, to }]
    for (const gap of gaps)
      if (gap.from > table.from && gap.to < table.to && gap.to - gap.from > 0.5 * letters)
        borders.push(emptiest(cover, gap.from, gap.to))
  }
  let end = Math.floor(table.from)
  for (let x = end; x < table.to; x++) {
    if ((cover[x] ?? 0) <= few) continue
    if (x - end > 0.5 * letters) part(end, x)
    end = x
  }
  part(end, Math.ceil(table.to))
  return borders
}

/** The middle of the widest part of a gap in which the fewest rows have something. */
function emptiest(cover: Uint16Array, from: number, to: number) {
  let least = Number.POSITIVE_INFINITY
  for (let x = from + 1; x < to; x++) least = Math.min(least, cover[x] ?? 0)
  let [start, best, size] = [-1, (from + to) / 2, 0]
  for (let x = from + 1; x <= to; x++) {
    const isIn = x < to && cover[x] === least
    if (isIn && start < 0) start = x
    if (isIn || start < 0) continue
    if (x - start > size) [best, size] = [(x + start - 1) / 2, x - start]
    start = -1
  }
  return best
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
  // Two conditions and two readings can line up even when a third column has a gap.
  const readings = stacked[0]
  if (
    readings &&
    columns.some(
      (column) =>
        column !== readings &&
        column.length === readings.length &&
        readings.every((value, i) => {
          const cell = column[i]
          return (
            cell &&
            !cell.value &&
            sameLine(cell, value) &&
            (i === 0 || value.y > bottomOf(readings[i - 1] ?? value))
          )
        }),
    )
  )
    return true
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
