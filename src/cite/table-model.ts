import type { Area } from '../engine/types.ts'
import { isBar } from './bars.ts'
import {
  bottomOf,
  median,
  middleOf,
  middleX,
  middleY,
  rightOf,
  type Span,
  shared,
  spanOf,
} from './boxes.ts'
import { type Cell, cellOf, sameLine, withoutColon } from './cells.ts'
import { isColumnCount } from './column-kinds.ts'
import type { Placed } from './direction.ts'
import { type Box, Grid } from './drawn.ts'
import { remarksOf } from './group-end.ts'
import { highCell, isParted, levelIn } from './high-cells.ts'
import { isDrawn } from './ink.ts'
import { areRows, isOneCell, joined, keyOf, namesOf } from './name-ties.ts'
import { saysNothing } from './names-notes.ts'
import { cellsBetween, cellsOf } from './places.ts'
import {
  besideHeading,
  noHeading,
  noLines,
  noRow,
  ofFigure,
  otherRow,
  sameNames,
  someGroups,
} from './support.ts'
import { type Look, type TableParts, tableAt } from './table.ts'
import { isCaption, isFigure } from './title.ts'
import { boxOf } from './zone.ts'

export type Names = readonly Cell[]

/** A cell of a table at one of its rows and columns. A cell over several of them stands at each one. */
export interface Value {
  /** The words, or the place of a cell without words. */
  readonly cell: Cell
  /** The names at this row and this column, and what is open about them. */
  readonly table: TableParts
  readonly empty: boolean
  /** The place in the columns of the table. */
  readonly column: number
  /** It has no words, and something is drawn in it. */
  readonly drawn: boolean
  /** The names of all rows or columns that it goes over, when these are several. */
  readonly rows: readonly Names[]
  readonly headings: readonly Names[]
  /** It names the row of other cells. */
  readonly isName: boolean
  /** It stands beside the name of the group and can hold for this row too. No line shows it. */
  readonly shared: boolean
  /** It stands between two columns, and no line shows that it goes over both. */
  readonly between: boolean
}

export interface Row {
  readonly names: Names
  /** The name of the group of rows, which has a line of its own. */
  readonly group: Cell | undefined
  readonly values: readonly Value[]
}

export interface Model {
  readonly list: boolean
  /** Lines go around most of its cells. */
  readonly drawn: boolean
  readonly area: Area
  readonly title: Cell | undefined
  /** Cells in no row, no heading of a column and not in the title. They can stand over the names. */
  readonly left: readonly Cell[]
  /** Lines between its rows that are no rows: a remark over all columns, or the counts of the columns. */
  readonly remarks: readonly Cell[]
  readonly columns: readonly Names[]
  readonly rows: readonly Row[]
}

/** A cell that was read, with the lines around it when nothing else stands inside of them. */
interface Item {
  readonly cell: Cell
  readonly table: TableParts
  readonly empty: false
  readonly box: Box | undefined
}

interface Column {
  readonly heading: Names
  readonly at: number
  readonly span: Span
  /** The lower end of its heading. Without one, the column goes from its first cell to its last one. */
  readonly top: number
  readonly end: number
  readonly items: readonly Item[]
  /** Whether lines go around each of its cells. */
  readonly drawn: boolean
}

interface Line {
  readonly span: Span
  readonly items: Item[]
  /** The names, as each of its cells has them. */
  readonly labels: Names[]
}

/** A cell that goes over several rows, and the ones that it covers. */
interface High {
  readonly item: Item
  readonly covers: (line: Line) => boolean
  readonly sure: boolean
  /** The name of all these rows. */
  readonly group?: Cell
}

/** Tables without anything in common that are compared with each other. A page rarely has ten. */
const mostPieces = 400
/** Columns whose empty cells are looked for. */
const mostColumns = 400
/** Lines above a cell that can be its own. A cell with many lines has other cells between them. */
const mostLines = 40

const firstOf = ({ words: [word] }: Cell) => word
const allIn = ({ words }: Cell, some: ReadonlySet<Placed>) => words.every((word) => some.has(word))
const isIn = ({ from, to }: Span, at: number) => at > from && at < to
const isLevel = (a: Span, b: Span) => isIn(a, middleOf(b)) || isIn(b, middleOf(a))
const tallOf = (area: Area): Span => ({ from: area.y, to: bottomOf(area) })
const spanY = ({ box, cell }: Item): Span =>
  box ? { from: box.top, to: box.bottom } : tallOf(cell)
const spanX = ({ box, cell }: Item): Span =>
  box ? { from: box.left, to: box.right } : spanOf(cell)
const isOver = (a: Span, b: Span) => shared(a, b) > 0.3 * Math.min(a.to - a.from, b.to - b.from)

export function around(areas: readonly Area[]): Area {
  let [x, y, right, bottom] = [Infinity, Infinity, 0, 0]
  for (const area of areas) {
    x = Math.min(x, area.x)
    y = Math.min(y, area.y)
    right = Math.max(right, rightOf(area))
    bottom = Math.max(bottom, bottomOf(area))
  }
  return { x, y, width: right - x, height: bottom - y }
}

/** The answer that most cells give, and the first one of several. */
function usual<T>(values: readonly T[], keyOf: (value: T) => string): T | undefined {
  let best: readonly T[] = []
  for (const group of Map.groupBy(values, keyOf).values())
    if (group.length > best.length) best = group
  return best[0]
}

/** Things that have something in common, however they are found. */
class Groups<Key> {
  readonly #parents = new Map<Key, Key>()

