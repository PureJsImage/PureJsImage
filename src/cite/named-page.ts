import type { Area } from '../engine/types.ts'
import { type Context, Surroundings } from './context.ts'
import { rowsBeside } from './crossings.ts'
import { type Placed, placed } from './direction.ts'
import { fieldNote } from './field.ts'
import { type Asked, closestOf, type Read } from './fits.ts'
import { isDrawn } from './ink.ts'
import { type Match, Search } from './match.ts'
import { Tables } from './name-search.ts'
import { notesOfNames } from './names-notes.ts'
import { cellNumber } from './number-marks.ts'
import { lastPage } from './page-search.ts'
import type { Paper } from './paper.ts'
import { isUnit } from './printed.ts'
import { besideHeading, firstRow, noteOf, otherName, secondName } from './support.ts'
import type { Turn } from './turn.ts'

/** A cell that was found by its names, on its page. */
export interface Named extends Read {
  readonly page: number
  readonly turn: Turn
  /** Its boxes are larger than on the page by this. */
  readonly scale: number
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
    const context = await this.#around.of(own.length ? own : [mark], table)
    const seen = {
      rows: empty ? [] : (named.rows ?? rowsBeside(tables.look, named)),
      drawn: empty && isDrawn(tables.look, cell),
    }
    // The question agrees with both names, so most doubts about them say nothing more.
    const isSure = isRow && named.heading?.level === 3
    const doubts = isSure ? table.doubts.filter((doubt) => serious.has(doubt)) : table.doubts
    const notes = [...notesOfNames(asked, named, seen), ...noteOf({ ...table, doubts })]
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
  return found ? { ...found, text, likeness: 'same' } : plain
}
