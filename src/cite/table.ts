import type { Area } from '../engine/types.ts'
import { isScale } from './axis.ts'
import { banded } from './bands.ts'
import { isBar } from './bars.ts'
import {
  bottomOf,
  holdsX,
  median,
  middleX,
  middleY,
  rightOf,
  type Span,
  shared,
  spanOf,
} from './boxes.ts'
import {
  type Cell,
  cellOf,
  hasNumber,
  holds,
  isCode,
  isLoose,
  type Line,
  sameLine,
} from './cells.ts'
import { isColumnCount, isQuantity } from './column-kinds.ts'
import { sides } from './columns.ts'
import type { Placed } from './direction.ts'
import { rowOf as cellsBeside, Grid } from './drawn.ts'
import { entryOf } from './entries.ts'
import { gridAt } from './grid.ts'
import { withGroupEnd } from './group-end.ts'
import { headingsOver } from './headings.ts'
import { listAt } from './list.ts'
import { remembered } from './once.ts'
import type { Grid as Paper } from './paper.ts'
import { cellAt, cellsBetween, cellsOf, lineAt } from './places.ts'
import { Table } from './rows.ts'
import type { Plane, Rules } from './rules.ts'
import { doubtsOf, noHeading, noOthers, wideHeading } from './support.ts'
import { areTied, type Heads, headingLines, namesTable } from './table-heads.ts'
import { labelOf, ledFrom, rowOf, sectionOf, withoutMarks } from './table-names.ts'
import { titleOf } from './title.ts'
import { unitColumn } from './units.ts'
import { boxOf, extentOf, isSection, isSentence, within, zoneOf } from './zone.ts'

/** An upright page: its lines of cells, and what is drawn around them. */
export interface Look extends Paper {
  readonly plane: Plane
  readonly rules: Rules
  readonly lines: readonly Line[]
  readonly captions: readonly Cell[]
  /** The first word of each line of a caption. A table ends there. */
  readonly titles: ReadonlySet<Placed>
  /** The first word of each cell that goes over all columns. */
  readonly bars: ReadonlySet<Placed>
  /** Words that run in another direction, at their places on this page. */
  readonly sideways: readonly Placed[]
  /** The usual height of a word. */
  readonly letters: number
  /** The space between two words of running text, in heights of a word. */
  readonly space: number
  /** Rows below headings of an earlier page. None of these lines is a heading. */
  readonly body?: Span
}

/** A name of another row or column, with the name that this place has in the same column or line. */
export interface OtherName {
  readonly text: string
  /** Empty when it has none. */
  readonly own: string
  /**
   * All names of this place that are as exact as `own`. A wide heading over both columns, or a group
   * with both rows in it, is less exact.
   */
  readonly exact: readonly string[]
  /** The names in the other direction: those of the row for a column, and the headings for a row. */
  readonly across: readonly string[]
}

export interface TableParts {
  readonly row: readonly Cell[]
  /** Words in the same line that can belong to the row or to the values beside them. */
  readonly rest: readonly Cell[]
  /** The cells that name the row, from the group to the row itself. */
  readonly label: readonly Cell[]
  /** From the top. */
  readonly headings: readonly Cell[]
  readonly title: Cell | undefined
  /** The heading of the group of rows. */
  readonly context: Cell | undefined
  /** Set for a row below the last group that belongs to none, such as the total of all rows. */
  readonly outside?: true
  /** Set for a quantity in the first column: the names of its row stand behind it. */
  readonly behind?: true
  /** The headings over the names of the rows. */
  readonly corner: readonly Cell[]
  /** The names of the other rows and the headings of the other columns. These are many. */
  readonly others: () => readonly OtherName[]
  /** What the page leaves open about the names. */
  readonly doubts: readonly string[]
  /** Set for a list, which has no lines around its cells, no headings and no title. */
  readonly list: boolean
  /** Set for an entry of a list of contents or of an index. */
  readonly contents?: true
  /** Where the rows and headings are that were compared. A part of the table can be outside of it. */
  readonly area?: Area
}

