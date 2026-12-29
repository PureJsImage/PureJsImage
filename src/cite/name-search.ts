import { throwIfAborted } from '../abort.ts'
import { bottomOf, middleX, middleY, rightOf, shared, spanOf } from './boxes.ts'
import { type Cell, cellOf, isValue, nameIn, sameLine, withoutColon } from './cells.ts'
import { crossings } from './crossings.ts'
import { type Box, Grid } from './drawn.ts'
import { termsOf } from './find.ts'
import {
  type Asked,
  type Beside,
  closestOf,
  compared,
  fitIn,
  isFit,
  levelOf,
  type Read,
  textsOf,
} from './fits.ts'
import { highCell } from './high-cells.ts'
import { isBesideHeading, joined, keyOf, namesOf, nearest } from './name-ties.ts'
import { fitOf, mayName } from './names.ts'
import { indexFor } from './page-search.ts'
import type { PageText, Paper } from './paper.ts'
import { isContinued } from './running.ts'
import { noOthers } from './support.ts'
import { type Look, type TableParts, tableAt } from './table.ts'
import { isCaption } from './title.ts'

/** Cells whose names are read at once. Each one costs more on a page with many cells. */
export const mostRead = (cells: number) => Math.max(60, Math.min(600, Math.round(500_000 / cells)))

/** More cells than that are too many for an answer, so nothing more is looked up about them. */
const mostWhole = 8

export interface Cells {
  /** Cells with all names that were asked for. */
  readonly both: readonly Read[]
  /** Cells that have only the name of the row, or only the heading. */
  readonly rows: readonly Read[]
  readonly headings: readonly Read[]
  /** Cells where a row and a column with the names meet, although their own names are others. */
  readonly other: readonly Read[]
  /** Cells that are the name of the row or the heading. */
  readonly names: readonly Cell[]
  /** Other cells of the page have the words too, and were not read. */
  readonly more: boolean
}

/** Cells with a word of some names. Those with the most words come first, in one group. */
function anchorsOf(cells: readonly Cell[], asked: readonly string[]): readonly (readonly Cell[])[] {
  const possible = mayName(asked)
  const groups = Map.groupBy(cells, (cell) => {
    if (possible && !possible(termsOf(cell.text), true)) return 0
    const { full, own } = fitIn(asked, cell)
    return full ? Infinity : own
  })
  return [...groups]
    .filter(([count]) => count > 0)
    .sort(([a], [b]) => b - a)
    .map(([, group]) => group)
}

export const aloneIn = ({ lines }: Look): ReadonlySet<Cell> =>
  new Set(lines.flatMap(({ cells }) => (cells.length === 1 ? cells : [])))

/** What stands beside and above a cell. `alone` has the cells with nothing beside them. */
export function besideOf(
  cells: readonly Cell[],
  alone: ReadonlySet<Cell>,
  cell: Cell,
  table: TableParts,
): Beside {
  const top = table.title ? bottomOf(table.title) : 0
  const first = Math.max(top, ...table.headings.map(bottomOf))
  return {
    // The heading of a group of rows, which the reader can miss.
    groups: textsOf(
      cells.filter(
        (one) =>
          one.y >= first &&
          bottomOf(one) <= cell.y &&
          (alone.has(one) || table.label.some((name) => shared(spanOf(one), spanOf(name)) > 0)),
      ),
    ),
    left: textsOf(cells.filter((one) => sameLine(one, cell) && rightOf(one) <= cell.x)),
    above: textsOf(
      cells.filter(
        (one) => bottomOf(one) <= cell.y && one.y >= top && shared(spanOf(one), spanOf(cell)) > 0,
      ),
    ),
  }
}

/** The tables of one upright page. Several questions about it read each cell once. */
export class Tables {
  readonly look: Look
  readonly #cells: readonly Cell[]
  readonly #grid: Grid
  readonly #known = new Map<Cell, TableParts | undefined>()
  /** Cells with nothing beside them. */
  readonly #alone: ReadonlySet<Cell>

  constructor(look: Look) {
    this.look = look
    this.#cells = look.lines.flatMap((line) => line.cells)
    this.#grid = Grid.of(look)
    this.#alone = aloneIn(look)
  }

  // Many cells have the same row label or heading. Keep the groups of matching
  // cells for this page, without its sideways headings made for just one search.
  readonly #anchors = new Map<string, ReturnType<typeof anchorsOf>>()

  #groups(names: readonly string[]) {
    const key = JSON.stringify(names)
    const known = this.#anchors.get(key)
    if (known) return known
    const groups = anchorsOf(this.#cells, names)
    if (
      this.#anchors.size < 32 &&
      key.length <= 512 &&
      groups.reduce((n, group) => n + group.length, 0) <= 64
    )
      this.#anchors.set(key, groups)
    return groups
  }

