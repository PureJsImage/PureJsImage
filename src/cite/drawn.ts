import { median, middleX, middleY } from './boxes.ts'
import { type Cell, cellOf, type Line, linesOf } from './cells.ts'
import type { Placed } from './direction.ts'
import { type Rule, styleOf } from './rules.ts'
import type { Look } from './table.ts'

/** A cell with lines of the drawing around it. */
export interface Box {
  readonly left: number
  readonly top: number
  readonly right: number
  readonly bottom: number
}

const mostCells = 200

const grids = new WeakMap<Look, Grid>()

/** The cells of a table whose rows and columns are drawn. */
export class Grid {
  readonly look: Look
  /** Two edges of one line, or the lines of two cells next to each other, lie this close. */
  readonly near: number
  readonly #words: readonly Placed[]
  readonly #cells = new Map<Box, Cell | undefined>()
  readonly #boxes = new Map<string, Box>()
  readonly #points = new Map<number, Map<number, Box | undefined>>()

  /** The cells of a page, which several places on it share. */
  static of(look: Look) {
    const known = grids.get(look) ?? new Grid(look)
    grids.set(look, known)
    return known
  }

  constructor(look: Look) {
    this.look = look
    this.near = Math.max(7, 0.55 * look.letters)
    this.#words = [
      ...look.lines.flatMap(({ cells }) => cells.flatMap(({ words }) => words)),
      ...look.sideways,
    ]
  }

  /**
   * The cell at a point. An outer side of a table can be open, and a drawing can leave out a line
   * between two columns. The gap between the words is the border then.
   */
  at(x: number, y: number): Box | undefined {
    const known = this.#points.get(x) ?? new Map<number, Box | undefined>()
    this.#points.set(x, known)
    if (!known.has(y)) known.set(y, this.#at(x, y))
    return known.get(y)
  }

  #at(x: number, y: number): Box | undefined {
    const { across, down } = this.look.rules
    const columns = down.filter(({ from, to }) => from <= y && to >= y)
    const rows = this.#closed(
      across.filter(({ from, to }) => from <= x && to >= x),
      columns,
      x,
      y,
    )
    const tops = rows.filter(({ at }) => at <= y).sort((a, b) => b.at - a.at)
    const bottoms = rows.filter(({ at }) => at > y).sort((a, b) => a.at - b.at)
    const lefts = columns.filter(({ at }) => at <= x).sort((a, b) => b.at - a.at)
    const rights = columns.filter(({ at }) => at > x).sort((a, b) => a.at - b.at)
    // Lines that end before the corner, such as the one under a word, are no side of a cell.
    for (let tries = 0; tries < 200; tries++) {
      const [top, bottom, left, right] = [tops[0], bottoms[0], lefts[0], rights[0]]
      if (!top || !bottom) return
      const reaches = ({ from, to }: Rule, start?: number, end?: number) =>
        (start === undefined || from <= start + this.near) &&
        (end === undefined || to >= end - this.near)
      if (!reaches(top, left?.at, right?.at)) tops.shift()
      else if (!reaches(bottom, left?.at, right?.at)) bottoms.shift()
      else if (left && !reaches(left, top.at, bottom.at)) lefts.shift()
      else if (right && !reaches(right, top.at, bottom.at)) rights.shift()
      else {
        if (!left && !right) return
        const box = {
          left: left?.at ?? Math.max(top.from, bottom.from),
          top: top.at,
          right: right?.at ?? Math.min(top.to, bottom.to),
          bottom: bottom.at,
        }
        return this.known(left && right ? box : this.#cut(box, x))
      }
    }
    return
  }

  /**
   * A table that goes on from the page before can have no line at its upper end, and one that goes on
   * the next page none at its lower end. There the lines between its columns end.
   */
  #closed(rows: readonly Rule[], columns: readonly Rule[], x: number, y: number): readonly Rule[] {
    const left = columns.findLast(({ at }) => at <= x)
    const right = columns.find(({ at }) => at > x)
    if (!left || !right) return rows
    if (this.#isGap(left, right, rows)) return rows
    const ends: Rule[] = []
    for (const [a, b, isOpen] of [
      [left.from, right.from, !rows.some(({ at }) => at <= y)],
      [left.to, right.to, !rows.some(({ at }) => at > y)],
    ] as const)
      if (isOpen && Math.abs(a - b) <= this.near)
        ends.push({ at: (a + b) / 2, from: left.at, to: right.at })
    return ends.length ? [...rows, ...ends] : rows
  }

  /** The space between two tables: the lines of the rows end on both sides of it. */
  #isGap(left: Rule, right: Rule, rows: readonly Rule[]) {
    const top = Math.max(left.from, right.from)
    const bottom = Math.min(left.to, right.to)
    const ends = this.look.rules.across.filter(({ at }) => at > top && at < bottom)
    return (
      !rows.length &&
      ends.some(({ to }) => Math.abs(to - left.at) <= this.near) &&
      ends.some(({ from }) => Math.abs(from - right.at) <= this.near) &&
      !this.#inside({ left: left.at, right: right.at, top, bottom }).length
    )
  }

  known(box: Box) {
    if (box.right - box.left < 2 || box.bottom - box.top < 2) return
    const key = `${box.left} ${box.top} ${box.right} ${box.bottom}`
    const known = this.#boxes.get(key)
    if (known) return known
    this.#boxes.set(key, box)
    return box
  }

  /** The part of a cell with an open side between the gaps around a point. */
  #cut(box: Box, x: number): Box {
    let { left, right } = box
    const spans = this.#inside(box)
      .map(({ x: from, width }) => ({ from, to: from + width }))
      .sort((a, b) => a.from - b.from)
    let end = spans[0]?.to ?? 0
    for (const { from, to } of spans) {
      const middle = (from + end) / 2
      if (from - end > 0.8 * this.look.letters) {
        if (middle <= x) left = middle
        else return { ...box, left, right: Math.min(right, middle) }
      }
      end = Math.max(end, to)
    }
    right = Math.max(left, right)
    return { ...box, left, right }
  }

  #inside(box: Box) {
    return this.#words.filter((word) => {
      const [x, y] = [middleX(word), middleY(word)]
      return x > box.left && x < box.right && y > box.top && y < box.bottom
    })
  }

  /** The next cell in a direction. Between two cells there can be a double line. */
  next({ left, top, right, bottom }: Box, side: 'left' | 'right' | 'up' | 'down', at: number) {
    for (let step = 2; step <= this.near; step += 2) {
      const box =
        side === 'left'
          ? this.at(left - step, at)
          : side === 'right'
            ? this.at(right + step, at)
            : this.at(at, side === 'up' ? top - step : bottom + step)
      if (!box) continue
      const [size, gap] =
        side === 'left'
          ? [box.right - box.left, left - box.right]
          : side === 'right'
            ? [box.right - box.left, box.left - right]
            : [box.bottom - box.top, side === 'up' ? top - box.bottom : box.top - bottom]
      if (size > this.near && gap > -2 && gap <= this.near) return box
    }
    return
  }

  walk(from: Box, side: 'left' | 'right' | 'up' | 'down', at: number): readonly Box[] {
    const found: Box[] = []
    let last: Box | undefined = from
    while (last && found.length < mostCells) {
      last = this.next(last, side, at)
      if (last) found.push(last)
    }
    return found
  }

  cell(box: Box): Cell | undefined {
    if (this.#cells.has(box)) return this.#cells.get(box)
    const words = this.#inside(box)
    const cell = words.length ? cellOf(words) : undefined
    this.#cells.set(box, cell)
    return cell
  }

  lines(box: Box): readonly Line[] {
    return linesOf(this.cell(box)?.words ?? [], [])
  }

  /** Whether a cell has another background than another one. */
  isShaded(box: Box, other: Box) {
    return Math.abs(this.#style(box).paper - this.#style(other).paper) >= 8
  }

  /**
   * Whether the row of a cell has bolder letters than the one of another cell, and than most of the
   * rows around. A row of dates can fill more of its boxes than the next one in the same letters.
   */
  isBolder(box: Box, other: Box, around: readonly Box[]) {
    const own = this.#ink(box)
    const usual = median(around.filter((one) => one !== box).map((one) => this.#ink(one))) ?? 0
    const b = this.#ink(other)
    return own > 1.22 * b && b > 0 && own > 1.22 * usual
  }

  readonly #styles = new Map<Box, ReturnType<typeof styleOf>>()
  #style(box: Box) {
    const known = this.#styles.get(box)
    if (known) return known
    const inside = {
      x: box.left + 3,
      y: box.top + 3,
      width: Math.max(1, box.right - box.left - 6),
      height: Math.max(1, box.bottom - box.top - 6),
    }
    const made = styleOf(this.look.plane, this.cell(box)?.words ?? [inside])
    this.#styles.set(box, made)
    return made
  }

  readonly #inks = new Map<Box, number>()
  /**
   * The letters of a row say more than those of one cell, which can be a single digit. The first cell
   * is left out, because the names of all rows can be in thick letters.
   */
  #ink(box: Box) {
    const known = this.#inks.get(box)
    if (known !== undefined) return known
    const row = rowOf(this, box)
    const words = (row.length > 1 ? row.slice(1) : row)
      .filter((one) => one.bottom - one.top < 2 * (box.bottom - box.top))
      .flatMap((one) => this.cell(one)?.words ?? [])
    const { ink } = styleOf(this.look.plane, words)
    this.#inks.set(box, ink)
    return ink
  }
}

export const widthOf = ({ left, right }: Box) => right - left
export const middleOf = ({ top, bottom }: Box) => (top + bottom) / 2

export const columnOf = (grid: Grid, box: Box): readonly Box[] => {
  const x = (box.left + box.right) / 2
  return [...grid.walk(box, 'up', x).toReversed(), box, ...grid.walk(box, 'down', x)]
}

export const rowOf = (grid: Grid, box: Box): readonly Box[] => {
  const y = middleOf(box)
  return [...grid.walk(box, 'left', y).toReversed(), box, ...grid.walk(box, 'right', y)]
}
