import type { Area } from '../engine/types.ts'
import { isScale } from './axis.ts'
import { banded } from './bands.ts'
import { bottomOf, median, middleX, middleY, rightOf, type Span, shared, spanOf } from './boxes.ts'
import { aboutNumbers, type Cell, cellOf, hasNumber, type Line, sameLine } from './cells.ts'
import { quoted } from './choose.ts'
import { holds, sides } from './columns.ts'
import type { Placed } from './direction.ts'
import { Grid } from './drawn.ts'
import { entryOf } from './entries.ts'
import { formAt } from './form.ts'
import { gridAt } from './grid.ts'
import { headingsOver } from './headings.ts'
import { listAt } from './list.ts'
import type { Grid as Paper } from './paper.ts'
import { Table } from './rows.ts'
import type { Plane, Rules } from './rules.ts'
import { areTied, headingLines, isRest, namesTable } from './table-heads.ts'
import {
  furtherOf,
  hasMore,
  labelOf,
  ledFrom,
  named,
  namesBeside,
  rowOf,
  sectionOf,
} from './table-names.ts'
import { titleOf } from './title.ts'
import { turnedOver } from './turned.ts'
import { boxOf, extentOf, isSection, isSentence, within, zoneOf } from './zone.ts'

/** An upright page: its lines of cells, and what is drawn around them. */
export interface Look extends Paper {
  readonly plane: Plane
  readonly rules: Rules
  readonly lines: readonly Line[]
  readonly captions: readonly Cell[]
  /** Words that run in another direction, at their places on this page. */
  readonly sideways: readonly Placed[]
  /** The usual height of a word. */
  readonly letters: number
  /** The space between lines of running text, in heights of a word. */
  readonly leading: number | undefined
  /** The space between two words of running text, in heights of a word. */
  readonly space: number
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
  /** The headings over the names of the rows. */
  readonly corner: readonly Cell[]
  /** The names of the other rows and the headings of the other columns. */
  readonly others: readonly OtherName[]
  readonly notes: readonly string[]
}

/** Parts of the table around a place, or nothing when the place is in running text. */
export function tableAt(look: Look, place: Area): TableParts | undefined {
  const table = partsAt(look, place)
  if (!table) return
  const own = look.lines.flatMap(({ cells }) => cells).find((cell) => holds(cell, place))
  const [name] = table.label
  // "4 = 0100" has the name of its value in the same cell.
  const sign = own?.words.findIndex(({ text }) => text === '=') ?? -1
  if (own && sign > 0 && (own.words[sign]?.x ?? Infinity) < place.x)
    return { ...table, label: [cellOf(own.words.slice(0, sign))], notes: [] }
  // A row of "2412 MHz | 5180 MHz" has values only.
  const unit = ({ text }: Cell) => /^[\d.,]+ ?(\p{L}+)$/u.exec(text)?.[1]
  const isAlike = !!own && !!name && !!unit(own) && unit(own) === unit(name)
  const isEntry = !!name && !table.headings.length && isCounter(look, place)
  return isAlike || isEntry ? { ...table, label: [], notes: [] } : table
}

/** Whether a place has the number of an entry, as "12" in "11 Flash | 12 Speaker | 13 Strap". */
function isCounter({ lines, letters }: Look, place: Area) {
  const cells = lines.flatMap((line) => line.cells)
  const own = cells.find((cell) => holds(cell, place))
  const number = ({ text }: Cell) => Number(/^(\d{1,3})[.)]?(?= |$)/u.exec(text)?.[1])
  if (!own || own.led) return false
  const isEntry = (cell: Cell) =>
    Math.min(Math.abs(cell.x - own.x), Math.abs(rightOf(cell) - rightOf(own))) < 0.6 * letters &&
    ((cell.words.length > 1 && !hasNumber(cell)) ||
      cells.some((name) => {
        const gap = name.x - rightOf(cell)
        return (
          /^\P{N}*\p{L}{2}/u.test(name.text) && sameLine(name, cell) && gap > 0 && gap < 2 * letters
        )
      }))
  const entries = cells.filter((cell) => number(cell) > 0 && isEntry(cell))
  const at = entries.indexOf(own)
  // The page numbers of a list of contents come again, or leave some out.
  const counts = entries.slice(Math.max(0, at - 2), at + 3).map(number)
  return (
    at >= 0 && counts.length > 2 && counts.every((n, i) => !i || n === (counts[i - 1] ?? 0) + 1)
  )
}

function partsAt(look: Look, place: Area): TableParts | undefined {
  const drawn = gridAt(look, place)
  if (drawn) return drawn
  const table = columnsAt(look, place)
  const isClear = !!table?.label.length && table.headings.length > 0 && !table.notes.length
  const rows = isClear ? undefined : bandsAt(look, place)
  const isBetter = ({ notes, headings }: TableParts) =>
    !table || (notes.length <= table.notes.length && headings.length >= table.headings.length)
  if (rows && isBetter(rows)) return rows
  // A list of contents has no headings, and a part of an index has only its letter.
  const isLetter = table?.headings.every(({ text }) => /^(?:\p{L}|\d+)$/u.test(text)) ?? true
  const entry = isLetter || table?.guess ? entryOf(look, place) : undefined
  if (entry && (entry.title || !table?.headings.length || table.guess)) return entry
  const list = table?.marked ? undefined : listAt(look, place)
  const isEmpty = !table?.label.length && !table?.headings.length
  return list ?? (isEmpty ? formAt(look, place) : undefined) ?? table ?? entryAt(look, place)
}

