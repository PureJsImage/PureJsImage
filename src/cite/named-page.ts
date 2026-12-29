import type { Area } from '../engine/types.ts'
import { bottomOf, middleX, middleY, rightOf } from './boxes.ts'
import { type Carried, isForeign } from './carried.ts'
import { type Cell, cellOf, linesOf } from './cells.ts'
import { type Context, Surroundings } from './context.ts'
import { rowsBeside } from './crossings.ts'
import { type Placed, placed } from './direction.ts'
import { fieldNote } from './field.ts'
import { type Asked, closestOf, compared, isFit, type Read } from './fits.ts'
import { isDrawn } from './ink.ts'
import { type Match, Search, signApart } from './match.ts'
import { aloneIn, besideOf, Tables } from './name-search.ts'
import { notesOfNames } from './names-notes.ts'
import { type NumberContext, numberContext } from './number-context.ts'
import { cellNumber } from './number-marks.ts'
import { lastPage } from './page-search.ts'
import type { Paper } from './paper.ts'
import { cellsBetween } from './places.ts'
import { isUnit } from './printed.ts'
import { RunningLines } from './running.ts'
import { besideHeading, firstRow, noOthers, noteOf, otherName, secondName } from './support.ts'
import type { More } from './table-pages.ts'
import type { Turn } from './turn.ts'

/** A cell that was found by its names, on its page. */
export interface Named extends Read {
  readonly page: number
  readonly turn: Turn
  /** Its boxes are larger than on the page by this. */
  readonly scale: number
  readonly continued?: {
    readonly earlier: ReadonlyMap<Cell, number>
    readonly notes: readonly string[]
    readonly number: NumberContext
  }
}

type Found = 'both' | 'rows' | 'headings' | 'other'
export type OnPage = Record<Found, readonly Named[]> & {
  /** Whether a cell of the page is the name of the row or the heading. */
  readonly hasName: boolean
  /** Not all cells with the words were read. */
  readonly more: boolean
}

/** A cell with everything that its citation needs. */
export interface NamedPlace {
  readonly page: number
  readonly named: Named
  readonly context: Context
  /** The words of the cell as a match, or nothing for an empty one. */
  readonly match: Match | undefined
  readonly words: readonly Placed[]
  /** The names of all rows that the cell goes over, when these are several. */
  readonly rows: readonly string[]
  /** It has no words, and something is drawn in it. */
  readonly drawn: boolean
  readonly notes: readonly string[]
}

/** The names can belong to another cell or another table, although they are the ones of the question. */
export const serious = new Set([firstRow, otherName, besideHeading, secondName])

/** A page that was looked at, for all questions about it. */
export class NamedPage {
  readonly #page: number
  readonly #around: Surroundings
  readonly #words: readonly Placed[]
  readonly #tables = new Map<Turn, { tables: Tables; scale: number }>()

  constructor(page: number, around: Surroundings, words: readonly Placed[]) {
    this.#page = page
    this.#around = around
    this.#words = words
  }

  static async open(paper: Paper, page: number) {
    const grid = await paper.grid(page)
    const text = await paper.text(page)
    const last = lastPage.get(paper)
    if (last?.text === text) return last.page
    const words = placed(text.words, grid)
    const one = new NamedPage(page, new Surroundings(paper, page, grid, words), words)
    lastPage.set(paper, { text, page: one })
    return one
  }