/** Parts of the table around a place, or nothing when the place is in running text. */
export function tableAt(look: Look, place: Area): TableParts | undefined {
  const cell = cellAt(look.lines, place)
  if (isColumnCount(look, cell)) return
  const parts = partsAt(look, place)
  if (!parts) return
  const table = withGroupEnd(look, besideFirst(look, cell, { ...parts, label: withoutUnit(parts) }))
  const own = cellAt(look.lines, place)
  const [name] = table.label
  // "4 = 0100" has the name of its value in the same cell.
  const sign = own?.words.findIndex(({ text }) => text === '=') ?? -1
  // "n = 49 | n = 15" says the same in each column, and names no value.
  const starts = own && sign > 0 ? `${cellOf(own.words.slice(0, sign)).text} =` : ''
  const isSame = table.row.some((cell) => cell !== own && starts && cell.text.startsWith(starts))
  if (own && sign > 0 && !isSame && (own.words[sign]?.x ?? Infinity) < place.x)
    return { ...table, label: [cellOf(own.words.slice(0, sign))], doubts: [], list: true }
  // A row of "2412 MHz | 5180 MHz" has values only.
  const unit = ({ text }: Cell) => /^[\d.,]+ ?(\p{L}+)$/u.exec(text)?.[1]
  const isAlike = !!own && !!name && !!unit(own) && unit(own) === unit(name)
  const isEntry = !!name && !table.headings.length && isCounter(look, place)
  return isAlike || isEntry
    ? { ...table, label: [], doubts: [], list: isEntry || table.list }
    : table
}

/**
 * "Load (kg) | Fan | Current (A)": a quantity in the first column is a value too. The names behind it
 * name its row.
 */
function besideFirst(look: Look, own: Cell | undefined, table: TableParts): TableParts {
  const heading = table.headings.at(-1)
  if (!own?.value || table.label.length || table.list || !heading) return table
  if (!isQuantity(heading.text)) return table
  const last = cellsBetween(look.lines, own.y, bottomOf(own)).findLast(
    (cell) => cell.x > rightOf(own) && cell.value && sameLine(cell, own),
  )
  const names = last && partsAt(look, last)?.label
  if (!names?.some((name) => holds(name, own))) return table
  const label = names.filter((name) => !holds(name, own))
  return label.length ? { ...table, label, behind: true } : table
}

/** "mW" below "Unit" says how the row is measured, and is no second name of it. */
function withoutUnit({ label, corner }: TableParts) {
  const heads = corner.filter(({ text }) => unitColumn.test(text))
  const isUnit = (cell: Cell) =>
    /^\D\S{0,9}$/u.test(cell.text) && heads.some((head) => shared(spanOf(head), spanOf(cell)) > 0)
  return label.filter((cell, i) => !i || !isUnit(cell))
}

const countOf = ({ text }: Cell) => Number(/^(\d{1,3})[.)]?(?= |$)/u.exec(text)?.[1])
const counted = remembered<readonly Line[], readonly Cell[]>()
const named = remembered<Cell, boolean>()

/** Whether a place has the number of an entry, as "12" in "11 Flash | 12 Speaker | 13 Strap". */
function isCounter({ lines, letters }: Look, place: Area) {
  const own = cellAt(lines, place)
  if (!own || own.led) return false
  /** Whether words stand behind the number, in its cell or right beside it. */
  const isNamed = (cell: Cell) =>
    (cell.words.length > 1 && !hasNumber(cell)) ||
    cellsBetween(lines, cell.y, bottomOf(cell)).some((name) => {
      const gap = name.x - rightOf(cell)
      return (
        /^\P{N}*\p{L}{2}/u.test(name.text) && sameLine(name, cell) && gap > 0 && gap < 2 * letters
      )
    })
  const entries = counted(lines, '', () =>
    cellsOf(lines).filter((cell) => countOf(cell) > 0),
  ).filter(
    (cell) =>
      Math.min(Math.abs(cell.x - own.x), Math.abs(rightOf(cell) - rightOf(own))) < 0.6 * letters &&
      named(cell, letters, () => isNamed(cell)),
  )
  const at = entries.indexOf(own)
  // The page numbers of a list of contents come again, or leave some out.
  const counts = entries.slice(Math.max(0, at - 2), at + 3).map(countOf)
  return (
    at >= 0 && counts.length > 2 && counts.every((n, i) => !i || n === (counts[i - 1] ?? 0) + 1)
  )
}

