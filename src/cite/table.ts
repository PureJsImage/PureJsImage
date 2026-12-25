import type { Area } from '../engine/types.ts'
import { isScale } from './axis.ts'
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
import { aboutNumbers, type Cell, cellOf, isValue, isYear, type Line, sameLine } from './cells.ts'
import { quoted } from './choose.ts'
import type { Placed } from './direction.ts'
import { gridAt } from './grid.ts'
import { goesOn, headingsOver, split } from './headings.ts'
import { namesIn } from './labels.ts'
import type { Grid } from './paper.ts'
import { type Plane, type Rules, styleOf } from './rules.ts'
import { isCaption, titleOf } from './title.ts'
import { turnedOver } from './turned.ts'
import { boxOf, extentOf, isSection, isSentence, within, zoneOf } from './zone.ts'

/** An upright page: its lines of cells, and what is drawn around them. */
export interface Look extends Grid {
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

/** Words, or the number at the end of a name, as in "Phase 2". */
const isMark = ({ text, value }: Cell) => !value || /^\d$/u.test(text)
/** Whether a line has short names, some with their number behind them in a cell of its own. */
const isOfNames = ({ cells }: Line) =>
  !cells[0]?.value && cells.every((cell) => isMark(cell) && cell.words.length < 5)
/** Years beside words are headings. */
const hasValues = ({ cells }: Line) => {
  const values = cells.filter(({ value }) => value)
  const years = values.length < cells.length && values.every(({ text }) => isYear(text))
  return cells.length > 1 && !years && values.length >= 0.4 * (cells.length - 1)
}

/** Where the columns of a table lie. The borders between them are in the middle of the gaps. */
function columnsOf(
  lines: readonly Line[],
  rules: Rules,
  place: Area,
  zone: Span,
  letters: number,
): readonly Span[] {
  const y = middleY(place)
  const drawn = rules.down
    .filter(
      ({ at, from, to }) =>
        from <= y && to >= y && at >= zone.from - letters && at <= zone.to + letters,
    )
    .map(({ at }) => at)
    .sort((a, b) => a - b)
  // Rows with all their cells show the gaps. Headings can join columns or stand beside them.
  const values = lines.filter(hasValues)
  const used = values.length > 1 ? values : lines
  const full = Math.max(...used.map(({ cells }) => cells.length))
  const complete = (share: number) =>
    used.filter(({ cells }) => cells.length > 1 && cells.length >= share * full)
  const best = complete(0.85)
  const rows = best.length > 2 ? best : complete(0.6)
  const cover = new Uint16Array(Math.ceil(zone.to) + 2)
  for (const { cells } of rows)
    for (const { words } of cells) {
      let x = Math.max(0, Math.floor(words[0]?.x ?? 0))
      for (const [i, word] of words.entries()) {
        // A long name can nearly touch the number behind it. Such a gap counts when other rows have it.
        const next = words[i + 1]
        const right = rightOf(word)
        const isGap = next && next.x - right >= 0.4 * word.height && isValue(next.text)
        const end = Math.min(cover.length, next && !isGap ? next.x : right)
        for (; x < end; x++) cover[x] = (cover[x] ?? 0) + 1
        if (next) x = Math.max(x, Math.floor(next.x))
      }
    }
  // Names of several rows can have a line of their own, left of the first values.
  const start = Math.min(
    ...rows.map(({ cells }) => cells.find(({ value }, i) => value && i > 0)?.x ?? Infinity),
  )
  const few = Math.floor(0.1 * rows.length)
  // Text above and below the table says nothing about its columns.
  const from = lines.findIndex(hasValues)
  if (values.length > 1)
    for (const { cells } of lines.slice(from, lines.findLastIndex(hasValues) + 1))
      for (const cell of cells)
        if (
          !rows.some((row) => row.cells === cells) &&
          rightOf(cell) < start &&
          cell.words.length < 7
        )
          for (let x = Math.max(0, Math.floor(cell.x)); x < rightOf(cell); x++) cover[x] = few + 1
  // A vertical line always is a border. Between two of them there can be several columns.
  const edges = drawn.length > 2 ? [zone.from, ...drawn, zone.to] : [zone.from, zone.to]
  return edges.flatMap((start, i) => {
    const end = edges[i + 1] ?? start
    if (end - start < 0.4 * letters) return []
    const spans: { from: number; to: number }[] = []
    for (let x = Math.max(0, Math.floor(start)); x < Math.min(cover.length, end); x++) {
      if ((cover[x] ?? 0) <= few) continue
      const last = spans.at(-1)
      if (last && x - last.to < 2) last.to = x + 1
      else spans.push({ from: x, to: x + 1 })
    }
    if (!spans.length) {
      const inside = lines.some(({ cells }) =>
        cells.some((cell) => middleX(cell) > start && middleX(cell) < end),
      )
      return inside ? [{ from: start, to: end }] : []
    }
    return spans.map(({ from, to }, i) => {
      const before = spans[i - 1]
      const after = spans[i + 1]
      return {
        from: before ? (before.to + from) / 2 : Math.min(from, start),
        to: after ? (to + after.from) / 2 : Math.max(to, end),
      }
    })
  })
}

/**
 * Part numbers from the notes right behind them. In three rows or more the numbers end below each
 * other and the notes start below each other, as in a sheet with a column of numbers and one of words.
 */
function withoutNotes(lines: readonly Line[]): readonly Line[] {
  const noteAt = ({ words }: Cell) =>
    isValue(words[0]?.text ?? '') && /^\p{L}{4,}/u.test(words[1]?.text ?? '') ? words[1] : undefined
  const notes = lines.flatMap(({ cells }) => cells.flatMap((cell) => noteAt(cell) ?? []))
  const isColumn = (x: number) => {
    const below = notes.filter((note) => Math.abs(note.x - x) < 1.5)
    return below.length > 2 && new Set(below.map(({ text }) => text)).size > 1
  }
  return lines.map((line) => ({
    ...line,
    cells: line.cells.flatMap((cell) => {
      const note = noteAt(cell)
      if (!note || !isColumn(note.x)) return [cell]
      return [cellOf(cell.words.slice(0, 1)), cellOf(cell.words.slice(1))]
    }),
  }))
}

/** Cells of a row that touch, such as a note right behind a number, part at the borders of the columns. */
function parted({ y, height, cells }: Line, columns: readonly Span[]): Line {
  const own = cells.flatMap((cell) => {
    const groups = new Map<number, Cell['words'][number][]>()
    for (const word of cell.words) {
      const column = columns.findIndex((span) => holdsX(span, middleX(word)))
      const group = groups.get(column)
      if (group) group.push(word)
      else groups.set(column, [word])
    }
    // A long name can reach into the next column, which has its own cell.
    const taken = [...groups.keys()].some((column) => {
      const span = columns[column]
      return !span || cells.some((other) => other !== cell && holdsX(span, middleX(other)))
    })
    return groups.size > 1 && !taken ? [...groups.values()].map(cellOf) : [cell]
  })
  return { y, height, cells: own }
}

type Kind = 'body' | 'heading' | 'other'

export class Table {
  readonly look: Look
  readonly zone: Span
  /** Lines of the table only, with the cells of its rows. */
  lines: readonly Line[]
  readonly at: number
  readonly columns: readonly Span[]
  /** Columns that hold values. */
  readonly numeric: ReadonlySet<number>
  /** Where the cells of rows lie in each column, without the gaps between them. */
  readonly held: readonly Span[]
  /** The edge at which the numbers of the columns stand below each other. */
  readonly align: 'left' | 'right' | 'center'
  readonly #styles = new Map<Line, ReturnType<typeof styleOf>>()