  async #tablesOf(turn: Turn, place: Area) {
    const known = this.#tables.get(turn)
    if (known) return known
    const { look, scale } = await this.#around.look(turn, place)
    const made = { tables: new Tables(look), scale }
    this.#tables.set(turn, made)
    return made
  }

  async find(asked: Asked): Promise<OnPage> {
    const all: Record<Found, Named[]> = { both: [], rows: [], headings: [], other: [] }
    let [hasName, more] = [false, false]
    for (const turn of new Set(this.#words.map((word) => word.turn))) {
      const first = this.#words.find((word) => word.turn === turn)
      if (!first) continue
      const { tables, scale } = await this.#tablesOf(turn, first)
      const found = tables.find(asked)
      for (const key of ['both', 'rows', 'headings', 'other'] as const)
        all[key].push(...found[key].map((one) => ({ ...one, page: this.#page, turn, scale })))
      hasName ||= found.names.length > 0
      more ||= found.more
    }
    return { ...all, both: closestOf(all.both), hasName, more }
  }

  /**
   * The parts of the page around a cell, and what a reader must know about its names. `isRow` says
   * that the row is known.
   */
  async place(named: Named, asked: Asked, isRow = named.row?.level === 3): Promise<NamedPlace> {
    const { cell, table, scale, turn, empty } = named
    const inside = (one: Area): Area => ({
      x: one.x / scale,
      y: one.y / scale,
      width: one.width / scale,
      height: one.height / scale,
    })
    const indexes = empty
      ? []
      : this.#words.flatMap((word, i) =>
          cell.words.some(
            (one) =>
              one.text === word.text &&
              one.line === word.line &&
              Math.abs(one.x - word.x * scale) < 1 &&
              Math.abs(one.y - word.y * scale) < 1,
          )
            ? [i]
            : [],
        )
    const mark: Placed = { text: '', line: -1, turn, ...inside(cell) }
    const { tables } = await this.#tablesOf(turn, mark)
    const match = cellNumber(this.#words, matchOf(this.#words, indexes), tables.look, scale, isUnit)
    const own = (match?.words ?? indexes).flatMap((i) => this.#words[i] ?? [])
    const nearby = await this.#around.of(own.length ? own : [mark], table)
    const context = named.continued ? withSources(nearby, named) : nearby
    const seen = {
      rows: empty ? [] : (named.rows ?? rowsBeside(tables.look, named)),
      drawn: empty && isDrawn(tables.look, cell),
    }
    // The question agrees with both names, so most doubts about them say nothing more.
    const isSure = isRow && named.heading?.level === 3
    const doubts = isSure ? table.doubts.filter((doubt) => serious.has(doubt)) : table.doubts
    const notes = [...notesOfNames(asked, named, seen), ...noteOf({ ...table, doubts })]
    if (cell.height > 1.5 * (cell.words[0]?.height ?? Infinity)) {
      const readings = linesOf(cell.words, []).filter(({ cells }) =>
        cells.some((one) => one.value && /\d/u.test(one.text) && !/^[([±]/u.test(one.text)),
      )
      if (readings.length > 1)
        notes.push('Numbers on separate lines can belong to different rows. Check the picture.')
    }
    if (cell.value && /^[+−-]?[\d.,]+$/u.test(cell.text)) {
      const end = bottomOf(cell)
      const unit = cellsBetween(tables.look.lines, end, end + cell.height * 0.8).find(
        (one) =>
          one.y > cell.y + cell.height * 0.8 &&
          Math.abs(one.x - cell.x) < cell.height * 0.5 &&
          isUnit(one.text),
      )
      if (unit) notes.push(`Check the unit "${unit.text}" on the line below this number.`)
    }
    if (named.continued) notes.push(...named.continued.notes)
    if (asked.row.length && !asked.heading.length && !notes.length) {
      const note = fieldNote(tables.look, named)
      if (note) notes.push(note)
    }
    return {
      page: this.#page,
      named:
        match && match.words.length > indexes.length
          ? { ...named, cell: { ...cell, text: match.text } }
          : named,
      context,
      match,
      words: this.#words,
      ...seen,
      notes,
    }
  }
}

/** The words of a cell, with the marks beside them that can change a number. */
export function matchOf(words: readonly Placed[], indexes: readonly number[]): Match | undefined {
  if (!indexes.length) return
  const text = indexes.map((i) => words[i]?.text ?? '').join(' ')
  const plain: Match = { words: indexes, text, likeness: 'same' }
  // Only a short text can be a number.
  if (indexes.length > 4) return plain
  const found = new Search(text)
    .in(words)
    .matches.find((one) => one.words.join() === indexes.join())
  if (found) return { ...found, text, likeness: 'same' }
  // Search can include a sign outside the cell. Keep its warning when taking only the cell.
  const apart =
    /^[$€£¥]?[.,]?\d/u.test(text) && signApart(words, indexes[0] ?? -1, indexes.at(-1) ?? -1)
  return apart ? { ...plain, apart } : plain
}

/** What is known about the page breaks of a file, for all questions about it. */
interface Breaks {
  readonly running: RunningLines
  /** Whether a table can go on at the top of a page. */
  readonly open: Map<number, Promise<boolean>>
  /** Pages without a table of their own that goes on. */
  readonly closed: Set<number>
}
const breaks = new WeakMap<Paper, Breaks>()

function breaksOf(paper: Paper): Breaks {
  const known = breaks.get(paper)
  if (known) return known
  const made = { running: new RunningLines(paper), open: new Map(), closed: new Set<number>() }
  breaks.set(paper, made)
  return made
}

/**
 * Walk consecutive pages in the same order as readTables. Only the last table goes forward. A search
 * over a whole file is `quick`: it does not draw pages whose lines show no table that goes on.
 */
export class Continuations {
  readonly #paper: Paper
  readonly #breaks: Breaks
  readonly #isQuick: boolean
  #last: Carried | undefined
  /** The last table began on its page. */
  #isOwn = true
  #groupPage = 0
  /** Pages that were drawn and read. */
  count = 0

  constructor(paper: Paper, isQuick = false) {
    this.#paper = paper
    this.#breaks = breaksOf(paper)
    this.#isQuick = isQuick
  }

  async #isOpen(page: number) {
    const { running, open } = this.#breaks
    if (page > this.#paper.count) return false
    if (!this.#isQuick) return true
    const known = open.get(page) ?? running.mayGoOn(page, true)
    open.set(page, known)
    return known
  }

  async read(page: number) {
    const { running, closed } = this.#breaks
    const last = this.#last?.page === page - 1 ? this.#last : undefined
    const before = last && (await this.#isOpen(page)) ? last : undefined
    this.#last = undefined
    if (!before && (closed.has(page) || !(await this.#isOpen(page + 1)))) return
    this.count++
    const { readPage } = await import('./tables.ts')
    const lines = await running.on(page)
    const { carried, continuation } = await readPage(this.#paper, page, lines, before)
    if (before && !continuation && this.#isOwn) closed.add(page - 1)
    if (!before && !carried) closed.add(page)
    const groupPage = this.#groupPage
    if (!before || carried?.group !== before.group) this.#groupPage = page
    this.#last = carried
    this.#isOwn = !continuation
    if (before && continuation) return { page, before, groupPage, ...continuation }
  }

  /** Follow the table from the first cited name to the page with the value. */
  async through(from: number, page: number) {
    for (let number = from; number < page; number++) {
      const more = await this.read(number)
      this.#paper.forget(number)
      if (!this.#last || (number > from && !more)) return
    }
    return this.read(page)
  }

  get carried() {
    return this.#last
  }
}

/** The first table with the names that go on from an earlier page. */
export interface Continued {
  readonly page: number
  readonly scale: number
  readonly before: Carried
  readonly more: More
  readonly groupPage: number
}

export function inContinuation({ before, more }: Continued, { cell, turn }: Named) {
  const { area } = more.model
  const y = middleY(cell) + more.joined.shift
  return (
    turn === before.turn &&
    y >= area.y &&
    y <= bottomOf(area) &&
    middleX(cell) >= area.x &&
    middleX(cell) <= rightOf(area)
  )
}

/** Compare the names on the joined page. Keep only the cells on the original pages. */
export function continuedCells({ page, scale, before, more, groupPage }: Continued, asked: Asked) {
  const { shift, origins } = more.joined
  const here = (cell: Cell): Cell =>
    shift
      ? { ...cell, y: cell.y - shift, words: cell.words.map((word) => origins.get(word) ?? word) }
      : cell
  const { look, joined, goesOn, model } = more
  const { turn, head, group, names } = before
  const labels = names.flatMap((name) => name.words)
  const headings = [...(head?.words ?? []), ...(head?.sideways ?? [])]
  const cells = look.lines.flatMap((line) => line.cells)
  const alone = aloneIn(look)
  const both: Named[] = []
  const own = (cell: Cell) => !isForeign(joined, cell)
  for (const [i, row] of model.rows.entries()) {
    for (const value of row.values) {
      const { cell, empty } = value
      const table = { ...value.table, context: row.group ?? value.table.context }
      const fit = compared(asked, table, besideOf(cells, alone, cell, table))
      if (!isFit(fit.row) || !isFit(fit.heading)) continue
      const notes: string[] = []
      const earlier = new Map<Cell, number>()
      const original = (cell: Cell): Cell => {
        if (own(cell)) return here(cell)
        const label = table.label.includes(cell)
        const source = cell === group ? group.words : label ? labels : headings
        const words = cell.words.flatMap(
          (word) =>
            source.find(
              (one) => one.line === word.line && one.x === word.x && one.text === word.text,
            ) ?? [],
        )
        if (words.length !== cell.words.length || !words.length) {
          notes.push('The original position of a name is uncertain. Check the page above.')
          earlier.set(cell, 0)
          return cell
        }
        const restored = cellOf(words)
        earlier.set(
          restored,
          cell === group ? groupPage : label ? goesOn.page : (goesOn.headingsOn ?? goesOn.page),
        )
        return restored
      }
      if (!goesOn.isSure)
        notes.push(
          `It is not certain that this table goes on from page ${goesOn.page}. Check the names there.`,
        )
      const rest = i ? undefined : goesOn.rest
      if (rest && !rest.isSame)
        notes.push(`This row has no name. The last name of page ${goesOn.page} is taken for it.`)
      if (rest?.isSame && rest.texts.some((one) => middleX(one) === middleX(cell)))
        notes.push(`Its text can begin on page ${goesOn.page}.`)
      if (value.between)
        notes.push('It stands between two columns, so it can belong to one of them or to both.')
      both.push({
        ...fit,
        page,
        scale,
        turn,
        empty,
        cell: here(cell),
        table: {
          ...table,
          label: table.label.map(original),
          headings: table.headings.map(original),
          title: table.title && original(table.title),
          context: table.context && original(table.context),
          row: table.row.filter(own).map(here),
          rest: table.rest.filter(own).map(here),
          corner: table.corner.map(original),
          others: noOthers,
        },
        ...(value.shared ? { shared: true } : {}),
        rows: value.rows.map((names) => names.map((name) => name.text).join(' ')),
        continued: { earlier, notes, number: numberContext(look, cell, table, model.title) },
      })
    }
  }
  return both
}

/** Give each name its own page. The row box contains only the cells on the value page. */
function withSources(context: Context, { continued, table }: Named): Context {
  if (!continued) return context
  let label = 0
  let heading = 0
  const parts = context.parts.flatMap((part) => {
    const cell =
      part.role === 'heading'
        ? table.headings[heading++]
        : part.role === 'label'
          ? table.label[label++]
          : part.role === 'context'
            ? table.context
            : part.role === 'title'
              ? table.title
              : undefined
    const page = cell && continued.earlier.get(cell)
    if (page === 0) return []
    return page ? { ...part, page } : part
  })
  return { ...context, parts, number: continued.number }
}
