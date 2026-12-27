import type { Area } from '../engine/types.ts'
import { bottomOf } from './boxes.ts'
import { type Cell, holds, type Line } from './cells.ts'
import { remembered } from './once.ts'

const mostBands = 100

interface Entry {
  readonly cell: Cell
  /** Its first band. */
  readonly band: number
  readonly line: number
  readonly index: number
}

/** The cells of some lines by their height on the page, so that a place looks only at those around it. */
class Places {
  readonly cells: readonly Cell[]
  readonly #bands = new Map<number, Entry[]>()
  /** Cells that are too high for the bands. */
  readonly #high: Entry[] = []
  readonly #size: number

  constructor(lines: readonly Line[]) {
    this.cells = lines.flatMap(({ cells }) => cells)
    const heights = this.cells.map(({ height }) => height).sort((a, b) => a - b)
    this.#size = Math.max(4, 2 * (heights[heights.length >> 1] ?? 0))
    let index = 0
    for (const [line, { cells }] of lines.entries())
      for (const cell of cells) {
        const entry = { cell, line, band: this.#at(cell.y), index: index++ }
        const last = this.#at(bottomOf(cell))
        if (last - this.#at(cell.y) > mostBands) this.#high.push(entry)
        else
          for (let at = this.#at(cell.y); at <= last; at++) {
            const band = this.#bands.get(at)
            if (band) band.push(entry)
            else this.#bands.set(at, [entry])
          }
      }
  }

  #at(y: number) {
    return Math.floor(y / this.#size)
  }

  /** The cells with a part between two heights, in the order of the lines. */
  between(from: number, to: number): readonly Entry[] {
    const [first, last] = [this.#at(from), this.#at(to)]
    const found: Entry[] = []
    const add = (entry: Entry) => {
      if (entry.cell.y <= to && bottomOf(entry.cell) >= from) found.push(entry)
    }
    this.#high.forEach(add)
    // A cell in several bands counts in the first one that is looked at.
    const look = (at: number, band: readonly Entry[] | undefined) => {
      for (const entry of band ?? []) if (at === Math.max(entry.band, first)) add(entry)
    }
    // A place can be as high as the page, and no band outside of it has a cell.
    if (last - first > this.#bands.size)
      for (const [at, band] of this.#bands) {
        if (at >= first && at <= last) look(at, band)
      }
    else for (let at = first; at <= last; at++) look(at, this.#bands.get(at))
    return found.length > 1 ? found.sort((a, b) => a.index - b.index) : found
  }

  /** The first cell with a word at a place. */
  at(place: Area) {
    return this.between(place.y, bottomOf(place)).find(({ cell }) => holds(cell, place))
  }
}

const known = remembered<readonly Line[], Places>()
const placesOf = (lines: readonly Line[]) => known(lines, '', () => new Places(lines))

export const cellsOf = (lines: readonly Line[]) => placesOf(lines).cells
export const cellsBetween = (lines: readonly Line[], from: number, to: number) =>
  placesOf(lines)
    .between(from, to)
    .map(({ cell }) => cell)
export const cellAt = (lines: readonly Line[], place: Area) => placesOf(lines).at(place)?.cell
/** The index of the line with a cell at a place, or -1. */
export const lineAt = (lines: readonly Line[], place: Area) => placesOf(lines).at(place)?.line ?? -1