  constructor(look: Look, zone: Span, all: readonly Line[], at: number, place: Area) {
    const lines = withoutNotes(all)
    this.look = look
    this.zone = zone
    this.columns = columnsOf(lines, look.rules, place, zone, look.letters)
    const own = lines[at]
    this.lines = lines.map((line) =>
      line === own || (hasValues(line) && !isOfNames(line)) ? parted(line, this.columns) : line,
    )
    this.at = at
    this.numeric = this.#numeric(place)
    const rows = this.rows(0)
    this.held = this.columns.map((column, i) => {
      const cells = (rows.length ? rows : this.lines).flatMap((line) => this.cellIn(line, i) ?? [])
      if (!cells.length) return column
      return { from: Math.min(...cells.map(({ x }) => x)), to: Math.max(...cells.map(rightOf)) }
    })
    this.align = this.#align(rows)
    const { held } = this
    const body = new Set(rows)
    this.lines = this.lines.map((line, i, all) => {
      if (body.has(line)) return line
      const below = all.slice(i + 1, i + 4).filter((other) => !body.has(other))
      const cells = line.cells.flatMap((cell) =>
        split(cell, below, { held, letters: look.letters, space: look.space }),
      )
      return { ...line, cells }
    })
  }

  #align(rows: readonly Line[]) {
    let [left, right] = [0, 0]
    for (const column of this.numeric) {
      const cells = rows.flatMap((line) => this.cellIn(line, column) ?? [])
      const lefts = cells.map(({ x }) => x)
      const rights = cells.map(rightOf)
      const [a, b] = [
        Math.max(...lefts) - Math.min(...lefts),
        Math.max(...rights) - Math.min(...rights),
      ]
      if (a + 3 < b) left++
      else if (b + 3 < a) right++
    }
    if (left > 2 * right) return 'left'
    return right > 2 * left ? 'right' : 'center'
  }