function partsAt(look: Look, place: Area): TableParts | undefined {
  const withDoubts = (table: TableParts | undefined, drawn?: 'cells' | 'rows') =>
    table && { ...table, doubts: doubtsOf(look, place, table, drawn) }
  const cells = withDoubts(gridAt(look, place), 'cells')
  if (cells) return cells
  const table = columnsAt(look, place)
  const gaps = withDoubts(table)
  const rows = withDoubts(bandsAt(look, place), 'cells')
  const isBetter = ({ doubts, headings }: TableParts) =>
    !gaps || (doubts.length <= gaps.doubts.length && headings.length >= gaps.headings.length)
  if (rows && isBetter(rows)) return rows
  // The first line can stand below the headings, or below a wide one over all of them. The rows are
  // sure when both ways name them alike.
  const nameOf = (cells: readonly Cell[]) => cells.map(({ text }) => text).join(' ')
  const wide = table && rows ? table.headings.length - rows.headings.length : -1
  const isPart =
    !!table &&
    !!rows &&
    nameOf(rows.headings) === nameOf(table.headings.slice(wide)) &&
    // A wide heading that is read in parts does not stand alone in its line.
    (!rows.headings.length ||
      table.headings
        .slice(0, wide)
        .every((cell) =>
          cellsBetween(look.lines, cell.y, bottomOf(cell)).every(
            (one) => one === cell || !sameLine(one, cell),
          ),
        ))
  if (table && rows && isPart && rows.label.length) {
    const group = rows.context ?? table.context
    const names = [nameOf(rows.label), nameOf([...(group ? [group] : []), ...rows.label])]
    if (names.includes(nameOf(table.label))) {
      // The name of the first group stands right below the headings, and is none of them.
      const headings = table.headings.filter(
        (cell, i) => !i || !isGroupLine(look, place, cell, table.headings),
      )
      return withDoubts({ ...table, headings, label: rows.label, context: group }, 'rows')
    }
  }
  // A list of contents has no headings, and a part of an index has only its letter.
  const isLetter = table?.headings.every(({ text }) => /^(?:\p{L}|\d+)$/u.test(text)) ?? true
  const entry = isLetter ? entryOf(look, place) : undefined
  if (entry && (entry.title || !table?.headings.length)) return withDoubts(entry)
  const list = table?.marked ? undefined : listAt(look, place)
  return withDoubts(list) ?? gaps ?? withDoubts(entryAt(look, place))
}

/** The same for a table that has lines between its rows and none between its columns. */
function bandsAt(look: Look, place: Area): TableParts | undefined {
  const drawn = banded(look, place)
  return drawn && gridAt(drawn, place, true)
}

/** Whether a cell below some headings is alone in its row. */
function isGroupLine(look: Look, place: Area, cell: Cell, headings: readonly Cell[]) {
  const drawn = banded(look, place)
  const grid = drawn && Grid.of(drawn)
  const box = grid?.at(middleX(cell), middleY(cell))
  return (
    !!grid &&
    !!box &&
    grid.cell(box)?.text === cell.text &&
    cellsBeside(grid, box).filter((one) => grid.cell(one)).length === 1 &&
    headings.some((other) => other !== cell && bottomOf(other) <= box.top + grid.near)
  )
}

/** A single entry of a contents page. */
function entryAt(look: Look, place: Area): TableParts | undefined {
  const near = cellsBetween(look.lines, place.y, bottomOf(place))
  if (!near.some((cell) => cell.led && holds(cell, place))) return
  for (const { cells } of look.lines) {
    const led = cells.findIndex((cell) => cell.led && holds(cell, place))
    const own = cells[led]
    if (!own) continue
    const label = ledFrom(look, cells, led)
    return {
      row: [...label, own],
      rest: [],
      label,
      headings: [],
      title: undefined,
      context: undefined,
      corner: [],
      others: noOthers,
      doubts: [],
      list: true,
      contents: true,
    }
  }
  return
}