  #most() {
    return mostRead(this.#cells.length)
  }

  #read(cells: readonly Cell[], asked: Asked): readonly Read[] {
    return [...new Set(cells)].slice(0, this.#most()).flatMap((one) => {
      const table = this.#tableOf(one)
      const cell = withoutColon(one)
      if (!table || !cell) return []
      return [{ cell, table, ...compared(asked, table, this.#beside(cell, table)), empty: false }]
    })
  }

  #tableOf(cell: Cell) {
    if (!this.#known.has(cell)) this.#known.set(cell, tableAt(this.look, cell))
    return this.#known.get(cell)
  }

  readonly #near = new WeakMap<TableParts, Beside>()
  #beside(cell: Cell, table: TableParts): Beside {
    const known = this.#near.get(table)
    if (known) return known
    const near = besideOf(this.#cells, this.#alone, cell, table)
    this.#near.set(table, near)
    return near
  }

  /** Whether a cell is a part of the asked names, the name of the value beside it, or a title. */
  #isName(cell: Cell, { label }: TableParts, asked: Asked) {
    if (isCaption(cell.text)) return true
    const all = [...asked.row, ...asked.heading]
    if (!/\d/u.test(cell.text) && fitOf([cell.text], all).level > 1) return true
    if (asked.heading.length) return false
    const next = this.#cells
      .filter((one) => sameLine(one, cell) && one.x > cell.x)
      .sort((a, b) => a.x - b.x)[0]
    const names = next && this.#tableOf(next)?.label
    const isIn = (one: Cell, all: readonly Cell[]) =>
      all.some((other) => sameLine(one, other) && shared(spanOf(one), spanOf(other)) > 0)
    return !!names && isIn(cell, names) && !names.some((name) => isIn(name, label))
  }

  /** "Mexico: 800 890" and "8 = 1000" have the name and the value in one text. */
  #inText(names: readonly Cell[], asked: Asked): readonly Read[] {
    return names.flatMap(({ words }) => {
      for (let count = 1; count < words.length; count++) {
        const name = cellOf(words.slice(0, count))
        if (fitOf(asked.row, [name.text]).level < 3) continue
        const isEnd = /^[:=]$/u.test(words[count]?.text ?? '')
        const cell = cellOf(words.slice(count + Number(isEnd)))
        const isNamed = isEnd || /[:=]$/u.test(name.text)
        if (!cell.words.length || !(isNamed || isValue(cell.words[0]?.text ?? ''))) return []
        const found = tableAt(this.look, cell)
        const table: TableParts = {
          row: [name, cell],
          rest: [],
          headings: [],
          title: undefined,
          context: undefined,
          corner: [],
          others: noOthers,
          ...found,
          label: [name],
          doubts: isNamed ? [] : ['its name and its value stand in one text'],
          list: true,
        }
        return [{ cell, table, ...compared(asked, table, this.#beside(cell, table)), empty: false }]
      }
      return []
    })
  }

  /** A tab can put the colon on either side of the gap in a single field. */
  #acrossGap(names: readonly Cell[], asked: Asked) {
    const exact = new Set(names.filter((name) => fitOf(asked.row, [nameIn(name)]).level === 3))
    if (!exact.size) return []
    const fields: Cell[] = []
    for (const { cells } of this.look.lines) {
      const [name, next, last] = cells
      if (!name || !next || !exact.has(name) || cells.length > 3) continue
      if (last ? !/^:$/u.test(next.text) : !/:$/u.test(name.text) && !/^: /u.test(next.text))
        continue
      const value = last ?? next
      // A bare word across a gap can be the next label. Require a single code.
      const code = value.text.replace(/^: /u, '')
      if (!/^[\p{L}\d._/-]+$/u.test(code) || !/\d/u.test(code) || !/\p{L}/u.test(code)) continue
      if (value.x - rightOf(name) > 6 * name.height || !sameLine(name, value)) continue
      if (
        this.look.rules.down.some(
          ({ at, from, to }) =>
            at > rightOf(name) && at < value.x && from < middleY(name) && to > middleY(name),
        )
      )
        continue
      fields.push(cellOf(cells.flatMap((cell) => cell.words)))
      if (fields.length >= this.#most()) return []
    }
    return this.#inText(fields, asked).filter(({ table }) => !table.headings.length)
  }

  /** Cells in the row of a name. A drawn cell can be higher than its name. */
  #inRow = (name: Cell) => {
    const box = this.#grid.at(middleX(name), middleY(name))
    const slack = 1.6 * this.look.letters
    let [from, to] = [name.y - slack, bottomOf(name) + slack]
    if (box && box.bottom - box.top < 12 * name.height)
      [from, to] = [Math.min(box.top, from), Math.max(box.bottom, to)]
    return this.#cells.filter((cell) => cell !== name && middleY(cell) > from && middleY(cell) < to)
  }

  #inColumn = (name: Cell) =>
    this.#cells
      .filter((cell) => cell !== name && shared(spanOf(cell), spanOf(name)) > 0)
      .sort((a, b) => Math.abs(a.y - name.y) - Math.abs(b.y - name.y))

  /** The values below the headings of a cell. */
  #under({ headings }: TableParts) {
    const top = Math.max(...headings.map(bottomOf))
    return this.#cells.filter(
      (cell) => cell.y >= top && keyOf(this.#tableOf(cell)?.headings ?? []) === keyOf(headings),
    )
  }