  #numeric(place: Area): ReadonlySet<number> {
    const row = this.lines[this.at]
    const own = this.columnAt(middleX(place))
    // Headings can have more lines than the table has rows.
    const rows = this.lines.slice(this.lines.findIndex((line) => this.cellIn(line, own)?.value))
    const numeric = new Set(
      [...this.columns.keys()].filter((column) => {
        if (column === own && row && this.cellIn(row, column)?.value) return true
        const isFull = (lines: readonly Line[], least: number, share: number) => {
          const cells = lines.flatMap((line) => this.cellIn(line, column) ?? [])
          const values = cells.filter(({ value }) => value).length
          return cells.length >= least && values >= share * cells.length
        }
        return isFull(this.lines, 2, 0.5) || isFull(rows, 3, 0.8)
      }),
    )
    // Numbers on the left can be the names of the rows.
    const first = this.columns.findIndex((_, column) =>
      this.lines.some((line) => this.cellIn(line, column)),
    )
    if (numeric.size > 1 && own !== first) numeric.delete(first)
    // Words next to check marks are as likely in a row as in a heading.
    const digits = [...numeric].some((column) =>
      this.lines.some((line) => /\d/u.test(this.cellIn(line, column)?.text ?? '')),
    )
    return digits ? numeric : new Set()
  }

  columnAt(x: number) {
    return this.columns.findIndex((span) => holdsX(span, x))
  }

  /** The cell of a line whose middle lies in a column. */
  cellIn({ cells }: Line, column: number) {
    const span = this.columns[column]
    return span && cells.find((cell) => holdsX(span, middleX(cell)))
  }

  /** The rows below a line: those with values, or those with several cells in a table of words. */
  rows(from: number): readonly Line[] {
    return this.lines.filter(
      (line, i) =>
        i >= from && (this.numeric.size ? this.kind(line) === 'body' : line.cells.length > 1),
    )
  }

  /** A line of text above the headings, such as the units of the table. It has no gaps for columns. */
  runsAcross({ cells }: Line) {
    const words = cells.flatMap((cell) => cell.words)
    if (words.length < 10) return false
    if (words.filter(({ text }) => /\p{L}{2,}/u.test(text)).length < 0.5 * words.length)
      return false
    const wide = cells.some((cell, i) => {
      const before = cells[i - 1]
      return before && cell.x - rightOf(before) > 1.6 * this.look.letters
    })
    if (wide) return false
    const long = cells.filter(
      (cell) =>
        this.held.filter((span) => shared(span, spanOf(cell)) > 0.5 * this.look.letters).length > 1,
    )
    return long.flatMap((cell) => cell.words).length > 0.5 * words.length
  }

  style(line: Line) {
    const known = this.#styles.get(line)
    if (known) return known
    const words = line.cells.flatMap(({ words }) => words)
    const made = styleOf(this.look.plane, words)
    this.#styles.set(line, made)
    return made
  }

  /** Numbers in the columns of numbers make a row. Words there make a heading. */
  kind(line: Line): Kind {
    if (line.cells.some(({ led }) => led)) return 'body'
    const [only, ...others] = line.cells
    if (only && !others.length && !only.value && !this.#fitsOne(only)) return 'other'
    let values = 0
    let texts = 0
    let years = 0
    for (const column of this.numeric) {
      const cell = this.cellIn(line, column)
      if (!cell) continue
      if (cell.value) values++
      else texts++
      if (isYear(cell.text)) years++
    }
    if (values && years === values && this.#fewYears()) return 'heading'
    if (values && values >= texts) return 'body'
    return texts ? 'heading' : 'other'
  }

  /** A cell that stays within one column of numbers. Others are names of groups of rows. */
  #fitsOne(cell: Cell) {
    const column = this.columnAt(middleX(cell))
    const span = this.columns[column]
    const slack = this.look.letters
    return (
      !!span &&
      this.numeric.has(column) &&
      cell.x > span.from - slack &&
      rightOf(cell) < span.to + slack
    )
  }

  /** Years are headings unless a column consists of them. */
  #fewYears() {
    for (const column of this.numeric) {
      const cells = this.lines.flatMap((line) => this.cellIn(line, column) ?? [])
      if (cells.length > 1 && cells.filter(({ text }) => isYear(text)).length > 0.5 * cells.length)
        return false
    }
    return this.lines.length > 1
  }

  /** Whether a full line lies between two lines of the table. */
  ruleBelow(index: number) {
    const [a, b] = [this.lines[index], this.lines[index + 1]]
    if (!a || !b) return false
    const cells = this.lines.flatMap((line) => line.cells)
    const from = Math.min(...cells.map(({ x }) => x))
    const to = Math.max(...cells.map(rightOf))
    let length = 0
    for (const rule of this.look.rules.across)
      if (rule.at >= middleY(a) && rule.at <= middleY(b))
        length = Math.max(length, shared(rule, { from, to }))
    return length > 0.6 * (to - from)
  }

  /** Bold or larger letters, another background, or a line below that rows do not have. */
  stands(index: number): boolean {
    const line = this.lines[index]
    if (!line) return false
    const rows = this.lines.filter(
      (other, i) => i > index && i <= index + 12 && other.cells.length > 1,
    )
    if (!rows.length) return false
    const own = this.style(line)
    const others = rows.map((row) => this.style(row))
    const shaded = others.filter(({ paper }) => Math.abs(paper - own.paper) >= 8).length
    if (shaded > 0.8 * others.length) return true
    const ink = median(others.map(({ ink }) => ink)) ?? 1
    if (own.ink > 1.22 * ink) return true
    const height = median(rows.flatMap(({ cells }) => cells.map((cell) => cell.height))) ?? 1
    const tall = median(line.cells.map((cell) => cell.height)) ?? 1
    if (tall > 1.15 * height && line.cells.every(({ words }) => words.length < 4)) return true
    if (!this.ruleBelow(index)) return false
    let ruled = 0
    let count = 0
    for (let i = index + 1; i < this.lines.length - 1 && count < 8; i++, count++)
      if (this.ruleBelow(i)) ruled++
    return count > 1 && ruled <= 0.5 * count
  }
}