function columnsAt(look: Look, place: Area): Parts | undefined {
  const line = lineAt(look.lines, place)
  if (line < 0) return
  // The letters of a table can be larger than the ones of the text around it.
  const height = median(
    (look.lines[line]?.cells ?? []).flatMap(({ words }) => words.map((word) => word.height)),
  )
  const tall = { ...look, letters: Math.max(look.letters, height ?? 0) }
  const zone = frameOf(look, place) ?? zoneOf(look, line, place)
  const lines = inZone(look, `${zone.from} ${zone.to}`, () => within(look.lines, zone))
  const at = lineAt(lines, place)
  const own = lines[at]
  const cell = cellAt(lines, place)
  if (!own || !cell) return
  const { left, right, top, bottom } = boxOf(look.rules, place)
  const boxed = !!left && !!right && !!top && !!bottom
  if (!boxed && (isSentence(cell, zone) || isSection(own))) return
  // The caption of a table beside this one is no border, so these are told apart first.
  const wide = extentOf(lines, at, tall, place, zone, false)
  const side = sides(partOf(lines, wide), look, zone, place)
  const near = side === zone ? lines : within(lines, side)
  const now = lineAt(near, place)
  const { first, last } = extentOf(near, now, tall, place, side)
  const rows = { lines: partOf(near, { first, last }), at: now - first, zone: side }
  if (rows.lines.filter(({ cells }) => cells.length > 1).length < (own.cells.length > 1 ? 1 : 2))
    return
  const table = Table.of(look, rows.zone, rows.lines, rows.at, place)
  if (table.columns.length < 2) return
  if (!boxed && own.cells.length === 1 && cell.width > 0.6 * (rows.zone.to - rows.zone.from)) return
  const parts = partsOf(table, rows.at, place)
  // A chart has its numbers beside the scale. A row of a table has a name, or three cells and a heading.
  const isNamed =
    parts.label.some(({ words }) => words.some(({ text }) => /\p{L}{2}/u.test(text))) ||
    (parts.headings.length > 0 && own.cells.length > 2)
  if (!isNamed && [cell, ...parts.label].some((one) => isScale(one, look))) return
  return boxed || isTable(parts, table, rows.at, place) ? parts : undefined
}

const inZone = remembered<Look, readonly Line[]>()
const blocks = remembered<readonly Line[], readonly Line[]>()
const partOf = (lines: readonly Line[], { first, last }: Record<'first' | 'last', number>) =>
  blocks(lines, `${first} ${last}`, () => lines.slice(first, last + 1))

/** Words side by side by chance have neither a name nor a heading, or stand in running text. */
function isTable(
  { label, headings }: Parts,
  { lines, zone, look }: Table,
  at: number,
  place: Area,
) {
  const letters = look.letters
  const several = lines.filter(({ cells }) => cells.length > 1).length
  const full = lines.filter(({ cells }) => cells.length > 2).length
  const form = label.some(({ text }) => /[:=]$/u.test(text))
  if (form) return true
  if (several < 2 || (!label.length && !headings.length && full < 3)) return false
  if (headings.length) return full > 2 || !label.some((cell) => isSentence(cell, zone))
  if (label.some((cell) => isSentence(cell, zone))) return false
  // A line of text right above or below runs through the gap before the value.
  const own = lines[at]
  return !look.lines.some(({ cells }) =>
    cells.some((cell) => {
      const gap = cell.y > place.y ? cell.y - bottomOf(place) : place.y - bottomOf(cell)
      return (
        !own?.cells.includes(cell) &&
        gap > -0.3 * letters &&
        gap < 0.6 * letters &&
        cell.x < place.x - letters &&
        rightOf(cell) > place.x &&
        cell.words.filter(({ text }) => /^\p{L}{2,}/u.test(text)).length > 3
      )
    }),
  )
}