  of(key: Key): Key {
    let top = key
    for (let up = this.#parents.get(top); up !== undefined; up = this.#parents.get(top)) top = up
    // Shorten the way for the next question.
    for (let at = key; at !== top; ) {
      const up = this.#parents.get(at) ?? top
      this.#parents.set(at, top)
      at = up
    }
    return top
  }

  join(a: Key, b: Key) {
    const [one, other] = [this.of(a), this.of(b)]
    if (one !== other) this.#parents.set(one, other)
  }
}

/** A cell rarely has two numbers that both have a unit or an end of their own. */
const areTwo = (upper: Cell, lower: Cell) =>
  upper.value && lower.value && !/^[([±+]/u.test(lower.text)

const isBullets = ({ text }: Cell) => /^[\u2022\u25aa\u2023\u25e6\u25cf\u25a0\uf0b7 ]+$/u.test(text)

const isCount = ({ text }: Cell) => /^\d{1,2} ?[.)]$/u.test(text)

/** Marks that stand right before a text of the same line. In a table of marks no text follows. */
const marksOf = ({ lines, letters }: Look, isMark: (cell: Cell) => boolean) =>
  new Set(
    lines.flatMap(({ cells }) =>
      cells.filter((cell, i) => {
        const next = cells[i + 1]
        return (
          !!next &&
          isMark(cell) &&
          /\p{L}{2}/u.test(next.text) &&
          next.x - rightOf(cell) < 3 * letters
        )
      }),
    ),
  )

/** Titles, remarks, names over all columns, and a line that stands alone between two tables with drawn cells. */
function noCells(look: Look, grid: Grid): ReadonlySet<Cell> {
  const { lines, titles } = look
  const remarks = remarksOf(look)
  const isBoxed = (line: { readonly cells: readonly Cell[] } | undefined) =>
    !!line && line.cells.every((cell) => grid.at(middleX(cell), middleY(cell)))
  return new Set(
    lines.flatMap((line, i) => {
      const { cells } = line
      const [only, ...others] = cells
      const isApart =
        !others.length && !isBoxed(line) && isBoxed(lines[i - 1]) && isBoxed(lines[i + 1])
      return only && isApart
        ? [only]
        : cells.filter(
            (cell) =>
              isBar(look, cell) ||
              cell.words.slice(0, 1).some((word) => titles.has(word) || remarks.has(word)),
          )
    }),
  )
}

/**
 * Finds a heading that has the words of several others. A number below a table, such as the one of the
 * page, can take the whole line of its headings for one.
 */
function lineOfHeadings(headings: readonly Cell[]) {
  const shortest = new Map<Placed, Cell>()
  for (const heading of headings)
    for (const word of heading.words) {
      const known = shortest.get(word)
      if (!known || heading.words.length < known.words.length) shortest.set(word, heading)
    }
  return ({ words }: Cell) => {
    const parts = words.flatMap((word) => shortest.get(word) ?? [])
    return new Set(parts.filter((part) => part.words.length < words.length)).size > 1
  }
}

/**
 * Whether two numbers below each other are two cells. Without drawn lines, the space between two rows
 * is larger than the one inside of a cell, and no other column has words at both heights.
 */
function areTwoIn(look: Look, reads: readonly Pick<Item, 'cell' | 'table'>[]) {
  return (upper: Cell, lower: Cell, table: TableParts) => {
    if (!areTwo(upper, lower)) return false
    const own = keyOf(table.label)
    if (!own) return true
    const others = reads.filter((one) => keyOf(one.table.label) !== own).map(({ cell }) => cell)
    const below = others.flatMap(({ y }) => (y > middleY(lower) ? y - bottomOf(lower) : []))
    const above = others.flatMap((cell) =>
      bottomOf(cell) < upper.y + 0.3 * cell.height ? upper.y - bottomOf(cell) : [],
    )
    const space = Math.min(...below, ...above)
    const gap = Math.max(0, lower.y - bottomOf(upper))
    return !(space < Infinity && gap < 0.5 * space) || areRows(look, upper, lower, table)
  }
}

/** All cells of an upright page that belong to a table. The lines of one cell are joined. */
function itemsOf(look: Look): readonly Item[] {
  const grid = Grid.of(look)
  const bullets = marksOf(look, isBullets)
  const counts = marksOf(look, isCount)
  // The bullets of a list in one cell can stand alone, when the text beside them has more lines.
  const columns = [...bullets].map(middleX)
  const isBullet = (cell: Cell) =>
    bullets.has(cell) ||
    (isBullets(cell) && columns.some((x) => Math.abs(x - middleX(cell)) < 0.3 * look.letters))
  const others = noCells(look, grid)
  const reads = cellsOf(look.lines).flatMap((cell) => {
    const table = isBullet(cell) || others.has(cell) ? undefined : tableAt(look, cell)
    if (!table || table.contents || !withoutColon(cell)) return []
    // "2." before the text of a list. Below a heading it is the number of a row.
    if (counts.has(cell) && !table.headings.length) return []
    const headings = table.headings.filter((heading) => !isBullets(heading))
    // The quantity is the first name of its row here, and the names behind it follow.
    const label = table.behind ? [] : table.label
    return [{ cell, table: { ...table, label, headings }, empty: false as const }]
  })
  const known = withoutRowsAsHeadings(withoutTitles(reads))
  const isLine = lineOfHeadings(known.flatMap(({ table }) => table.headings))
  const inside = withNextLines(
    look,
    withGroups(known.filter(({ table }) => table.label.length || !table.headings.some(isLine))),
  )
  // The names of two rows are two cells, although they can stand as close as the lines of one.
  const labels = new Map(
    inside.flatMap(({ table }) =>
      table.label.flatMap((name) => name.words.map((word) => [word, keyOf([name])] as const)),
    ),
  )
  const labelOf = ({ words: [word] }: Cell) => (word && labels.get(word)) ?? ''
  const isOther = areTwoIn(look, inside)
  return [
    ...Map.groupBy(inside, ({ cell, table }) => `${namesOf(table)}|${labelOf(cell)}`).values(),
  ]
    .flatMap((same) => joined(same, grid, isOther))
    .map((one) => {
      const box = grid.at(middleX(one.cell), middleY(one.cell))
      const words = box && grid.cell(box)?.words
      return { ...one, box: words && words.length <= one.cell.words.length ? box : undefined }
    })
}

/**
 * A title is no value of the table above it. Read as one, it would make one table of two and take the
 * last rows of the upper one for its headings.
 */
function withoutTitles<T extends { readonly cell: Cell; readonly table: TableParts }>(
  reads: readonly T[],
): readonly T[] {
  const uses = new Map<Placed, number>()
  const names = new Set<Placed>()
  for (const { cell, table } of reads) {
    for (const word of table.title?.words ?? []) uses.set(word, (uses.get(word) ?? 0) + 1)
    for (const { words } of [...table.label, ...table.headings])
      for (const one of words) if (!cell.words.includes(one)) names.add(one)
  }
  return reads.filter(
    ({ cell }) =>
      cell.value || cell.words.some((word) => (uses.get(word) ?? 0) < 2 || names.has(word)),
  )
}

/**
 * Lines around a cell show its names. Without them the closest row of words above a value can look
 * like headings, although the lines show that it is a row too. The headings of that row are the right
 * ones then.
 */
function withoutRowsAsHeadings<T extends { readonly cell: Cell; readonly table: TableParts }>(
  reads: readonly T[],
): readonly T[] {
  const hasLines = ({ table }: T) => !table.list && !table.doubts.includes(noLines)
  const rows = new Map(
    reads.flatMap((one) =>
      hasLines(one) && one.table.label.length && one.table.headings.length
        ? one.cell.words.map((word) => [word, one] as const)
        : [],
    ),
  )
  return reads.map((one) => {
    if (hasLines(one)) return one
    const [row] = one.table.headings
      .flatMap((heading) => {
        const [word] = heading.words
        return (word && rows.get(word)) || []
      })
      .toSorted((a, b) => b.cell.y - a.cell.y)
    if (!row) return one
    const { headings, corner } = row.table
    return { ...one, table: { ...one.table, headings, corner } }
  })
}

const placeOf = (cells: readonly Cell[]) =>
  cells.flatMap(({ words }) => words.map(({ x, y }) => `${x} ${y}`)).join()

/**
 * One way of reading can take the name of a group for the first line of a name, and another one
 * finds both. Then all cells with these words have the group and the name.
 */
function withGroups<T extends { readonly table: TableParts }>(items: readonly T[]): readonly T[] {
  const known = new Map(
    items.flatMap(({ table }) =>
      table.context && table.label.length
        ? [[placeOf([table.context, ...table.label]), table] as const]
        : [],
    ),
  )
  return items.map((item) => {
    const found = item.table.context ? undefined : known.get(placeOf(item.table.label))
    return found
      ? { ...item, table: { ...item.table, label: found.label, context: found.context } }
      : item
  })
}

/** The next line of a cell has the name of the first one, which no words stand beside. */
function withNextLines<T extends { readonly cell: Cell; readonly table: TableParts }>(
  look: Look,
  items: readonly T[],
): readonly T[] {
  const columns = Map.groupBy(items, ({ table }) => keyOf(table.headings))
  return items.map((item) => {
    const { cell, table } = item
    if (table.label.length || !table.headings.length) return item
    const upper = columns
      .get(keyOf(table.headings))
      ?.findLast((one) => bottomOf(one.cell) <= cell.y + 1 && one !== item)
    return upper?.table.label.length &&
      cell.y - bottomOf(upper.cell) < cell.height &&
      isOneCell(look, upper.cell, cell, upper.table)
      ? { ...item, table: { ...table, label: upper.table.label, context: upper.table.context } }
      : item
  })
}

/** The cells of each table. They have a name or a heading in common, or stand among each other. */
function tablesOf(items: readonly Item[]): readonly (readonly Item[])[] {
  const words = new Groups<Placed>()
  for (const { cell, table } of items) {
    const own = firstOf(cell)
    if (!own) continue
    for (const { words: all } of [cell, ...table.label, ...table.headings, ...table.corner])
      for (const word of all) words.join(word, own)
  }
  const pieces = [
    ...Map.groupBy(items, ({ cell }) => {
      const own = firstOf(cell)
      return own && words.of(own)
    }).values(),
  ].map((all) => ({
    all,
    list: all.every(({ table }) => table.list),
    area: usual(
      all.flatMap(({ table }) => table.area ?? []),
      ({ x, y, width, height }) => `${x} ${y} ${width} ${height}`,
    ),
    place: around(all.map(({ cell }) => cell)),
  }))
  // Rows without a heading and without a common name have only their place in common.
  const holds = (area: Area | undefined, place: Area) =>
    !!area && isIn(spanOf(area), middleX(place)) && isIn(tallOf(area), middleY(place))
  const together = new Groups<number>()
  if (pieces.length <= mostPieces)
    for (const [i, a] of pieces.entries())
      for (const [j, b] of pieces.slice(0, i).entries())
        if (a.list === b.list && holds(a.area, b.place) && holds(b.area, a.place))
          together.join(i, j)
  return [...Map.groupBy(pieces.entries(), ([i]) => together.of(i)).values()].map((some) =>
    some.flatMap(([, { all }]) => all),
  )
}

/** Whether the caption of a figure stands right below a table that has no title of its own. */
const isInFigure = ({ captions, letters }: Look, area: Area, title: Cell | undefined) =>
  !(title && isCaption(title.text)) &&
  captions.some(
    (one) =>
      isFigure(one.text) &&
      one.x < rightOf(area) &&
      rightOf(one) > area.x &&
      one.y > bottomOf(area) - 0.3 * letters &&
      one.y - bottomOf(area) < 2.5 * letters,
  )

/**
 * The words of a drawing, such as the front of a device with its connectors, can stand between lines
 * too. Most of them have no heading, and most places in their rows and columns are empty. Or two equal
 * parts stand below each other, so each value is a word of its own heading.
 */
function isDrawing(columns: readonly Column[], rows: number, filled: readonly Value[]) {
  const without = columns.filter(({ heading }) => !heading.length).length
  const isSparse =
    columns.length > 4 && 2 * without > columns.length && 4 * filled.length < rows * columns.length
  const isRepeated = ({ cell, table: { headings } }: Value) =>
    headings.some(({ text }) => text.includes(cell.text) && text !== cell.text)
  return isSparse || (filled.length > 2 && filled.every(isRepeated))
}

const isBoxed = (grid: Grid, cells: readonly Cell[]) =>
  cells.length > 0 && cells.every((cell) => grid.at(middleX(cell), middleY(cell)))

/**
 * Cells with the same lowest heading are one column when no row has two of them, although the wide
 * headings above it were found for some rows only. Those of most rows come first.
 */
function sameColumns(groups: readonly Item[][]): readonly (readonly Item[])[] {
  const byLowest = Map.groupBy(groups, ([one]) => keyOf(one?.table.headings.slice(-1) ?? []))
  return [...byLowest.values()].flatMap((same) => {
    const kept: Item[][] = []
    for (const own of same.toSorted((a, b) => b.length - a.length)) {
      const other = kept.find(
        (one) =>
          one.length * own.length < 10_000 &&
          own.every((a) =>
            one.every((b) => !sameLine(a.cell, b.cell) && isOver(spanX(a), spanX(b))),
          ),
      )
      if (other) other.push(...own)
      else kept.push([...own])
    }
    return kept
  })
}

/** A column whose heading stands further down than a cell begins below it. */
const hasBegun = ({ heading }: Pick<Column, 'heading'>, cell: Cell) =>
  heading.every((name) => middleY(name) < middleY(cell))

/** The columns of a table by their headings. Cells without one are in the column where they stand. */
function columnsOf(grid: Grid, items: readonly Item[], striped: boolean): readonly Column[] {
  const columnOf = (heading: Names, own: readonly Item[]): Column => {
    const spans = own.map(spanX)
    const size = median(spans.map(({ from, to }) => to - from)) ?? 0
    // A cell over several columns says less about the place of this one.
    const narrow = spans.filter(({ from, to }) => to - from <= 1.5 * size)
    const span = {
      from: Math.min(...narrow.map(({ from }) => from)),
      to: Math.max(...narrow.map(({ to }) => to)),
    }
    return {
      heading,
      items: own,
      drawn: isBoxed(grid, own.length ? own.map(({ cell }) => cell) : heading.slice(-1)),
      span,
      at: median(narrow.map(middleOf)) ?? middleOf(span),
      ...(heading.length
        ? { top: Math.max(...heading.map(bottomOf)), end: Infinity }
        : {
            top: Math.min(...own.map(({ cell }) => cell.y)),
            end: Math.max(...own.map(({ cell }) => bottomOf(cell))),
          }),
    }
  }
  const named = Map.groupBy(items, ({ table }) => keyOf(table.headings))
  const columns = sameColumns(
    [...named].flatMap(([key, own]) => (key && own[0] ? [[...own]] : [])),
  ).map((own) => columnOf(own[0]?.table.headings ?? [], own))
  const rest: Item[][] = []
  const more = new Map<Column, Item[]>()
  for (const item of named.get('') ?? []) {
    const span = spanX(item)
    const under = columns.find(
      (one) => one.top <= item.cell.y && isOver(one.span, span) && isIn(span, one.at),
    )
    if (under) more.set(under, [...(more.get(under) ?? []), item])
    const same = under || rest.find((own) => own.some((one) => isOver(spanX(one), span)))
    if (Array.isArray(same)) same.push(item)
    else if (!same) rest.push([item])
  }
  // Values between two columns, whose places in their rows are empty, are cells over both.
  const inside = [...columns].sort((x, y) => x.at - y.at)
  const isFree = (one: Column | undefined, { cell }: Item) =>
    !!one && !one.items.some((other) => sameLine(other.cell, cell))
  const apart = rest.filter((own) => {
    const x = median(own.map(({ cell }) => middleX(cell))) ?? 0
    const next = inside.findIndex(({ at }) => at > x)
    const [before, after] = [inside[next - 1], inside[next]]
    const isOverBoth = own.every(
      (item) => (!item.box || striped) && isFree(before, item) && isFree(after, item),
    )
    if (!before || !after || !isOverBoth) return true
    const nearest = x - before.at < after.at - x ? before : after
    more.set(nearest, [...(more.get(nearest) ?? []), ...own])
    return false
  })
  const all = [
    ...columns.map((one) => ({ ...one, items: [...one.items, ...(more.get(one) ?? [])] })),
    ...apart.map((own) => columnOf([], own)),
  ]
  // A cell over several columns can have all their headings, and is no column of its own.
  const isOwn = ({ items: own }: Column) =>
    own.some(
      ({ box, cell }) =>
        !box ||
        all.filter((one) => one.at > box.left && one.at < box.right && hasBegun(one, cell)).length <
          3,
    )
  return all.filter(isOwn).sort((a, b) => a.at - b.at)
}

/** Headings over nothing but empty cells: they stand beside the other headings. */
function emptyColumns(
  grid: Grid,
  heads: readonly Item[],
  known: readonly Column[],
): readonly Column[] {
  return heads.flatMap((item) => {
    const span = spanX(item)
    if (known.some((one) => isOver(one.span, span))) return []
    const heading = [...item.table.headings, item.cell]
    return [
      {
        heading,
        items: [],
        drawn: isBoxed(grid, [item.cell]),
        span,
        at: middleOf(span),
        top: bottomOf(item.cell),
        end: Infinity,
      },
    ]
  })
}

/**
 * Cells of a table without lines between its columns that hold for all rows between two lines. Each
 * one is alone in its column there, and stands beside the only name of the group.
 */
function groupCells(look: Look, items: readonly Item[], columnOf: ReadonlyMap<Item, Column>) {
  const { rules, letters } = look
  const level = levelIn(letters)
  const groups = new Map<string, Item[]>()
  for (const item of items) {
    if (item.box) continue
    const { top, bottom } = boxOf(rules, item.cell)
    if (!top || !bottom) continue
    const key = `${Math.round(top.at / 4)} ${Math.round(bottom.at / 4)}`
    const own = groups.get(key)
    if (own) own.push(item)
    else groups.set(key, [item])
  }
  const found: (High & { readonly free: boolean })[] = []
  for (const [first, ...more] of groups.values()) {
    if (!first) continue
    const { top, bottom } = boxOf(rules, first.cell)
    if (!top || !bottom) continue
    const span = { from: top.at, to: bottom.at }
    const inside = items.filter(({ cell }) => isIn(span, middleY(cell)))
    const names = new Map(
      inside.flatMap(({ table: { label } }) =>
        label[0] ? [[keyOf(label.slice(0, 1)), label[0]]] : [],
      ),
    )
    const [group] = names.values()
    if (!group || names.size > 1 || !isIn(span, middleY(group))) continue
    const counts = Map.groupBy(inside, (item) => columnOf.get(item))
    const single = [first, ...more].filter(
      (item) => counts.get(columnOf.get(item))?.length === 1 && level(item.cell, group),
    )
    const others = inside.filter((item) => !single.includes(item))
    const rows: Item[] = []
    for (const item of others) if (!rows.some((row) => level(row.cell, item.cell))) rows.push(item)
    if (rows.length < 2) continue
    for (const item of single)
      found.push({
        item,
        group,
        sure: true,
        free: !rows.some((row) => level(row.cell, item.cell)),
        covers: (line) => isIn(span, middleOf(line.span)),
      })
  }
  // Between two rows a cell can only belong to both. One such cell shows how the column is made.
  const free = new Set(found.flatMap((one) => (one.free ? [columnOf.get(one.item)] : [])))
  return new Map(
    found.map((one) => [one.item, { ...one, sure: free.has(columnOf.get(one.item)) }] as const),
  )
}

/** Cells that go over several rows, by their lines or because they stand in the middle of a group. */
function highCells(
  look: Look,
  items: readonly Item[],
  columnOf: ReadonlyMap<Item, Column>,
): ReadonlyMap<Item, High> {
  const high = new Map<Item, High>(groupCells(look, items, columnOf))
  const { near } = Grid.of(look)
  const spans = new Map<string, Span>()
  for (const { box } of items)
    if (box) spans.set(`${box.top} ${box.bottom}`, { from: box.top, to: box.bottom })
  // The lowest cells are the rows. A higher one is a row too, unless it has one of them inside.
  const rows: Span[] = []
  for (const span of [...spans.values()].sort((a, b) => a.to - a.from - b.to + b.from))
    if (!rows.some((row) => isLevel(row, span))) rows.push(span)

  const cells = cellsOf(look.lines)
  const parts = new Map(items.map(({ cell, table }) => [cell, table]))
  const tableOf = (cell: Cell) => (parts.has(cell) ? parts.get(cell) : tableAt(look, cell))
  const level = levelIn(look.letters)
  const groupOf = ({ table: { label } }: Item) => keyOf(label.slice(0, 1))
  /** Rows of each group with a name of their own. */
  const inner = Map.groupBy(
    items.filter(({ table }) => table.label.length > 1),
    groupOf,
  )
  for (const item of items) {
    const { box, cell, table } = item
    const [group] = table.label
    if (box) {
      const own = { from: box.top, to: box.bottom }
      if (rows.filter((row) => isIn(own, middleOf(row))).length > 1 && box.bottom - box.top > near)
        high.set(item, { item, sure: true, covers: ({ span }) => isIn(own, middleOf(span)) })
      continue
    }
    if (!group || !cell.value || high.has(item)) continue
    const next =
      table.label.length > 1
        ? item
        : inner
            .get(groupOf(item))
            ?.reduce((a, b) =>
              Math.abs(middleY(a.cell) - middleY(cell)) < Math.abs(middleY(b.cell) - middleY(cell))
                ? a
                : b,
            )
    const isBeside = !!next && level(group, cell)
    if (!isBeside && !isParted(look, cell, table.label.at(-1) ?? group)) continue
    const label = next?.table.label ?? table.label
    const found = highCell(look, { label, column: cell, cells, tableOf })
    if (!found || found.cell !== cell || found.names.length < 2) continue
    const words = new Set(found.names.map(firstOf))
    high.set(item, {
      item,
      sure: found.sure,
      covers: ({ labels }) =>
        labels.some((names) => names.some((name) => words.has(firstOf(name)))),
    })
  }
  return high
}

/** Whether two cells can name one row: their names have a word in common, or one has none. */
function isAlike(a: Names, b: Names) {
  if (!a.length || !b.length) return true
  const words = new Set(a.map(firstOf))
  return b.some((name) => words.has(firstOf(name)))
}

/** The lines of single rows from the top, with the names that stand alone in their row. */
function linesOf(
  items: readonly Item[],
  alone: readonly Item[],
  columnOf: ReadonlyMap<Item, Column>,
) {
  const lines: Line[] = []
  for (const item of items.toSorted((a, b) => middleOf(spanY(a)) - middleOf(spanY(b)))) {
    const [span, column] = [spanY(item), columnOf.get(item)]
    const { label } = item.table
    const line = lines
      .slice(-mostLines)
      .findLast(
        (one) =>
          isLevel(one.span, span) &&
          one.labels.some((names) => isAlike(names, label)) &&
          one.items.every(
            (other) => columnOf.get(other) !== column || sameLine(other.cell, item.cell),
          ),
      )
    if (line) {
      line.items.push(item)
      line.labels.push(label)
    } else lines.push({ span, items: [item], labels: [label] })
  }
  for (const item of alone) {
    const span = spanY(item)
    if (!lines.some((one) => isLevel(one.span, span)))
      lines.push({ span, items: [], labels: [[item.cell]] })
  }
  return lines.sort((a, b) => middleOf(a.span) - middleOf(b.span))
}

/** Whether two readings of the names of a row say the same, or one has more of them. */
function doAgree(a: Names, b: Names) {
  const [less, more] = a.length < b.length ? [a, b] : [b, a]
  const words = new Set(more.map(firstOf))
  return less.every((name) => words.has(firstOf(name)))
}

/** The names that most cells of a row have, and the longest of them when they are equally many. */
function namesIn({ labels, items }: Line): Names {
  const most = (some: readonly Names[]) =>
    usual(
      some.toSorted((a, b) => b.length - a.length),
      keyOf,
    ) ?? []
  const names = most(labels)
  if (labels.every((label) => doAgree(label, names))) return names
  // Two ways of reading found other names. The one with fewer doubts is the better one.
  const open = items.map(({ table }) => (table.label.length ? table.doubts.length : Infinity))
  const least = Math.min(...open)
  return most(items.flatMap(({ table }, i) => (open[i] === least ? [table.label] : [])))
}

/**
 * Lines go around all cells of a drawn table. When only some rows have a background, its seams are no
 * borders: they stand between some of the cells and are missing between others.
 */
const isStriped = (grid: Grid, items: readonly Item[]) => {
  const inside = items.filter(({ cell }) => grid.at(middleX(cell), middleY(cell))).length
  return inside > 0 && inside < 0.8 * items.length
}

/** Such a background shows how high a row is, and not how wide its cells are. */
function withoutSeams(items: readonly Item[]): readonly Item[] {
  return items.map((item) =>
    item.box
      ? { ...item, box: { ...item.box, left: item.cell.x, right: rightOf(item.cell) } }
      : item,
  )
}

/**
 * Where the cells of a column start, end or have their middle, whichever most of them do alike, and
 * how wide these are with the heading.
 */
function edgeOf({ heading, items }: Column, letters: number) {
  const cells = [...heading.slice(-1), ...items.map(({ cell }) => cell)]
  const near = 0.35 * letters
  const sides = [({ x }: Cell) => x, rightOf, middleX]
  const edges = sides.map((of) => {
    const at = median(cells.map(of)) ?? 0
    return { of, at, alike: cells.filter((cell) => Math.abs(of(cell) - at) < near) }
  })
  const best = edges.reduce((a, b) => (b.alike.length > a.alike.length ? b : a))
  // Several values can go over two columns.
  const isClear = best.alike.length >= Math.max(3, 0.4 * cells.length)
  const [name] = heading.slice(-1)
  if (!isClear && !name) return
  const { x, width } = around([...(name ? [name] : []), ...(isClear ? best.alike : [])])
  /** How far a cell is out of line. The heading alone does not show which side counts. */
  const off = (cell: Cell) =>
    isClear || !name
      ? Math.abs(best.of(cell) - best.at)
      : Math.min(...sides.map((of) => Math.abs(of(cell) - of(name))))
  return { off, span: { from: x, to: x + width } }
}

/**
 * The two columns that a cell without lines goes over: it is out of line with the other cells of its
 * column, and stands between that and the next one. It is `sure` in the middle of both. `isFree`
 * says that nothing stands in the other column.
 */
function bothColumns(
  { cell }: Item,
  own: Column,
  columns: readonly Column[],
  letters: number,
  edges: (column: Column) => ReturnType<typeof edgeOf>,
  isFree: (column: Column) => boolean,
): { readonly columns: Column[]; readonly sure: boolean } | undefined {
  const edge = edges(own)
  if (!edge || saysNothing(cell.text)) return
  const at = columns.indexOf(own)
  const middle = middleX(cell)
  if (edge.off(cell) < 0.6 * letters) {
    // Many merged cells can set the usual edge. Check the gap between equal headings.
    const head = own.heading.at(-1)
    const next = columns[at + 1]
    const other = next?.heading.at(-1)
    if (
      head &&
      other &&
      next &&
      middle > rightOf(head) &&
      middle < other.x &&
      Math.abs(head.width - other.width) < 0.2 * letters &&
      Math.abs(middle - (rightOf(head) + other.x) / 2) < 0.2 * letters &&
      isFree(next)
    )
      return { columns: [own, next], sure: false }
    return
  }
  const isLeft = middle > middleOf(edge.span)
  const other = columns[isLeft ? at + 1 : at - 1]
  if (!other || !isFree(other)) return
  const beside = edges(other)?.span ?? other.span
  const [first, last] = isLeft ? [edge.span, beside] : [beside, edge.span]
  const isMiddle = Math.abs(middle - (first.from + last.to) / 2) < 0.35 * letters
  const isBetween = middle > first.to - 0.6 * letters && middle < last.from + 0.6 * letters
  return isMiddle || isBetween
    ? { columns: isLeft ? [own, other] : [other, own], sure: isMiddle }
    : undefined
}

/**
 * Rows whose names come again together with the names beside them, as in "A, B, A, B", or with at least
 * half of all names. The name above each block is lost then. A single name that comes again is in
 * plain sight.
 */
function repeatedBlocks(names: readonly string[]): ReadonlySet<number> {
  // Rows with one name below each other count once.
  const runs: { readonly name: string; readonly rows: number[] }[] = []
  for (const [i, name] of names.entries()) {
    const last = runs.at(-1)
    if (last?.name === name) last.rows.push(i)
    else runs.push({ name, rows: [i] })
  }
  const pairs = Map.groupBy(
    runs.slice(1).map((_, i) => i),
    (i) => `${runs[i]?.name}\n\n${runs[i + 1]?.name}`,
  )
  const named = [...Map.groupBy(runs, ({ name }) => name)].filter(([name]) => name)
  const again = named.filter(([, same]) => same.length > 1).flatMap(([, same]) => same)
  const isMost = 2 * new Set(again.map(({ name }) => name)).size >= named.length
  const inPairs = [...pairs.values()]
    .filter((same) => same.length > 1)
    .flatMap((same) => same.flatMap((i) => [runs[i], runs[i + 1]]))
  return new Set((isMost ? again : inPairs).flatMap((run) => (run?.name ? run.rows : [])))
}

/** What the rows of a table say about each other. One row alone does not show that its group is lost. */
function withDoubts(rows: readonly Row[], isInFigure: boolean): readonly Row[] {
  const from = rows.findIndex(({ group }) => group)
  const isMixed =
    from >= 0 &&
    rows
      .slice(from)
      .some(({ group, values }) => !group && !values.some(({ table }) => table.outside))
  const namesOf = ({ names, group }: Row) =>
    names.length ? [...(group ? [group] : []), ...names].map(({ text }) => text) : []
  const all = rows.map((row) => namesOf(row).join('\n'))
  const repeated = repeatedBlocks(all)
  // "Site 1" without a group can be one of the rows "North > Site 1" and "South > Site 1".
  const known = new Map<string, number[]>()
  for (const [i, row] of rows.entries())
    for (let own = namesOf(row); own.length; own = own.slice(1)) {
      const end = own.join('\n')
      const some = known.get(end)
      if (some) some.push(i)
      else known.set(end, [i])
    }
  const isNamed = 2 * rows.filter(({ names }) => names.length).length >= rows.length
  return rows.map((row, i) => {
    const name = all[i] ?? ''
    const { group } = row
    const isOpen = !!group && row.values.some(({ table: { context } }) => !context)
    const doubts = [
      ...((isMixed && i >= from) || isOpen ? [someGroups] : []),
      ...(!name && isNamed ? [noRow] : []),
      ...(isInFigure ? [ofFigure] : []),
    ]
    const others = (name ? (known.get(name) ?? []) : []).flatMap((other) =>
      other !== i && (repeated.has(i) || all[other] !== name) ? (rows[other] ?? []) : [],
    )
    if (!doubts.length && !others.length) return row
    // One cell can stand in both rows.
    const isAlone = ({ column, cell }: Value) =>
      others.every(({ values }) =>
        values.some((other) => other.column === column && other.cell === cell),
      )
    const values = row.values.map((value) => ({
      ...value,
      table: {
        ...value.table,
        doubts: [...value.table.doubts, ...doubts, ...(isAlone(value) ? [] : [sameNames])],
      },
    }))
    return { ...row, values }
  })
}

/** A row without values has only its names. The columns of names of the other rows say which these are. */
function withNameColumns(rows: readonly Row[]): readonly Row[] {
  /** Whether nearly all other rows have a name at the place of this value. */
  const areNames = ({ cell, column }: Value) => {
    const isName = rows.map(
      ({ names, values }) =>
        names.some((name) => shared(spanOf(name), spanOf(cell)) > 0) ||
        values.some((one) => one.isName && one.column === column),
    )
    const names = isName.filter(Boolean).length
    const others = rows.filter(
      ({ values }, i) => !isName[i] && values.some((one) => !one.empty && one.column === column),
    ).length
    return names > 3 && names > 0.8 * (names + others)
  }
  return rows.map((row) => {
    const filled = row.values.filter(({ empty }) => !empty)
    const [only] = filled
    if (!only || filled.length > 1 || only.isName || !row.names.length || !areNames(only))
      return row
    if (row.names.some((name) => rightOf(name) > only.cell.x)) return row
    const names = [...row.names, only.cell]
    const values = row.values.map((value) => ({
      ...value,
      isName: value === only || value.isName,
      table: { ...value.table, label: names },
    }))
    return { ...row, names, values }
  })
}

/** A heading stands above its value. One that stands further down is a cell of another row. */
function withHeadingsAbove(value: Value): Value {
  const { cell, table } = value
  const headings = table.headings.filter((heading) => middleY(heading) < middleY(cell))
  if (headings.length === table.headings.length) return value
  const doubt = headings.length ? besideHeading : noHeading
  return { ...value, table: { ...table, headings, doubts: [...table.doubts, doubt] } }
}

/**
 * "Cell | T2504 | T2506" below columns of numbers: the first code is a value of its column and no
 * name of the second one, because the other rows have values there.
 */
function withoutValuesAsNames(items: readonly Item[]): readonly Item[] {
  const names = new Set(
    items.flatMap(({ table: { label } }) => label.flatMap(({ words }) => words)),
  )
  const columns = Map.groupBy(items, ({ table }) => keyOf(table.headings))
  const values = new Set(
    [...columns].flatMap(([key, own]) => {
      const others = own.filter(({ cell }) => !allIn(cell, names))
      const isOfValues =
        others.length > 0.6 * own.length && others.filter(({ cell }) => cell.value).length > 2
      return key && isOfValues ? own.flatMap(({ cell }) => cell.words) : []
    }),
  )
  if (!values.size) return items
  const without = items.map(({ table }) => table.label.filter((name) => !allIn(name, values)))
  // Names that tell two rows apart stay.
  const keyAt = (i: number) =>
    [keyOf(items[i]?.table.headings ?? []), ...(without[i] ?? []).map(({ text }) => text)].join(
      '\n',
    )
  const known = Map.groupBy(items.keys(), keyAt)
  return items.map((item, i) => {
    const label = without[i] ?? []
    const isLess = label.length > 0 && label.length < item.table.label.length
    return isLess && known.get(keyAt(i))?.length === 1
      ? { ...item, table: { ...item.table, label } }
      : item
  })
}

function modelOf(look: Look, own: readonly Item[]): Model | undefined {
  const grid = Grid.of(look)
  const read = withoutValuesAsNames(own)
  const striped = isStriped(grid, read)
  const all = striped ? withoutSeams(read) : read
  const wordsOf = (cells: readonly (Cell | undefined)[]) =>
    new Set(cells.flatMap((cell) => cell?.words ?? []))
  const above = wordsOf(all.flatMap(({ table }) => [table.title, table.context]))
  // The name of a group has no heading. The row above it can look like one.
  const heads = wordsOf(
    all.flatMap(({ cell, table }) =>
      allIn(cell, above) ? [] : [...table.headings, ...table.corner],
    ),
  )
  const labels = wordsOf(all.flatMap(({ table }) => table.label))
  // The name of a row can stand as a heading over the name below it. It is no heading of values.
  const isLabel = ({ cell }: Item) => allIn(cell, labels)
  /** How many cells take a word for a heading, and how many have it in the name of their row. */
  const [asHeading, asName] = [new Map<Placed, number>(), new Map<Placed, number>()]
  const count = (uses: Map<Placed, number>, cells: readonly Cell[]) => {
    for (const word of wordsOf(cells)) uses.set(word, (uses.get(word) ?? 0) + 1)
  }
  for (const item of all) {
    const { label, headings, corner } = item.table
    if (!label.length || !headings.length) continue
    count(asName, label)
    if (!isLabel(item)) count(asHeading, [...headings, ...corner])
  }
  // One text below the table can take its last rows for headings. The cells of these rows know better.
  const overValues = new Set(
    [...asHeading].flatMap(([word, uses]) => (uses >= (asName.get(word) ?? 0) ? [word] : [])),
  )
  const headCells = all.filter(({ cell }) => allIn(cell, heads) && !allIn(cell, labels))
  // A heading over an empty column is no heading of any cell. It stands beside the other ones.
  const isHead = (item: Item) =>
    // In the row of the headings, the first one can be taken for the name of the others.
    (item.table.label.some((name) =>
      allIn(name, item.cell.value || item.table.headings.length ? overValues : heads),
    ) &&
      // A number below a heading is a value, also when its row is taken for headings elsewhere.
      !(item.cell.value && item.table.headings.length)) ||
    (!isLabel(item) &&
      headCells.some(
        (head) =>
          sameLine(head.cell, item.cell) &&
          keyOf(head.table.headings) === keyOf(item.table.headings),
      ))
  const rest = all.filter((item) => !allIn(item.cell, heads) && !allIn(item.cell, above))
  const besideHeads = headCells.length <= mostColumns ? rest.filter(isHead) : []
  const body = rest.filter((item) => !besideHeads.includes(item))
  // A quantity with names behind it is a value of its column too.
  const isFirst = (item: Item) => isLabel(item) && !item.table.label.length && !item.table.behind
  const names = body.filter(isFirst)
  const nameSpans = names.map(spanX)
  /** The name of a row that has no value at all. */
  const isAlone = (item: Item) =>
    !item.table.label.length &&
    !item.table.list &&
    nameSpans.some((span) => isOver(span, spanX(item))) &&
    !item.cell.value
  const alone = body.filter((item) => !isFirst(item) && isAlone(item))
  const values = body.filter(
    (item) =>
      !isFirst(item) && !alone.includes(item) && (item.table.label.length || !item.table.list),
  )
  const known = columnsOf(grid, values, striped)
  const columns = [...known, ...emptyColumns(grid, besideHeads, known)].sort((a, b) => a.at - b.at)
  const columnOf = new Map(known.flatMap((one) => one.items.map((item) => [item, one] as const)))
  const high = highCells(look, values, columnOf)
  const lines = linesOf(
    values.filter((item) => !high.get(item)?.sure),
    alone,
    columnOf,
  )
  /** The columns that a cell goes over. */
  const wide = new Map(
    values.map((item) => {
      const { box } = item
      const own = columnOf.get(item)
      const under = box
        ? columns.filter(
            (one) => one.at > box.left && one.at < box.right && hasBegun(one, item.cell),
          )
        : []
      return [item, under.length > 1 ? under : own ? [own] : under]
    }),
  )
  const between = new Set<Item>()
  const edgesOf = new Map<Column, ReturnType<typeof edgeOf>>()
  const edges = (column: Column) => {
    if (!edgesOf.has(column)) edgesOf.set(column, edgeOf(column, look.letters))
    return edgesOf.get(column)
  }
  for (const line of lines)
    for (const item of line.items) {
      const own = columnOf.get(item)
      if ((item.box && !striped) || !own) continue
      const isFree = (column: Column) =>
        !line.items.some((other) => wide.get(other)?.includes(column))
      const both = bothColumns(item, own, columns, look.letters, edges, isFree)
      if (!both) continue
      wide.set(item, both.columns)
      if (!both.sure) between.add(item)
    }
  const highs = [...high.values()]
  const coveredBy = new Map<Item, Line[]>()
  for (const one of highs) coveredBy.set(one.item, lines.filter(one.covers))
  const rivals = new Map(
    columns.length <= mostColumns
      ? columns.map((one) => [
          one,
          columns.filter((other) => other !== one && isOver(one.span, other.span)),
        ])
      : [],
  )
  const rowNames = new Map(
    lines.map((line) => {
      const names = namesIn(line)
      const group = names.length
        ? undefined
        : highs.find(({ covers, group }) => group && covers(line))
      return [line, group?.group ? [group.group] : names]
    }),
  )

  /** Only the gaps between words show this column, so it is not certain that other cells go over it. */
  const isGuess = ({ items }: Column) =>
    items.length > 0 && items.every(({ table }) => table.doubts.includes(noLines))
  const made = lines.map((line): Row => {
    const own = rowNames.get(line) ?? []
    const covering = highs.filter(({ item, covers }) => covers(line) && !line.items.includes(item))
    const at = (column: Column) => {
      const isHere = (item: Item) => !!wide.get(item)?.includes(column)
      const direct = line.items.filter(isHere)
      return direct.length ? direct : covering.flatMap(({ item }) => (isHere(item) ? [item] : []))
    }
    const found = columns.flatMap((column, index): readonly Value[] => {
      const here = at(column)
      if (here.length)
        return here.map((item): Value => {
          const isOwn = line.items.includes(item)
          const isOther = isOwn && !!own.length && !doAgree(item.table.label, own)
          const under = wide.get(item) ?? []
          const over = coveredBy.get(item) ?? []
          const sure = high.get(item)?.sure ?? true
          return withHeadingsAbove({
            cell: withoutColon(item.cell) ?? item.cell,
            table: {
              ...item.table,
              label: isOwn && item.table.label.length ? item.table.label : own,
              headings: under.length > 1 ? column.heading : item.table.headings,
              doubts: [
                ...item.table.doubts,
                ...(isOther ? [otherRow] : []),
                ...(under.length > 1 && isGuess(column) && !item.table.doubts.includes(noLines)
                  ? [noLines]
                  : []),
              ],
            },
            empty: false,
            column: index,
            drawn: false,
            rows: sure && over.length > 1 ? over.map((one) => rowNames.get(one) ?? []) : [],
            headings: under.length > 1 ? under.map(({ heading }) => heading) : [],
            // A name of other rows only is a value of its own row.
            isName:
              isLabel(item) &&
              (!isOwn ||
                own.some(({ words }) => words.some((word) => item.cell.words.includes(word)))),
            shared: !isOwn && !sure,
            between: between.has(item),
          })
        })
      const beside = rivals.get(column)
      if (!beside || column.top > middleOf(line.span) || column.end < middleOf(line.span)) return []
      // Another heading stands lower over the same place, or another cell stands there.
      const isOther = (other: Column) =>
        (other.top > column.top && other.top < middleOf(line.span)) || at(other).length > 0
      if (beside.some(isOther)) return []
      const empty = emptyAt(look, striped ? undefined : grid, line, column, own)
      return empty ? [{ ...empty, column: index }] : []
    })
    return {
      names: own,
      group: usual(
        line.items.flatMap(({ table }) => table.context ?? []),
        (cell) => keyOf([cell]),
      ),
      values: found,
    }
  })
  // A bullet of a text has no name, and it says nothing.
  const says = ({ cell: { text } }: Value) => !!text && !saysNothing(text)
  const area = around(all.map(({ cell }) => cell))
  const title = usual(
    all.flatMap(({ table }) => table.title ?? []),
    (cell) => keyOf([cell]),
  )
  const rows = withDoubts(
    withNameColumns(made).filter(
      ({ names, values }) => values.some(says) || (names.length && values.length),
    ),
    isInFigure(look, area, title),
  )
  const isNamed = ({ table: { label, headings } }: Value) => label.length + headings.length > 0
  if (!rows.some(({ values }) => values.some(isNamed))) return
  const filled = rows.flatMap(({ values }) => values.filter(({ empty }) => !empty))
  if (isDrawing(columns, rows.length, filled)) return
  const first = Math.min(...values.map(({ cell }) => cell.y))
  const isRemarked = remarksOf(look)
  return {
    list: all.every(({ table }) => table.list),
    drawn: 2 * filled.filter(({ cell }) => isBoxed(grid, [cell])).length >= filled.length,
    area,
    title,
    left: leftOut(all, rows, columns, title),
    remarks: look.lines.flatMap(({ cells }) => {
      const [only] = cells
      const isIn =
        !!only && only.y > area.y && bottomOf(only) < bottomOf(area) && only.x < rightOf(area)
      if (!isIn || rightOf(cells.at(-1) ?? only) <= area.x) return []
      if (isColumnCount(look, only)) return [cellOf(cells.flatMap(({ words }) => words))]
      return only.y > first && only.words.some((word) => isRemarked.has(word)) ? [only] : []
    }),
    columns: columns.map(({ heading }) => heading),
    rows,
  }
}

/** The cells that stand in no row, no heading and not in the title, although they say something. */
function leftOut(
  all: readonly Item[],
  rows: readonly Row[],
  columns: readonly Column[],
  title: Cell | undefined,
) {
  const used = new Set<Placed>(title?.words)
  const use = (cells: readonly (Cell | undefined)[]) => {
    for (const cell of cells) for (const word of cell?.words ?? []) used.add(word)
  }
  for (const { heading } of columns) use(heading)
  for (const { names, group, values } of rows) {
    use([...names, group])
    for (const { cell, table } of values) use([cell, ...table.headings])
  }
  return all.flatMap(({ cell }) =>
    saysNothing(cell.text) || cell.words.some((word) => used.has(word)) ? [] : [cell],
  )
}

/** The place of a row in a column where no words stand. */
function emptyAt(look: Look, grid: Grid | undefined, line: Line, column: Column, names: Names) {
  const y = middleOf(line.span)
  const box = grid?.at(column.at, y)
  // Below the last line of a drawn column there is no cell of it, and no empty one.
  if (grid && !box && column.drawn) return
  const place: Area = {
    x: column.span.from,
    y: y - look.letters / 2,
    width: column.span.to - column.span.from,
    height: look.letters,
  }
  const isTaken = box
    ? !!grid?.cell(box)
    : cellsBetween(look.lines, place.y, bottomOf(place)).some(
        (cell) => shared(spanOf(cell), column.span) > 0,
      )
  if (isTaken) return
  // The doubts are those of the closest cells with the same row and with the same heading.
  const nearest = (items: readonly Item[], far: (item: Item) => number) =>
    items.reduce<Item | undefined>((a, b) => (a && far(a) <= far(b) ? a : b), undefined)?.table
  const inRow = nearest(line.items, ({ cell }) => Math.abs(middleX(cell) - column.at))
  const inColumn = nearest(column.items, ({ cell }) => Math.abs(middleY(cell) - y))
  const base = inColumn ?? inRow
  if (!base) return
  const cell: Cell = {
    ...(box
      ? { x: box.left, y: box.top, width: box.right - box.left, height: box.bottom - box.top }
      : place),
    words: [],
    text: '',
    value: false,
  }
  return {
    cell,
    table: {
      ...base,
      label: names,
      headings: column.heading,
      context: inRow?.context,
      doubts: [...new Set([...(inRow?.doubts ?? []), ...(inColumn?.doubts ?? [])])].filter(
        (doubt) => doubt !== besideHeading,
      ),
    },
    empty: true,
    drawn: isDrawn(look, box ? cell : place),
    rows: [],
    headings: [],
    isName: false,
    shared: false,
    between: false,
  }
}

/** The tables of an upright page, from the top. */
export const modelsOf = (look: Look): readonly Model[] =>
  tablesOf(itemsOf(look))
    .flatMap((items) => modelOf(look, items) ?? [])
    .sort((a, b) => a.area.y - b.area.y || a.area.x - b.area.x)