const key = (line: Line) => line.cells.map(({ text }) => text.toLowerCase()).join('|')

interface Heads {
  readonly lines: readonly Line[]
  readonly first: number
  /** Set when nothing marks the headings. */
  readonly guess: boolean
}

/** The lines of the headings that belong to a row: the nearest block above it. */
function headingLines(table: Table): Heads {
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
  let last = -1
  let guess = false
  if (numeric.size) {
    for (let i = at - 1; i >= 0 && last < 0; i--) {
      const line = lines[i]
      if (!line || table.runsAcross(line) || line.cells.some(({ led }) => led)) continue
      const kind = table.kind(line)
      if (kind === 'heading') {
        // Words in a column of numbers can be a remark in a row. A second heading looks like one.
        const words = line.cells.filter(({ value }) => !value).length
        const second =
          !later(i) ||
          (table.stands(i) && line.cells.length > 1) ||
          (!plain && (again(line) || (words > 2 && words === line.cells.length)))
        if (second) last = i
      } else if (kind === 'body' && i === top && values(line) > 1 && table.stands(i)) last = i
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
  if (last < 0) return none
  let first = last
  while (first > 0) {
    const line = lines[first - 1]
    if (!line || table.runsAcross(line)) break
    const above = lines.slice(Math.max(0, first - 4), first - 1)
    if (
      table.kind(line) === 'body' &&
      !endsHeading(line, above.at(-1), table) &&
      !marksHeading(line, above, table)
    )
      break
    if (!numeric.size && (guess || !table.stands(first - 1))) break
    // The end of a text or a caption stands alone, and farther away than the lines of the headings.
    const gap = (lines[first]?.y ?? 0) - bottomOf(line)
    if (line.cells.length === 1 && table.kind(line) === 'other' && gap > 0.9 * table.look.letters)
      break
    first--
  }
  return { lines: lines.slice(first, last + 1), first, guess }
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
const mostName = 20

/**
 * Whether something ties the headings to the column of a place. Notes on a drawing or in a form can
 * stand above a number by chance. Then no heading is better than a wrong one.
 */
function areTied(
  table: Table,
  { lines: heads, first }: Heads,
  headings: readonly Cell[],
  x: number,
) {
  const { columns, look } = table
  if (headings.some(({ words }) => words.length > mostHeading)) return false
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
  // Values below each other start, end or have their middle at one place.
  const spread = (values: readonly number[]) => Math.max(...values) - Math.min(...values)
  const off = Math.min(
    spread(cells.map(({ x }) => x)),
    spread(cells.map(rightOf)),
    spread(cells.map(middleX)),
  )
  return off < 0.8 * look.letters
}

/** The cells of the row, with the further lines of a cell that runs over several lines. */
function rowOf(table: Table, place: Area, body: number): readonly Cell[] {
  const { lines, at, look, columns, numeric } = table
  const own = lines[at]
  if (!own) return []
  const { top, bottom } = boxOf(look.rules, place)
  const inBand = (line: Line | undefined) =>
    !!line && !!top && !!bottom && middleY(line) > top.at && middleY(line) < bottom.at
  let [first, last] = [at, at]
  if (top && bottom) {
    while (first > body && inBand(lines[first - 1])) first--
    while (last < lines.length - 1 && inBand(lines[last + 1])) last++
    // Several values below each other are several rows between two lines of the drawing.
    const band = lines.slice(first, last + 1)
    const several = [...columns.keys()].some(
      (column) =>
        band.flatMap((line) => table.cellIn(line, column) ?? []).filter(({ value }) => value)
          .length > 1,
    )
    if (several) [first, last] = [at, at]
  }
  const parts: Cell[] = []
  for (const column of columns.keys()) {
    const cells = lines
      .slice(first, last + 1)
      .flatMap(({ cells }) => cells.filter((cell) => table.columnAt(middleX(cell)) === column))
    if (numeric.size && !numeric.has(column) && first === last) continue
    if (cells.length) parts.push(cellOf(cells.flatMap(({ words }) => words)))
  }
  return parts
}

/** The cells on the left that name a row. */
function labelOf(
  table: Table,
  row: readonly Cell[],
  place: Area,
  body: number,
): { cells: readonly Cell[]; missing: boolean; unsure: boolean } {
  const none = { cells: [], missing: false, unsure: false }
  const { lines, at, numeric, columns } = table
  const own = table.columnAt(middleX(place))
  const line = lines[at]
  if (!line || own <= 0) return none
  const before = line.cells.filter((cell) => table.columnAt(middleX(cell)) < own)
  const near = before.at(-1)
  const led = line.cells.findIndex((cell) => cell.led && holds(cell, place))
  if (led > 0) return { ...none, cells: ledFrom(table.look, line.cells, led) }
  // In a form, the name of a value ends with a colon, which can stand alone.
  if (near && /[:=]$/u.test(near.text)) {
    const name = near.words.length === 1 && near.text.length === 1 ? before.at(-2) : undefined
    return { ...none, cells: [name ? cellOf([...name.words, ...near.words]) : near] }
  }
  const used = columns.findIndex((_, column) =>
    lines.slice(body).some((one) => table.cellIn(one, column)),
  )
  if (used === own) return none
  if (!numeric.size) {
    const cells = row.filter((cell) => table.columnAt(middleX(cell)) < own).slice(0, 2)
    return { ...none, cells, missing: !cells.length }
  }
  const index = table.rows(body).indexOf(line)
  const cells: Cell[] = []
  let unsure = false
  let several = false
  for (let column = used; column < own && cells.length < 3; column++) {
    if (column > used && numeric.has(column)) {
      // A name of several rows leaves open which one is meant. A column of "Yes" and "No" tells it.
      const own = several ? table.cellIn(line, column) : undefined
      const names = lines.slice(body).flatMap((one) => table.cellIn(one, column) ?? [])
      if (own && names.some(({ text }) => /\p{L}{2}|^[<>≤≥]/u.test(text))) {
        cells.push(own)
        several = false
      }
      break
    }
    const name = namesIn(table, column, body).find(({ rows }) => rows.includes(index))
    if (!name) continue
    cells.push(name.cell)
    several = name.rows.length > 1
    if (!name.sure) unsure = true
  }
  return { cells, missing: !cells.length, unsure: unsure || several }
}

/** The name before the dots that lead to a value, with its number and the lines above that it began in. */
function ledFrom(look: Look, cells: readonly Cell[], led: number): readonly Cell[] {
  const { letters } = look
  const last = cells[led - 1]
  if (!last) return []
  const words = [...last.words]
  let first = last
  const own = look.lines.findIndex((line) => line.cells.some((cell) => sameLine(cell, last)))
  for (let i = own - 1; i >= Math.max(0, own - 3); i--) {
    const line = look.lines[i]?.cells ?? []
    const index = line.findIndex((cell) => Math.abs(cell.x - first.x) < letters)
    const above = line[index]
    if (
      !above ||
      above.value ||
      /[.…·]{3}/u.test(above.text) ||
      first.y - bottomOf(above) > 0.6 * letters
    )
      break
    if (Math.abs(above.height - last.height) > 0.15 * last.height || line[index + 1]?.led) break
    if (line.slice(index + 1).some((cell) => cell.value && cell.x < rightOf(cells[led] ?? last)))
      break
    words.unshift(...above.words)
    first = above
  }
  const number = cells[led - 2]
  const isNumber = number && !number.led && /^\d+(?:\.\d+)*\.?$/u.test(number.text)
  return isNumber && last.x - rightOf(number) < 5 * letters
    ? [number, cellOf(words)]
    : [cellOf(words)]
}

/** Marks and long texts beside a value are no name of its row. */
function named(label: ReturnType<typeof labelOf>): ReturnType<typeof labelOf> {
  const cells = label.cells.filter(
    ({ text, words }) => /[\p{L}\d]/u.test(text) && words.length <= mostName,
  )
  return cells.length === label.cells.length ? label : { ...label, cells, missing: !cells.length }
}

/** Parts of the table around a place, or nothing when the place is in running text. */
export function tableAt(look: Look, place: Area): TableParts | undefined {
  return gridAt(look, place) ?? columnsAt(look, place) ?? entryAt(look, place)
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
  const zone = zoneOf(look, line, place)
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

interface Parts extends TableParts {
  /** Set when nothing marks the headings. */
  readonly guess: boolean
}

const holds = (cell: Cell, place: Area) =>
  middleX(place) >= cell.x - 1 && middleX(place) <= rightOf(cell) + 1 && sameLine(cell, place)

/**
 * The part of the page that holds the table of a place when several tables stand beside each other.
 * Each of them has names of rows on its left and values behind them.
 */
function sides(block: readonly Line[], look: Look, zone: Span, place: Area): Span {
  const { rules, letters } = look
  // Text above and below runs over all of the tables.
  const top = block.findIndex(hasValues)
  const lines = block.slice(top, block.findLastIndex(hasValues) + 1)
  const columns = columnsOf(lines, rules, place, zone, letters)
  if (columns.length < 4) return zone
  const all = columns.map((span) =>
    lines.flatMap(({ cells }) =>
      cells.filter((cell) => holdsX(span, middleX(cell)) && !isCaption(cell.text)),
    ),
  )
  const gaps = columns.map((_, i) => {
    if (!i) return 0
    const left = Math.max(...(all[i - 1] ?? []).map(rightOf))
    return Math.min(...(all[i] ?? []).map(({ x }) => x)) - left
  })
  const named = (cells: readonly Cell[]) =>
    cells.length > 0 && cells.filter(({ value }) => !value).length > 0.5 * cells.length
  const numbers = (from: number, to: number) =>
    all.slice(from, to).some((cells) => cells.length && !named(cells))
  const usual = median(gaps.slice(1)) ?? 0
  const heads = all.map((cells) => cells[0]?.text.toLowerCase() ?? '')
  const head = heads.find((text) => text)
  // "Year | Rain | Year | Rain": the first heading comes again where the names start again.
  const above = columns.map(
    (span) =>
      block[top - 1]?.cells.find((cell) => holdsX(span, middleX(cell)))?.text.toLowerCase() ?? '',
  )
  for (let i = 2; i < columns.length - 1; i++) {
    const start = columns[i]
    const first = /\p{L}/u.test(above[0] ?? '') && above[i] === above[0]
    // "Ft. | in. | Ft. | in.": the names of the rows have no heading here.
    const rest = above.slice(i)
    const same = rest.some((text) => text) && rest.every((text, j) => text === above[j])
    const repeats = first || (same && named(all[i] ?? []))
    if (!start || !(repeats || named(all[i] ?? []))) continue
    if (!first && (!numbers(1, i) || !numbers(i + 1, columns.length))) continue
    const x = start.from
    const gap = gaps[i] ?? 0
    const sideOf = (cell: Cell) => (rightOf(cell) <= x ? 'left' : cell.x >= x ? 'right' : 'both')
    if (lines.some(({ cells }) => cells.some((cell) => sideOf(cell) === 'both'))) continue
    const crossed = rules.across.some(
      ({ at, from, to }) =>
        from < x - gap / 4 &&
        to > x + gap / 4 &&
        at > (lines[0]?.y ?? 0) - 2 * letters &&
        at < bottomOf(lines.at(-1) ?? { y: 0, height: 0 }) + 2 * letters,
    )
    if (crossed && !repeats) continue
    const again = repeats || (heads[i] !== '' && heads[i] === head)
    // Rows of two tables rarely stand at the same heights.
    const values = lines.map(({ cells }) => ({
      left: cells.some((cell) => cell.value && sideOf(cell) === 'left'),
      right: cells.some((cell) => cell.value && sideOf(cell) === 'right'),
    }))
    const left = values.filter((line) => line.left && !line.right).length
    const right = values.filter((line) => line.right && !line.left).length
    const both = values.filter((line) => line.left && line.right).length
    const uneven = left > 0 && right > 0 && left + right > 2 && left + right > 0.5 * both
    const captions = block
      .flatMap(({ cells }) => cells)
      .filter(({ text }) => isCaption(text))
      .map(sideOf)
    const titled = captions.includes('left') && captions.includes('right')
    if (!again && !uneven && !titled && (gap < 1.8 * usual || gap < 2 * letters)) continue
    const own = middleX(place) >= x ? { from: x, to: zone.to } : { from: zone.from, to: x }
    const kept = within(block, own)
    if (kept.some(({ cells }) => cells.some((cell) => holds(cell, place))))
      return sides(kept, look, own, place)
  }
  return zone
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
    cells: label,
    missing,
    unsure,
  } = only && own?.cells.every(({ value }) => value)
    ? { cells: [], missing: false, unsure: false }
    : named(labelOf(table, row, place, body))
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
    label,
    headings,
    title: title ?? names,
    context,
    corner,
    others: [...columns, ...rows],
    notes,
    guess: heads.guess,
  }
}

/** Not the end of a sentence. */
const isShort = ({ text, words }: Cell) => words.length < 7 && !/^\p{Ll}|[.,;:]$/u.test(text)

const isWrapped = ({ words }: Cell) =>
  words.some((word) => middleY(word) > bottomOf(words[0] ?? word))

/** The name of a group of rows that has a line of its own. */
function sectionOf(table: Table, label: readonly Cell[], body: number): Cell | undefined {
  const { lines, at, numeric } = table
  const words = new Set(label.flatMap((cell) => cell.words))
  // A line of a name with several lines stands alone too.
  const wrapped = new Set(
    namesIn(table, 0, body).flatMap(({ cell }) => (isWrapped(cell) ? cell.words : [])),
  )
  for (let i = at - 1; i >= body; i--) {
    const [only, ...others] = lines[i]?.cells ?? []
    if (!only || others.length || only.value) continue
    if (only.words.some((word) => wrapped.has(word))) continue
    if (
      numeric.has(table.columnAt(middleX(only))) &&
      table.kind(lines[i] ?? { y: 0, height: 0, cells: [] }) !== 'other'
    )
      continue
    if (!only.words.some((word) => words.has(word))) return only
  }
  return
}

/** Whether a heading is only a unit, or starts with a small letter and the ones beside it do not. */
function isRest({ text }: Cell, lines: readonly Line[]) {
  const others = lines
    .flatMap(({ cells }) => cells)
    .filter((cell) => /^\p{Lu}\p{Ll}/u.test(cell.text))
  return /^\(/u.test(text) || (/^\p{Ll}{3}/u.test(text) && others.length > 2)
}

/**
 * A name between the name of the row and the value, with numbers on both of its sides. This can be a
 * second table beside the first one.
 */
function namesBeside(table: Table, label: readonly Cell[], body: number, own: number) {
  const { lines, at, numeric } = table
  const [name] = label
  if (!name || !numeric.size) return
  for (let column = own - 1; column > table.columnAt(middleX(name)) + 1; column--) {
    if (numeric.has(column)) continue
    const before = [...numeric].some((one) => one < column)
    const names = lines
      .slice(body)
      .flatMap((line) => table.cellIn(line, column) ?? [])
      .filter(({ text }) => /\p{L}{3}/u.test(text))
    // Units and answers such as "Pass" come again and again.
    const different = new Set(names.map(({ text }) => text)).size
    if (!before || names.length < 3 || different < 0.7 * names.length) continue
    const near = lines[at] && table.cellIn(lines[at], column)
    return near ?? names.findLast((cell) => cell.y <= (lines[at]?.y ?? 0)) ?? names[0]
  }
  return
}

/** Whether a line right above or below a name seems to belong to it. */
function hasMore(name: Cell, known: readonly Cell[], { lines, letters }: Look) {
  const words = new Set(known.flatMap((cell) => cell.words))
  // Such as "Type B with" at the end of a page.
  if (/\p{L} (?:of|and|the|for|to|with|per|or|by)$/u.test(name.text)) return true
  const last = name.words.at(-1)
  const near = 0.4 * Math.max(letters, last?.height ?? 0)
  return lines.some(({ cells }) =>
    cells.some((cell) => {
      const [first] = cell.words
      // The last word of a long name can stand so near to a number that it was taken for its column.
      const next = last && cell.words[cell.words.indexOf(last) + 1]
      if (last && cell.words.includes(last) && next && !words.has(next) && goesOn('', next.text))
        return true
      if (!first || words.has(first) || cell.value || cell.words.length > mostName) return false
      const off = [cell.x - name.x, rightOf(cell) - rightOf(name), middleX(cell) - middleX(name)]
      if (Math.min(...off.map(Math.abs)) > near) return false
      return (
        (Math.abs(cell.y - bottomOf(name)) < near && goesOn(name.text, cell.text)) ||
        (Math.abs(name.y - bottomOf(cell)) < near && goesOn(cell.text, name.text))
      )
    }),
  )
}

/**
 * Whether a cell that stands alone above the headings names the whole table. It is a heading of some
 * columns when a line under it says so, or when it is centered over the columns with values.
 */
function namesTable(cell: Cell, { lines, columns, numeric, look: { rules, letters } }: Table) {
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