/** The outer sides of a table with drawn cells, which can hold several rows each. */
function frameOf(look: Look, place: Area): Span | undefined {
  const grid = Grid.of(look)
  const own = grid.at(middleX(place), middleY(place))
  if (!own) return
  const y = middleY(place)
  const row = [...grid.walk(own, 'left', y), own, ...grid.walk(own, 'right', y)]
  const [from, to] = [
    Math.min(...row.map(({ left }) => left)),
    Math.max(...row.map(({ right }) => right)),
  ]
  return row.length > 2 &&
    !look.rules.across.some(
      (rule) =>
        Math.abs(rule.at - own.top) < grid.near &&
        (rule.from < from - grid.near || rule.to > to + grid.near),
    )
    ? { from, to }
    : undefined
}

interface Parts extends TableParts {
  /** Set when the letters of the headings or a line below them mark them. */
  readonly marked: boolean
}

const headsOf = remembered<Table, Heads>()
const titles = remembered<Table, Cell | undefined>()
const areas = remembered<Table, Area>()
const tops = remembered<Table, ReturnType<typeof topOf>>()

/** The headings of a column, and the line above them that names the whole table. */
function topOf(table: Table, heads: Heads, column: number) {
  const { lines, look, held, numeric } = table
  // A line above the headings that stands alone names the table.
  const [above, ...lower] = heads.lines
  const [next] = lower
  // Other headings stand beside the middle of a high one, between its first line and its last one.
  const end = above ? bottomOf(above) - 0.2 * look.letters : 0
  const [under, ...more] = lower.flatMap(({ cells }) => cells.filter(({ y }) => y >= end))
  const isPart =
    !!under &&
    !more.length &&
    !!next?.cells.some(({ y }) => y < end) &&
    !!above?.cells.some((cell) => shared(spanOf(cell), spanOf(under)) > 0)
  const alone = above?.cells.length === 1 && next && !isPart ? above.cells[0] : undefined
  const names = alone && (isBar(look, alone) || namesTable(alone, table)) ? alone : undefined
  const cells = lines.flatMap((line) => (line.cells.length > 1 ? line.cells : []))
  const found = headingsOver(names ? heads.lines.slice(1) : heads.lines, column, {
    held,
    numeric,
    align: table.align,
    rules: look.rules,
    letters: look.letters,
    width: Math.max(...cells.map(rightOf)) - Math.min(...cells.map(({ x }) => x)),
  })
  return { names, found, tied: areTied(table, heads, found.cells, column) }
}

/**
 * The headings with the one that a value stands exactly under, when the lowest of them stands beside
 * the value. A merged cell can open a column of its own, and then the headings are one column off.
 */
function exactly(cells: readonly Cell[], heads: Heads, own: Area, letters: number) {
  const lowest = cells.at(-1)
  const [line, second] = heads.lines
  if (!lowest || !line || second || shared(spanOf(lowest), spanOf(own)) > 0) return cells
  const over = line.cells.find(
    (cell) =>
      (lowest.value || !cell.value) &&
      holdsX(spanOf(cell), middleX(own)) &&
      Math.min(
        Math.abs(cell.x - own.x),
        Math.abs(rightOf(cell) - rightOf(own)),
        Math.abs(middleX(cell) - middleX(own)),
      ) <
        0.2 * letters,
  )
  return over ? [...cells.slice(0, -1), over] : cells
}