/** The same for a table that has lines between its rows and none between its columns. */
function bandsAt(look: Look, place: Area): TableParts | undefined {
  const drawn = banded(look, place)
  const parts = drawn && gridAt(drawn, place, true)
  if (!parts) return
  // The names of a scale beside a chart with lines are no table.
  const own = parts.row.find((cell) => holds(cell, place))
  const isNamed = parts.label.some(({ text }) => /\p{L}{2}/u.test(text))
  return !isNamed && [own, ...parts.label].some((one) => one && isScale(one, look))
    ? undefined
    : parts
}

/** A single entry of a contents page. */
function entryAt(look: Look, place: Area): TableParts | undefined {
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
      others: [],
      notes: [],
    }
  }
  return
}

function columnsAt(look: Look, place: Area): Parts | undefined {
  const line = look.lines.findIndex(({ cells }) => cells.some((cell) => holds(cell, place)))
  if (line < 0) return
  // The letters of a table can be larger than the ones of the text around it.
  const height = median(
    (look.lines[line]?.cells ?? []).flatMap(({ words }) => words.map((word) => word.height)),
  )
  const tall = { ...look, letters: Math.max(look.letters, height ?? 0) }
  const zone = frameOf(look, place) ?? zoneOf(look, line, place)
  const lines = within(look.lines, zone)
  const at = lines.findIndex(({ cells }) => cells.some((cell) => holds(cell, place)))
  const own = lines[at]
  const cell = own?.cells.find((cell) => holds(cell, place))
  if (!own || !cell) return
  const { left, right, top, bottom } = boxOf(look.rules, place)
  const boxed = !!left && !!right && !!top && !!bottom
  if (!boxed && (isSentence(cell, zone) || isSection(own))) return
  // The caption of a table beside this one is no border, so these are told apart first.
  const wide = extentOf(lines, at, tall, place, zone, false)
  const side = sides(lines.slice(wide.first, wide.last + 1), look, zone, place)
  const near = side === zone ? lines : within(lines, side)
  const now = near.findIndex(({ cells }) => cells.some((cell) => holds(cell, place)))
  const { first, last } = extentOf(near, now, tall, place, side)
  const rows = { lines: near.slice(first, last + 1), at: now - first, zone: side }
  if (rows.lines.filter(({ cells }) => cells.length > 1).length < (own.cells.length > 1 ? 1 : 2))
    return
  const table = new Table(look, rows.zone, rows.lines, rows.at, place)
  if (table.columns.length < 2) return
  if (!boxed && own.cells.length === 1 && cell.width > 0.6 * (rows.zone.to - rows.zone.from)) return
  const parts = partsOf(table, place)
  // A chart has its numbers beside the scale. A row of a table has a name, or three cells and a heading.
  const isNamed =
    parts.label.some(({ words }) => words.some(({ text }) => /\p{L}{2}/u.test(text))) ||
    (parts.headings.length > 0 && !parts.guess && own.cells.length > 2)
  if (!isNamed && [cell, ...parts.label].some((one) => isScale(one, look))) return
  return boxed || isTable(parts, table, place) ? parts : undefined
}

/** Words side by side by chance have neither a name nor a heading, or stand in running text. */
function isTable({ label, headings, guess }: Parts, { lines, at, zone, look }: Table, place: Area) {
  const letters = look.letters
  const several = lines.filter(({ cells }) => cells.length > 1).length
  const full = lines.filter(({ cells }) => cells.length > 2).length
  const form = label.some(({ text }) => /[:=]$/u.test(text))
  if (form) return true
  if (several < 2 || (!label.length && (!headings.length || guess) && full < 3)) return false
  if (headings.length && !guess) return full > 2 || !label.some((cell) => isSentence(cell, zone))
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
  const grid = new Grid(look)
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
  /** Set when nothing marks the headings. */
  readonly guess: boolean
  /** Set when the letters of the headings or a line below them mark them. */
  readonly marked: boolean
}

