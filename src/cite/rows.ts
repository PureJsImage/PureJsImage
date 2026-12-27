import type { Area } from '../engine/types.ts'
import { holdsX, median, middleX, middleY, rightOf, type Span, shared, spanOf } from './boxes.ts'
import { type Cell, isYear, type Line } from './cells.ts'
import { columnsOf, hasValues, isOfNames, parted } from './columns.ts'
import { split } from './headings.ts'
import { styleOf } from './rules.ts'
import type { Look } from './table.ts'

/** A number with a remark behind it, such as "225 (near road)". */
const isRemarked = (text: string) =>
  /^[<>≤≥~±+-]?\s?\d[\d.,]*\s*\([^()]*\)$/u.test(text) && !isYear(text.split(' ')[0] ?? '')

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

  constructor(look: Look, zone: Span, lines: readonly Line[], at: number, place: Area) {
    this.look = look
    this.zone = zone
    this.columns = columnsOf(lines, look.rules, place, zone, look)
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
    /** "Reserve sites" in a line of its own names a group, also when it ends over the next column. */
    const isGroup = ({ cells: [only, ...others] }: Line, above: readonly Line[]) =>
      !!only &&
      !others.length &&
      held.length > 2 &&
      Math.abs(only.x - (held[0]?.from ?? 0)) < 0.6 * look.letters &&
      above.some(({ cells }) => cells.length > 2)
    this.lines = this.lines.map((line, i, all) => {
      if (body.has(line) || isGroup(line, all.slice(0, i))) return line
      const below = all.slice(i + 1, i + 4).filter((other) => !body.has(other))
      const cells = line.cells.flatMap((cell) =>
        split(cell, below, { held, letters: look.letters, space: look.space, rules: look.rules }),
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
    const last = this.lines.findLastIndex(hasValues)
    const first = this.columns.findIndex((_, column) =>
      this.lines.slice(0, last + 1).some((line) => this.cellIn(line, column)),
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
      if (cell.value || isRemarked(cell.text)) values++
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