function partsOf(table: Table, at: number, place: Area): Parts {
  const { lines, look, zone, numeric } = table
  const own = lines[at]
  const heads = headsOf(table, at, () => headingLines(table, at))
  const body = heads.first + heads.lines.length
  const column = table.columnAt(middleX(place))
  const title = titles(table, '', () => titleOf(look, zone, lines))
  const inHeading =
    own &&
    numeric.size > 0 &&
    table.kind(own) === 'heading' &&
    !lines.slice(0, at).some((line) => table.kind(line) === 'body')
  // "Level 1" in the first row is a heading, although a number was looked for.
  const isName =
    own?.cells.some((cell) => holds(cell, place) && !cell.value) &&
    !lines.slice(0, at).some(({ cells }) => cells.length > 1)
  const { names, found, tied } = tops(table, `${heads.first} ${heads.lines.length} ${column}`, () =>
    topOf(table, heads, column),
  )
  // A line over all columns is a heading when the table has a title too.
  const wide = names && title && title.y < names.y && isShort(names) ? [names] : []
  const value = own?.cells.find((cell) => holds(cell, place)) ?? place
  const headings = tied ? [...wide, ...exactly(found.cells, heads, value, look.letters)] : []
  const row = rowOf(table, at, place, body)
  const first = withoutMarks(labelOf(table, at, row, place, body))
  const last = first.length ? Math.max(...first.map(rightOf)) : Infinity
  const beside = (own?.cells ?? []).filter(
    (cell) => cell.x > last && rightOf(cell) < place.x && /[\p{L}\d]/u.test(cell.text),
  )
  const others = beside.findIndex((cell) => !isCode(cell))
  const codes = beside.slice(0, others < 0 ? beside.length : others)
  const label = [...first, ...codes]
  const isForm = label.some(({ text }) => /[:=]$/u.test(text))
  // Forms and the entries of a contents page have no headings.
  const led = own?.cells.findIndex((cell) => cell.led && holds(cell, place)) ?? -1
  const isEntry = led > 0 && !own?.cells[led + 1]?.value
  const doubts: string[] = []
  if (!inHeading && !isName && (headings.length || !(isForm || isEntry))) {
    if (!headings.length) doubts.push(noHeading)
    if (found.unsure || headings.some((cell) => isLoose(cell, look.letters)))
      doubts.push(wideHeading)
  }
  const nameColumns = new Set(label.map((cell) => table.columnAt(middleX(cell))))
  const isCorner = (cell: Cell) => nameColumns.has(table.columnAt(middleX(cell)))
  // Without one clear heading the others say nothing.
  const heading = headings.length && !found.unsure ? heads.lines : []
  const over = new Set(headings.flatMap(({ words }) => words))
  const isOwn = ({ words }: Cell) => words.some((word) => over.has(word))
  const corner = heading.flatMap(({ cells }) => cells.filter((one) => isCorner(one) && !isOwn(one)))
  const context = sectionOf(table, at, label, body)
  const otherNames = () => {
    const textOf = ({ text }: Cell) => text
    const [rowNames, columnNames] = [label.map(textOf), headings.map(textOf)]
    const columns = heading.flatMap(({ cells, y, height }) => {
      const own = cells.filter(isOwn).map(textOf)
      const exact = headings.filter((cell) => bottomOf(cell) > y + height / 2).map(textOf)
      return cells
        .filter((cell) => !isCorner(cell) && !isOwn(cell))
        .map(({ text }) => ({ text, own: own.join(' '), exact, across: rowNames }))
    })
    const ownNames = new Map(
      [...nameColumns].map((column) => {
        const own = label.find((one) => table.columnAt(middleX(one)) === column)?.text ?? ''
        const right = label.filter((one) => table.columnAt(middleX(one)) >= column)
        return [column, { own, exact: right.map(textOf) }]
      }),
    )
    const all = { own: context?.text ?? '', exact: rowNames }
    const rows = lines.slice(body).flatMap(({ cells }) =>
      cells.filter(isCorner).map((cell) => ({
        text: cell.text,
        // A line with one cell names a group of rows.
        ...((cells.length > 1 && ownNames.get(table.columnAt(middleX(cell)))) || all),
        across: columnNames,
      })),
    )
    return [...columns, ...rows]
  }
  return {
    row: numeric.size ? [...label, ...row] : row,
    rest: own?.cells.filter((cell) => !cell.value && !label.includes(cell)) ?? [],
    label: label.map(withoutSign),
    headings,
    title: title ?? names,
    context,
    corner,
    others: otherNames,
    doubts,
    list: false,
    area: areas(table, '', () =>
      cellOf(lines.flatMap(({ cells }) => cells.flatMap(({ words }) => words))),
    ),
    marked: headings.length > 0 && (table.stands(body - 1) || table.ruleBelow(body - 1)),
  }
}

/** "Bad packets = 12": the sign belongs to neither of them. */
const withoutSign = (cell: Cell) =>
  cell.words.length > 1 && cell.words.at(-1)?.text === '=' ? cellOf(cell.words.slice(0, -1)) : cell

/** Not the end of a sentence. */
const isShort = ({ text, words }: Cell) => words.length < 7 && !/^\p{Ll}|[.,;:]$/u.test(text)