function partsOf(table: Table, place: Area): Parts {
  const { lines, at, look, zone, held, numeric } = table
  const notes: string[] = []
  const own = lines[at]
  const heads = headingLines(table)
  const body = heads.first + heads.lines.length
  const column = table.columnAt(middleX(place))
  const title = titleOf(look, zone, lines)
  const inHeading =
    own &&
    numeric.size > 0 &&
    table.kind(own) === 'heading' &&
    !lines.slice(0, at).some((line) => table.kind(line) === 'body')
  // "Level 1" in the first row is a heading, although a number was looked for.
  const isName =
    own?.cells.some((cell) => holds(cell, place) && !cell.value) &&
    !lines.slice(0, at).some(({ cells }) => cells.length > 1)
  // A line above the headings that stands alone names the table.
  const [above] = heads.lines
  const alone = above?.cells.length === 1 && heads.lines.length > 1 ? above.cells[0] : undefined
  const names = alone && namesTable(alone, table) ? alone : undefined
  const cells = lines.flatMap((line) => (line.cells.length > 1 ? line.cells : []))
  const found = headingsOver(names ? heads.lines.slice(1) : heads.lines, column, {
    held,
    numeric,
    align: table.align,
    rules: look.rules,
    letters: look.letters,
    leading: look.leading,
    width: Math.max(...cells.map(rightOf)) - Math.min(...cells.map(({ x }) => x)),
  })
  const tied = areTied(table, heads, found.cells, middleX(place))
  // A line over all columns is a heading when the table has a title too.
  const wide = names && title && isShort(names) ? [names] : []
  const firsts = table.columns.map((_, i) =>
    lines.flatMap((line) => table.cellIn(line, i) ?? []).at(0),
  )
  const turned = turnedOver(look.sideways, table.columns, firsts, column, look.letters)
  const headings = turned ? [turned] : tied ? [...wide, ...found.cells] : []
  const row = rowOf(table, place, body)
  const only = lines.filter((line) => table.kind(line) === 'body').length === 1
  // The first of a single row of numbers is a value like the others.
  const {
    cells: first,
    missing,
    unsure,
  } = only && own?.cells.every(({ value }) => value)
    ? { cells: [], missing: false, unsure: false }
    : named(labelOf(table, row, place, body))
  const further = furtherOf(table, first, body, column)
  const label = [...first, ...further.cells]
  if (further.alike) notes.push('Another row has the same name as this row. Look at the page.')
  const isForm = label.some(({ text }) => /[:=]$/u.test(text))
  // Forms and the entries of a contents page have no headings.
  const led = own?.cells.findIndex((cell) => cell.led && holds(cell, place)) ?? -1
  const isEntry = led > 0 && !own?.cells[led + 1]?.value
  if (!inHeading && !isName && (headings.length || !(isForm || isEntry))) {
    if (!headings.length) notes.push('No heading was found above this value. Look at the page.')
    else if (found.unsure && !turned)
      notes.push(
        'Which wide heading belongs to this column is not clear, so it is left out. Look at the page.',
      )
    else if (found.open.length && !turned)
      notes.push(
        `How many columns ${found.open.map(({ text }) => quoted(text)).join(' and ')} stands for is not clear. Look at the page.`,
      )
    else if (heads.guess && !turned)
      notes.push('Nothing marks the headings of this table. The first row is taken for them.')
  }
  if (missing) notes.push('This row has no name of its own.')
  const [name, ...more] = headings
  if (
    !turned &&
    name &&
    !more.length &&
    (isRest(name, heads.lines) || hasMore(name, headings, look))
  )
    notes.push(`The heading ${quoted(name.text)} can have more words. Look at the page.`)
  const beside = namesBeside(table, label, body, column)
  if (beside)
    notes.push(
      `Names stand in two columns of these rows, and this row can belong to ${quoted(beside.text)}. Look at the page.`,
    )
  if (label.some((cell) => hasMore(cell, label, look)))
    notes.push('The name of this row can have more words. Look at the page.')
  notes.push(
    ...aboutNumbers(
      label,
      lines
        .slice(body)
        .flatMap(({ cells }) =>
          cells.filter((cell) => label[0] && shared(spanOf(cell), spanOf(label[0])) > 0),
        ),
    ),
  )
  if (unsure) notes.push('Which rows a name holds for is not clear here. Look at the page.')
  const nameColumns = new Set(label.map((cell) => table.columnAt(middleX(cell))))
  const isCorner = (cell: Cell) => nameColumns.has(table.columnAt(middleX(cell)))
  // Without one clear heading the others say nothing.
  const heading = headings.length && !turned && !found.unsure ? heads.lines : []
  const over = new Set(headings.flatMap(({ words }) => words))
  const isOwn = ({ words }: Cell) => words.some((word) => over.has(word))
  const corner = heading.flatMap(({ cells }) => cells.filter((one) => isCorner(one) && !isOwn(one)))
  const context = sectionOf(table, label, body)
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
  return {
    row: numeric.size ? [...label, ...row] : row,
    rest: own?.cells.filter((cell) => !cell.value && !label.includes(cell)) ?? [],
    label: label.map(withoutSign),
    headings,
    title: title ?? names,
    context,
    corner,
    others: [...columns, ...rows],
    notes,
    guess: heads.guess,
    marked: headings.length > 0 && (table.stands(body - 1) || table.ruleBelow(body - 1)),
  }
}

/** "Bad packets = 12": the sign belongs to neither of them. */
const withoutSign = (cell: Cell) =>
  cell.words.length > 1 && cell.words.at(-1)?.text === '=' ? cellOf(cell.words.slice(0, -1)) : cell

/** Not the end of a sentence. */
const isShort = ({ text, words }: Cell) => words.length < 7 && !/^\p{Ll}|[.,;:]$/u.test(text)