  /** A cell with all rows that it holds for, or the value that holds for a row without one. */
  #whole = (read: Read): Read => {
    const { cell, table, empty } = read
    const high = highCell(this.look, {
      label: table.label,
      column: cell,
      cells: this.#cells,
      tableOf: (one) => this.#tableOf(one),
    })
    if (!high || (!empty && high.cell !== cell)) return read
    if (high.sure) return { ...read, cell: high.cell, empty: false, rows: high.rows }
    const own = this.#tableOf(high.cell)
    return empty && own
      ? { ...read, cell: high.cell, table: own, empty: false, shared: true }
      : read
  }

  // Checking the same cell for a different question repeats the lookup by
  // its printed names. Leave large and ambiguous searches out.
  readonly #found = new Map<string, Cells>()
  find(asked: Asked): Cells {
    const key = JSON.stringify(asked)
    const old = this.#found.get(key)
    if (old) return old
    const found = this.#find(asked)
    const { both, rows, headings, other, names } = found
    if (
      both.length === 1 &&
      this.#found.size < 32 &&
      key.length <= 512 &&
      both.length + rows.length + headings.length + other.length + names.length <= 16
    )
      this.#found.set(key, found)
    return found
  }
  #find(asked: Asked): Cells {
    const rowNames = asked.row.length ? this.#groups(asked.row) : []
    let heads = this.#cells
    let more = false
    if (!asked.row.length && asked.heading.length && this.look.sideways.length) {
      // A vertical heading belongs to the column inside its two borders.
      const boxes = new Set<Box>()
      more = this.look.sideways.length > this.#most()
      for (const word of this.look.sideways.slice(0, this.#most())) {
        const box = this.#grid.at(middleX(word), middleY(word))
        if (box) boxes.add(box)
      }
      heads = [
        ...heads,
        ...[...boxes].flatMap((box) => {
          const cell = this.#grid.cell(box)
          return cell ? [{ ...cell, x: box.left, width: box.right - box.left }] : []
        }),
      ]
    }
    const headNames = !asked.heading.length
      ? []
      : heads === this.#cells
        ? this.#groups(asked.heading)
        : anchorsOf(heads, asked.heading)
    const whole = [
      ...rowNames.flat().filter((cell) => fitIn(asked.row, cell).level > 1),
      ...headNames.flat().filter((cell) => fitIn(asked.heading, cell).level > 1),
    ]
    const isUnder = (cell: Cell) =>
      headNames.flat().some((name) => shared(spanOf(name), spanOf(cell)) > 0)
    const reads: Read[] = []
    let both: readonly Read[] = []
    // Names that fit as a whole come first. Most pages have a word such as "1" in many rows.
    for (const names of asked.row.length ? rowNames : headNames) {
      if (asked.row.length) reads.push(...this.#inText(names, asked))
      let cells = [...new Set(names.flatMap(asked.row.length ? this.#inRow : this.#inColumn))]
      if (cells.length > this.#most()) {
        // Without a heading on the page no other cell can have both names.
        more ||= headNames.length > 0 || !asked.heading.length
        const under = new Set(cells.filter(isUnder))
        cells = [...under, ...cells.filter((cell) => !under.has(cell))]
      }
      const candidates = this.#read(cells, asked)
      reads.push(...candidates)
      if (!asked.row.length) {
        // A replacement can stand beside the old number inside the same drawn cell.
        const extra = new Set<Cell>()
        for (const { cell, heading } of candidates) {
          if (!cell.value || !isFit(heading)) continue
          const box = this.#grid.at(middleX(cell), middleY(cell))
          if (!box || (this.#grid.cell(box)?.words.length ?? 0) <= cell.words.length) continue
          for (const line of this.#grid.lines(box))
            for (const other of line.cells)
              if (other.value && other.x !== cell.x && sameLine(cell, other)) extra.add(other)
        }
        if (extra.size) reads.push(...this.#read([...extra], asked))
      }
      if (asked.row.length && !asked.heading.length) {
        const fields = this.#acrossGap(names, asked)
        if (fields.length) {
          reads.push(...fields)
          // The same label can also stand in one piece with its value.
          for (const group of rowNames) {
            if (group !== names) reads.push(...this.#inText(group, asked))
          }
        }
      }
      const fits = reads.filter(
        (read) =>
          isFit(read.row) &&
          isFit(read.heading) &&
          !this.#isName(read.cell, read.table, asked) &&
          !(
            read.heading?.level === 2 &&
            isBesideHeading(read, asked.heading, this.#under(read.table))
          ),
      )
      both = [...new Map(fits.map((one) => [`${one.cell.x} ${one.cell.y}`, one])).values()]
      if (both.length) break
    }
    const isFull = both.some((one) => levelOf(one) === 6)
    if (asked.row.length && asked.heading.length && !(isFull && both.length > mostWhole)) {
      const rows = reads.filter(({ row }) => isFit(row))
      // With the full names, only other rows and columns with the same names can have an empty cell.
      const headings = isFull
        ? both
        : this.#read(
            headNames.flat().flatMap((name) => this.#inColumn(name).slice(0, 12)),
            asked,
          ).filter(({ heading }) => isFit(heading))
      const names = { rowNames: rowNames.flat(), headNames: headNames.flat() }
      const crossed = crossings(
        this.look,
        { rows, headings, ...names, both: isFull ? both : [] },
        asked,
      )
      if (!both.length && !crossed.both.length)
        return { both, rows, headings, other: crossed.other, names: whole, more }
      // A wide heading can have an open place beside the value.
      const named = new Set(both.map(({ table }) => namesOf(table)))
      for (const one of crossed.both) {
        if (named.has(namesOf(one.table))) continue
        named.add(namesOf(one.table))
        both = [...both, one]
      }
    }
    const cells = joined(closestOf(both), this.#grid)
    const near = nearest(cells, asked, this.look.letters)
    return {
      both: near.length > mostWhole ? near : near.map(this.#whole),
      rows: [],
      headings: [],
      other: [],
      names: whole,
      more,
    }
  }
}

/** What the first pass over the words tells us about a possible page break. */
export class PageNames {
  readonly #asked: Asked
  readonly #fits = new Map<number, { row: number; heading: number; inner: number; outer: number }>()
  readonly #continued = new Set<number>()

  constructor(asked: Asked) {
    this.#asked = asked
  }

  add(number: number, text: PageText) {
    const { fit: has } = indexFor(text)
    const { row, heading } = this.#asked
    const name = has(row)
    const fit = {
      row: name,
      heading: has(heading),
      inner: row.length > 1 ? has(row.slice(-1)) : name,
      outer: row.length > 1 ? has(row.slice(0, -1)) : name,
    }
    if (text.words.length) {
      this.#fits.set(number, fit)
      if (text.words.slice(0, 12).some((word) => isContinued(word.text)))
        this.#continued.add(number)
    }
    return fit
  }

  /** Where to start reading and which pages can have an answer under those headings. */
  async split(
    paper: Paper,
    page: number | undefined,
    full: ReadonlySet<number>,
    empty: readonly number[],
    signal: AbortSignal | undefined,
  ) {
    const asked = this.#asked
    const targets = new Set<number>()
    const starts = new Set<number>()
    const least = full.size ? 2 : 1
    for (const [number, { row, heading, inner, outer }] of this.#fits) {
      // A page with only a short form cannot tie an exact match.
      if (asked.heading.length ? heading >= least : outer >= least) starts.add(number)
      if (
        !asked.row.length ||
        (inner >= least && (!full.has(number) || this.#continued.has(number)))
      )
        targets.add(number)
      // A row can go over the break, with the remaining values below it.
      if (
        page === undefined &&
        row >= least &&
        asked.row.length &&
        number < paper.count &&
        (!full.has(number) || this.#continued.has(number + 1) || empty.includes(number))
      )
        targets.add(number + 1)
    }
    if (page !== undefined && page > 1 && (!full.size || targets.has(page))) {
      targets.add(page)
      starts.clear()
      const from = await earlierStart(paper, page, asked, signal)
      if (from !== undefined) starts.add(from)
    }
    let first = Infinity
    let last = 0
    for (const start of starts) first = Math.min(first, start)
    for (const target of targets) last = Math.max(last, target)
    return { starts, targets, first, last }
  }
}

/** A question about one page can need the headings or the group of a page before it. */
export async function earlierStart(
  paper: Paper,
  page: number,
  { row, heading }: Asked,
  signal: AbortSignal | undefined,
) {
  let start: number | undefined
  for (let previous = page - 1; previous > 0; previous--) {
    throwIfAborted(signal)
    const text = await paper.text(previous)
    paper.forget(previous)
    // readPage needs at least three words in one direction to pass a table on.
    if (text.words.length < 3) break
    const { fit: has } = indexFor(text)
    if (!heading.length || has(heading)) {
      start = previous
      if (row.length <= 1 || has(row.slice(0, -1))) break
    }
  }
  return start
}
