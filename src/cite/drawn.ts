import { isBar } from './bars.ts'
import { median, middleX, middleY } from './boxes.ts'
import { type Cell, cellBetween, type Line, linesOf } from './cells.ts'
import type { Placed } from './direction.ts'
import { remembered } from './once.ts'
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

type Side = 'left' | 'right' | 'up' | 'down'

const grids = new WeakMap<Look, Grid>()

/** A cell at a place. `isCut` says that the gap between words is its border, so it is for this place only. */
interface Found {
  readonly box?: Box | undefined
  readonly isCut?: boolean
}

/** Numbers for the places between the ends of lines, and for the ends themselves. */
class Steps {
  readonly #ends: readonly number[]
  readonly #known = new Map<number, number>()

  constructor(ends: readonly number[]) {
    this.#ends = [...new Set(ends)].sort((a, b) => a - b)
  }

  at(place: number) {
    const known = this.#known.get(place)
    if (known !== undefined) return known
    let [low, high] = [0, this.#ends.length]
    while (low < high) {
      const middle = (low + high) >> 1
      if ((this.#ends[middle] ?? 0) < place) low = middle + 1
      else high = middle
    }
    const step = 2 * low + Number(this.#ends[low] !== place)
    this.#known.set(place, step)
    return step
  }
}

// A box belongs to one grid.
const lines = remembered<Box, readonly Line[]>()
const columns = remembered<Box, readonly Box[]>()
const rows = remembered<Box, readonly Box[]>()

/** Some lines of the drawing in their order, and the same by their place, on and back. */
interface Sorted {
  readonly rules: readonly Rule[]
  readonly on: readonly Rule[]
  readonly back: readonly Rule[]
}

const sorted = (rules: readonly Rule[]): Sorted => ({
  rules,
  on: rules.toSorted((a, b) => a.at - b.at),
  back: rules.toSorted((a, b) => b.at - a.at),
})

/** The lines that go through a height, or through a place from left to right. */
function crossing(known: Map<number, Sorted>, rules: readonly Rule[], at: number) {
  const old = known.get(at)
  if (old) return old
  const made = sorted(rules.filter(({ from, to }) => from <= at && to >= at))
  known.set(at, made)
  return made
}

/** The cells of a table whose rows and columns are drawn. */
export class Grid {
  readonly look: Look
  /** Two edges of one line, or the lines of two cells next to each other, lie this close. */
  readonly near: number
  /** The words of each height, in the order of the page. */
  readonly #words: ReadonlyMap<number, readonly (readonly [index: number, word: Placed])[]>
  readonly #step: number
  readonly #cells = new Map<Box, Cell | undefined>()
  readonly #boxes = new Map<string, Box>()
  readonly #points = new Map<number, Map<number, Found>>()
  readonly #across: Steps
  readonly #down: Steps

  /** The cells of a page, which several places on it share. */
  static of(look: Look) {
    const known = grids.get(look) ?? new Grid(look)
    grids.set(look, known)
    return known
  }

  constructor(look: Look) {
    this.look = look
    this.near = Math.max(7, 0.55 * look.letters)
    const { across, down } = look.rules
    const places = (all: readonly Rule[], others: readonly Rule[]) =>
      new Steps([...all.flatMap(({ from, to }) => [from, to]), ...others.map(({ at }) => at)])
    this.#across = places(across, down)
    this.#down = places(down, across)
    this.#step = Math.max(4, look.letters)
    const words = [
      ...look.lines.flatMap(({ cells }) => cells.flatMap(({ words }) => words)),
      ...look.sideways,
    ]
    this.#words = Map.groupBy(
      words.map((word, i) => [i, word] as const),
      ([, word]) => Math.floor(middleY(word) / this.#step),
    )
  }

  /**
   * The cell at a point. An outer side of a table can be open, and a drawing can leave out a line
   * between two columns. The gap between the words is the border then.
   */
  at(x: number, y: number): Box | undefined {
    return this.#find(x, y).box
  }

  #find(x: number, y: number): Found {
    // All places between the same ends of lines are in one cell, unless words are its border.
    const row = this.#down.at(y)
    const known = this.#points.get(row) ?? new Map<number, Found>()
    this.#points.set(row, known)
    const column = this.#across.at(x)
    const old = known.get(column)
    if (old && !old.isCut) return old
    const key = `${x} ${row}`
    const cut = old && this.#cuts.get(key)
    if (cut) return cut
    const made = this.#at(x, y)
    known.set(column, made)
    if (made.isCut) this.#cuts.set(key, made)
    return made
  }

  readonly #cuts = new Map<string, Found>()

  readonly #columns = new Map<number, Sorted>()
  readonly #rows = new Map<number, Sorted>()

  #at(x: number, y: number): Found {
    const { across, down } = this.look.rules
    const columns = crossing(this.#columns, down, y)
    const open = crossing(this.#rows, across, x)
    const closed = this.#closed(open.rules, columns.rules, x, y)
    const rows = closed === open.rules ? open : sorted(closed)
    let top = rows.back.findIndex(({ at }) => at <= y)
    let bottom = rows.on.findIndex(({ at }) => at > y)
    let left = columns.back.findIndex(({ at }) => at <= x)
    let right = columns.on.findIndex(({ at }) => at > x)
    // Lines that end before the corner, such as the one under a word, are no side of a cell.
    for (let tries = 0; tries < 200; tries++) {
      const [a, b, c, d] = [rows.back[top], rows.on[bottom], columns.back[left], columns.on[right]]
      if (!a || !b) return {}
      const reaches = ({ from, to }: Rule, start?: number, end?: number) =>
        (start === undefined || from <= start + this.near) &&
        (end === undefined || to >= end - this.near)
      if (!reaches(a, c?.at, d?.at)) top++
      else if (!reaches(b, c?.at, d?.at)) bottom++
      else if (c && !reaches(c, a.at, b.at)) left++
      else if (d && !reaches(d, a.at, b.at)) right++
      else {
        if (!c && !d) return {}
        const box = {
          left: c?.at ?? Math.max(a.from, b.from),
          top: a.at,
          right: d?.at ?? Math.min(a.to, b.to),
          bottom: b.at,
        }
        return c && d
          ? { box: this.known(box) }
          : { box: this.known(this.#cut(box, x)), isCut: true }
      }
    }
    return {}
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
    if (rows.length) return false
    const top = Math.max(left.from, right.from)
    const bottom = Math.min(left.to, right.to)
    const ends = this.look.rules.across.filter(({ at }) => at > top && at < bottom)
    return (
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
    const [first, last] = [Math.floor(box.top / this.#step), Math.floor(box.bottom / this.#step)]
    const found: (readonly [index: number, word: Placed])[] = []
    const add = (one: readonly [index: number, word: Placed]) => {
      const [x, y] = [middleX(one[1]), middleY(one[1])]
      if (x > box.left && x < box.right && y > box.top && y < box.bottom) found.push(one)
    }
    if (last - first > this.#words.size)
      for (const words of this.#words.values()) words.forEach(add)
    else for (let at = first; at <= last; at++) this.#words.get(at)?.forEach(add)
    return found.sort(([a], [b]) => a - b).map(([, word]) => word)
  }

  /** The cell next to another one, at a place along the side between them. */
  next(box: Box, side: Side, at: number) {
    return this.#next(box, side, at).box
  }

  /** The next cell in a direction. Between two cells there can be a double line. */
  #next({ left, top, right, bottom }: Box, side: Side, at: number): Found {
    let isCut = false
    for (let step = 2; step <= this.near; step += 2) {
      const found =
        side === 'left'
          ? this.#find(left - step, at)
          : side === 'right'
            ? this.#find(right + step, at)
            : this.#find(at, side === 'up' ? top - step : bottom + step)
      isCut ||= !!found.isCut
      const { box } = found
      if (!box) continue
      const [size, gap] =
        side === 'left'
          ? [box.right - box.left, left - box.right]
          : side === 'right'
            ? [box.right - box.left, box.left - right]
            : [box.bottom - box.top, side === 'up' ? top - box.bottom : box.top - bottom]
      if (size > this.near && gap > -2 && gap <= this.near) return { box, isCut }
    }
    return { isCut }
  }

  readonly #walks = {
    left: new Map<Box, Map<number, readonly Box[]>>(),
    right: new Map<Box, Map<number, readonly Box[]>>(),
    up: new Map<Box, Map<number, readonly Box[]>>(),
    down: new Map<Box, Map<number, readonly Box[]>>(),
  }

  /** A row with the title of a table. Another table can end right above it. */
  #isTitle(box: Box) {
    const [first] = this.cell(box)?.words ?? []
    if (!first || !this.look.titles.has(first)) return false
    const y = middleOf(box)
    return !this.next(box, 'left', y) && !this.next(box, 'right', y)
  }

  walk(from: Box, side: Side, at: number): readonly Box[] {
    const walks = this.#walks[side]
    const place = (side === 'left' || side === 'right' ? this.#down : this.#across).at(at)
    const known = walks.get(from)?.get(place)
    if (known) return known
    const found: Box[] = []
    let last: Box | undefined = side === 'up' && this.#isTitle(from) ? undefined : from
    let isCut = false
    while (last && found.length < mostCells) {
      const next = this.#next(last, side, at)
      isCut ||= !!next.isCut
      last = next.box
      if (!last || (side === 'down' && this.#isTitle(last))) break
      found.push(last)
      if (side === 'up' && this.#isTitle(last)) break
      const rest = walks.get(last)?.get(place)
      if (!rest) continue
      found.push(...rest)
      break
    }
    if (found.length > mostCells) found.length = mostCells
    // Where words are a border, each place can lead to other cells.
    if (!isCut)
      walks.set(from, (walks.get(from) ?? new Map<number, readonly Box[]>()).set(place, found))
    return found
  }

  cell(box: Box): Cell | undefined {
    if (this.#cells.has(box)) return this.#cells.get(box)
    const words = this.#inside(box)
    const cell = words.length ? cellBetween(words) : undefined
    this.#cells.set(box, cell)
    return cell
  }

  lines(box: Box): readonly Line[] {
    return lines(box, '', () => {
      const cell = this.cell(box)
      if (cell && isBar(this.look, cell)) return [{ y: cell.y, height: cell.height, cells: [cell] }]
      return linesOf(cell?.words ?? [], [])
    })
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

export const columnOf = (grid: Grid, box: Box): readonly Box[] =>
  columns(box, '', () => {
    const x = (box.left + box.right) / 2
    return [...grid.walk(box, 'up', x).toReversed(), box, ...grid.walk(box, 'down', x)]
  })

export const rowOf = (grid: Grid, box: Box): readonly Box[] =>
  rows(box, '', () => {
    const y = middleOf(box)
    return [...grid.walk(box, 'left', y).toReversed(), box, ...grid.walk(box, 'right', y)]
  })
