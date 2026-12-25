import type { Area } from '../engine/types.ts'
import { bottomOf, middleX, middleY, rightOf } from './boxes.ts'
import { aboutNumbers, type Cell, cellOf, isYear, type Line, linesOf, sameLine } from './cells.ts'
import { quoted } from './choose.ts'
import type { Placed } from './direction.ts'
import { type Rule, styleOf } from './rules.ts'
import type { Look, OtherName, TableParts } from './table.ts'
import { headLineOf, isCaption, titleOf } from './title.ts'

/** A cell with lines of the drawing around it. */
interface Box {
  readonly left: number
  readonly top: number
  readonly right: number
  readonly bottom: number
}

const mostCells = 200
/** A cell with more words than that holds a text or a chart, and names no row. */
const isShort = ({ words }: Cell) => words.length <= 30

const goesOn = (upper: string, lower: string) =>
  /^(?:[(&/,]|\p{Ll})/u.test(lower) || /[-\u2010\u00ad,&/(]$/u.test(upper)

/** The cells of a table whose rows and columns are drawn. */
class Grid {
  readonly look: Look
  /** Two edges of one line, or the lines of two cells next to each other, lie this close. */
  readonly near: number
  readonly #words: readonly Placed[]
  readonly #cells = new Map<Box, Cell | undefined>()
  readonly #boxes = new Map<string, Box>()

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
    const { across, down } = this.look.rules
    const rows = across.filter(({ from, to }) => from <= x && to >= x)
    const columns = down.filter(({ from, to }) => from <= y && to >= y)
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

  /** Whether the row of a cell has bolder letters than the one of another cell. */
  isBolder(box: Box, other: Box) {
    const [a, b] = [this.#ink(box), this.#ink(other)]
    return a > 1.22 * b && b > 0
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

  /** The letters of a row say more than those of one cell, which can be a single digit. */
  #ink(box: Box) {
    const words = rowOf(this, box)
      .filter((one) => one.bottom - one.top < 2 * (box.bottom - box.top))
      .flatMap((one) => this.cell(one)?.words ?? [])
    return styleOf(this.look.plane, words).ink
  }
}

const holds = (cell: Cell, place: Area) =>
  sameLine(cell, place) && middleX(place) >= cell.x - 1 && middleX(place) <= cell.x + cell.width + 1

const spans = (grid: Grid, box: Box, left: number, right: number) =>
  box.left <= left + grid.near && box.right >= right - grid.near

/** Parts of a table with drawn cells around a place, or nothing when its cells are not drawn. */
export function gridAt(look: Look, place: Area): TableParts | undefined {
  const grid = new Grid(look)
  const [x, y] = [middleX(place), middleY(place)]
  const own = grid.at(x, y)
  const text = own && grid.cell(own)
  if (!own || !text) return
  // Several columns between two lines are no single cell.
  const line = grid.lines(own).find(({ cells }) => cells.some((cell) => holds(cell, place)))
  if (!line) return
  const gapTo = (cell: Cell) => Math.max(cell.x - rightOf(place), place.x - rightOf(cell))
  const isNumber = (cell: Cell) => cell.value || /^\S*\d\S*$/u.test(cell.text)
  if (line.cells.some((cell) => isNumber(cell) && gapTo(cell) > look.letters)) return
  const middle = (own.top + own.bottom) / 2
  const before = grid.walk(own, 'left', middle)
  const after = grid.walk(own, 'right', middle)
  if (!before.length && !after.length) return
  const above = grid.walk(own, 'up', x)
  const below = grid.walk(own, 'down', x)
  if (!above.length && !below.length) return
  const left = Math.min(own.left, ...before.map((box) => box.left))
  const right = Math.max(own.right, ...after.map((box) => box.right))
  /** A row with one cell. A drawing beside the table can have its height. */
  const isFull = (box: Box) =>
    box !== own &&
    box.left <= left + grid.near &&
    box.right >= own.right - grid.near &&
    rowOf(grid, box).every((other) => other === box || other.bottom >= own.bottom)
  if (rowsInside(grid, own, [...before.toReversed(), ...after])) return

  const heads = headsOf(grid, own, above, below, isFull)
  const pairs = pairsOf(grid, [...before.toReversed(), own, ...after], before.length, heads.boxes)
  const pair = pairs?.sure ? pairs.name : undefined
  const labels = pair ? [pair] : labelsOf(grid, own, before)
  const notes: string[] = []
  if (pairs && !pair)
    notes.push(
      `Names stand in two columns of these rows, and this row can belong to ${quoted(grid.cell(pairs.name)?.text ?? '')}. Look at the page.`,
    )
  const label = labels.flatMap((box) => grid.cell(box) ?? []).filter(isShort)
  const [group] = labels
  if (group && group.bottom <= own.top + grid.near)
    notes.push('The first cell of this row is empty. The name above it is shown.')
  // The line above goes on to the left of the first cell that was found.
  const goesOn = look.rules.across.some(
    ({ at, from, to }) =>
      Math.abs(at - own.top) <= grid.near && from < left - 2 * grid.near && to > own.right - 1,
  )
  if (goesOn) notes.push('A cell on the left has no complete border, so a name can be missing.')
  if (labels.length && !label.length) notes.push('This row has no name of its own.')
  const [name] = label
  const names = before.find((box) => name && grid.cell(box) === name)
  const column = names ? columnOf(grid, names) : []
  notes.push(
    ...aboutNumbers(
      label,
      column.flatMap((box) => grid.cell(box) ?? []),
    ),
  )
  const cells = heads.boxes.flatMap((box) => grid.cell(box) ?? [])
  const headings = cells.filter(isShort)
  if (heads.boxes.length && !cells.length) notes.push('The heading of this column is empty.')
  if ((heads.missing && !pair) || headings.length < cells.length)
    notes.push('No heading was found above this value. Look at the page.')
  if (heads.inner)
    notes.push(
      'The heading stands over a wider part here, and one can be missing. Look at the page.',
    )
  if (heads.guess)
    notes.push('Nothing marks the headings of this table. The first row is taken for them.')

  const top = Math.min(own.top, ...above.map((box) => box.top))
  const bottom = Math.max(own.bottom, ...below.map((box) => box.bottom))
  const inside = look.lines.flatMap((line) => {
    if (middleY(line) < top || middleY(line) > bottom) return []
    const cells = line.cells.filter((cell) => middleX(cell) > left && middleX(cell) < right)
    return cells.length ? [{ ...line, cells }] : []
  })
  // A first row over the whole width names the table.
  const first = above.at(-1)
  const caption = first && isFull(first) ? grid.cell(first) : undefined
  const zone = { from: left, to: right }
  const lowest = Math.max(...heads.boxes.map(({ bottom }) => bottom))
  const isOver = (box: Box) => middleOf(box) < lowest
  const beside = heads.boxes.flatMap((box) => rowOf(grid, box))
  const isCorner = (box: Box) => !!names && box.left < names.right && box.right > names.left
  const cellsIn = (boxes: readonly Box[]) => boxes.flatMap((box) => grid.cell(box) ?? [])
  const context = sectionOf(grid, own, above, before.at(-1), isFull, heads.boxes)
  const textsOf = (boxes: readonly Box[]) => cellsIn(boxes).map(({ text }) => text)
  const [rowNames, columnNames] = [textsOf(labels), textsOf(heads.boxes)]
  const otherColumns = heads.boxes.flatMap((head) => {
    const own = grid.cell(head)?.text ?? ''
    const exact = textsOf(heads.boxes.filter(({ bottom }) => bottom > middleOf(head)))
    const others = rowOf(grid, head).filter((box) => !heads.boxes.includes(box) && !isCorner(box))
    return textsOf(others).map((text): OtherName => ({ text, own, exact, across: rowNames }))
  })
  const otherRows = [...labels, ...(pair ? [...before, ...after] : [])].flatMap((name) => {
    const mine = grid.cell(pair ?? name)
    const right = textsOf(labels.filter((box) => box.right > name.left + grid.near))
    return columnOf(grid, name).flatMap((box) => {
      const cell = grid.cell(box)
      if (!cell || cell === mine || isOver(box) || (cell.value && !mine?.value)) return []
      // A row with one cell names a group of rows.
      const alone = rowOf(grid, box).every((one) => one === box || !grid.cell(one))
      const exact = alone ? rowNames : right
      const own = (alone ? context : mine)?.text ?? ''
      return textsOf([box]).map((text): OtherName => ({ text, own, exact, across: columnNames }))
    })
  })
  return {
    row: (pair ? [pair, own] : [...before.toReversed(), own, ...after])
      .filter((box) => box.bottom - box.top < 6 * (own.bottom - own.top))
      .flatMap((box) => grid.cell(box) ?? []),
    rest: [],
    label,
    headings,
    title:
      (caption && isCaption(caption.text) ? caption : undefined) ??
      titleOf(look, zone, inside) ??
      caption ??
      headLineOf(look, { x: left, y: top, width: right - left, height: bottom - top }),
    context,
    corner: cellsIn([...beside.filter(isCorner), ...column.filter(isOver)]),
    others: [...otherColumns, ...otherRows],
    notes,
  }
}

/**
 * Whether several rows stand between two lines of the drawing. Then the cells next to a place have a
 * line for each of its lines.
 */
function rowsInside(grid: Grid, own: Box, others: readonly Box[]) {
  const lines = grid.lines(own)
  if (lines.length < 2) return false
  if (lines.length > 25) return true
  return others.some((box) => {
    const names = grid.lines(box)
    const texts = names.map(({ cells }) => cells.map((cell) => cell.text).join(' '))
    return (
      names.length === lines.length &&
      texts.every((text, i) => !i || !goesOn(texts[i - 1] ?? '', text)) &&
      lines.every((line, i) => {
        const other = names[i]
        return other && sameLine({ x: 0, width: 0, ...line }, { x: 0, width: 0, ...other })
      })
    )
  })
}

const middleOf = ({ top, bottom }: Box) => (top + bottom) / 2

const columnOf = (grid: Grid, box: Box): readonly Box[] => {
  const x = (box.left + box.right) / 2
  return [...grid.walk(box, 'up', x).toReversed(), box, ...grid.walk(box, 'down', x)]
}

/**
 * The name right before a value in a table with several pairs beside each other, such as
 * "Voltage | 230 V | Weight | 4.4 kg". `at` is the place of the value in its row. It is not sure when
 * the columns have other headings, as in "Part | Price | Tool | Cost".
 */
function pairsOf(grid: Grid, row: readonly Box[], at: number, heads: readonly Box[]) {
  const name = row[at - 1]
  if (!name) return
  const textsOf = (box: Box) =>
    columnOf(grid, box).flatMap((one) =>
      heads.some((head) => middleOf(head) > one.top && middleOf(head) < one.bottom)
        ? []
        : (grid.cell(one) ?? []),
    )
  const isWords = (cells: readonly Cell[]) => {
    const texts = cells.filter(({ value: number, text }) => !number && /\p{L}/u.test(text))
    const different = new Set(texts.map(({ text }) => text)).size
    return texts.length > 1 && texts.length >= 0.8 * cells.length && different >= 0.7 * cells.length
  }
  const isNumbers = (cells: readonly Cell[]) =>
    cells.filter(({ value, text }) => value || /\d/u.test(text)).length >= 0.6 * cells.length
  const before = at > 2
  const [first, value] = before ? [row[at - 3], row[at - 2]] : [row[at + 1], row[at + 2]]
  if (!first || !value) return
  if (!isWords(textsOf(name)) || !isWords(textsOf(first)) || !isNumbers(textsOf(value))) return
  // With headings the same ones come again, as in "Name | Price | Name | Price".
  const [head] = heads.toReversed()
  if (!head) return { name, sure: true }
  const x = (box: Box) => (box.left + box.right) / 2
  const over = rowOf(grid, head)
  const textOver = (box: Box) => {
    const found = over.find(({ left, right }) => x(box) > left && x(box) < right)
    return found && grid.cell(found)?.text
  }
  const sure = !!textOver(name) && textOver(name) === textOver(first)
  return sure || before ? { name, sure } : undefined
}

/** The cells on the left that name the row of a cell, from the group to the row itself. */
function labelsOf(grid: Grid, own: Box, before: readonly Box[]): readonly Box[] {
  const [first, ...rest] = before.toReversed()
  if (!first) return []
  // A cell over several rows has the names of all of them.
  const names: Box[] = [first]
  for (let y = first.bottom + 3; y < own.bottom - 3 && names.length < 12; ) {
    const box = grid.at((first.left + first.right) / 2, y)
    if (!box) break
    names.push(box)
    y = box.bottom + 3
  }
  for (let y = first.top - 3; y > own.top + 3 && names.length < 12; ) {
    const box = grid.at((first.left + first.right) / 2, y)
    if (!box) break
    names.unshift(box)
    y = box.top - 3
  }
  const isRow = (box: Box) => box.bottom - box.top <= own.bottom - own.top + grid.near
  const [name] = names
  if (names.length === 1 && name && !isRow(name)) {
    // No line parts a dark name from the heading above it.
    const row = grid.known({ ...name, top: own.top, bottom: own.bottom })
    const inOwn = row && grid.cell(row)
    const rest = grid.known({ ...name, bottom: own.top })
    const inRest = rest && name.bottom <= own.bottom + grid.near && grid.cell(rest)
    const top = grid.walk(own, 'up', (own.left + own.right) / 2).at(-1)
    const reachesTop = !!top && name.top <= top.top + grid.near
    if (row && inOwn && inRest && reachesTop && own.top > bottomOf(inRest)) names[0] = row
  }
  // The number of a row or the name of a group is followed by the name of the row.
  const x = (first.left + first.right) / 2
  // The first cell of the headings can be as high as all of them.
  const column = [...grid.walk(first, 'up', x).slice(0, -1), first, ...grid.walk(first, 'down', x)]
  const groups = column.some((box) => {
    const row = grid.at(box.right + grid.near, box.top + grid.near)
    return row && row.top < box.top + grid.near && row.bottom < box.bottom - grid.near
  })
  let last = first
  if (!grid.cell(first) && names.length === 1) {
    // The name of a group can stand in its first row only.
    const above = grid.walk(first, 'up', x).slice(0, -1)
    const group = above.find((box) => grid.cell(box))
    if (group && rest.some((box) => grid.cell(box))) names.unshift(group)
  }
  for (const box of rest) {
    const text = grid.cell(last)?.text ?? ''
    const isGroup = last === first && (groups || names[0] !== first)
    const isNumber = /^[^\p{L}]{0,6}$/u.test(text)
    if (names.length > 3 || (!isGroup && !isNumber)) break
    // The name has the height of this row, so a number behind it is a value.
    if (isRow(names[0] ?? last) && !isNumber && /^\P{L}*$/u.test(grid.cell(box)?.text ?? '')) break
    if (!isGroup && !/\p{L}{2}/u.test(grid.cell(box)?.text ?? '')) break
    names.push(box)
    last = box
  }
  // A group over several rows still leaves open which of them is meant.
  const height = own.bottom - own.top
  if (last.bottom - last.top > height + grid.near && !names.some((box) => isRow(box))) {
    const row = rest.find((box) => isRow(box) && grid.cell(box))
    if (row) names.push(row)
  }
  return names
}

interface Heads {
  /** From the top. */
  readonly boxes: readonly Box[]
  readonly missing: boolean
  /** Set when nothing marks the headings. */
  readonly guess: boolean
  /** Set when the cell belongs to a table inside of a cell of this one. */
  readonly inner?: boolean
}

/** The headings among the cells above a cell. */
function headsOf(
  grid: Grid,
  own: Box,
  above: readonly Box[],
  below: readonly Box[],
  isFull: (box: Box) => boolean,
): Heads {
  const none = { boxes: [], missing: false, guess: false }
  const column = above.flatMap((box) => partsOf(grid, box, own) ?? (isFull(box) ? [] : [box]))
  // Beside a wide heading the cell over a column can be empty.
  while (column.length > 1 && !grid.cell(column.at(-1) ?? own)) column.pop()
  const top = column.at(-1)
  if (!top) return none
  const isValue = (box: Box | undefined) => {
    const cell = box && grid.cell(box)
    return !!cell?.value && !isYear(cell.text)
  }
  const hasLetters = (box: Box) => /\p{L}/u.test(grid.cell(box)?.text ?? '')
  /** "0 | 1 | 2" below a wide heading, without a name on the left, or in thicker letters. */
  const isNumbered = (box: Box) => {
    const [name, ...others] = rowOf(grid, box)
    return (
      !!name &&
      others.length > 1 &&
      others.every((other) => /^\d+$/u.test(grid.cell(other)?.text ?? '')) &&
      (!grid.cell(name) || grid.isBolder(box, own))
    )
  }
  // The background says more than the letters. Rows can have two backgrounds in turn.
  const shaded = grid.isShaded(top, own)
  const isRow = (box: Box) =>
    box !== top &&
    rowOf(grid, box).filter((one) => /^\d{1,3}$/u.test(grid.cell(one)?.text ?? '')).length > 1
  const isHead = (box: Box) =>
    !isValue(box) &&
    !isRow(box) &&
    (shaded ? grid.isShaded(box, own) && !grid.isShaded(box, top) : grid.isBolder(box, own))
  /** A wide heading stands over the headings of its columns. */
  const isOver = (over: Box | undefined, box: Box | undefined) =>
    !!over && !!box && width(over) > 1.3 * width(box)
  let from = column.findIndex(isHead)
  const wide = column.findIndex((box) => isOver(box, own))
  if (from > wide + 1 && wide >= 0 && isOver(column[from], own)) {
    // A cell of the table is divided again. The lowest names in it belong to this part.
    const name = column[wide - 1]
    const parts = name && hasLetters(name) ? column.slice(wide - 1, wide + 1) : []
    const boxes = [...parts, ...column.slice(from, from + 1)].toReversed()
    return { ...none, inner: true, boxes: across(grid, own, boxes) }
  }
  if (from >= 0) {
    let to = from
    // "20 MHz" over plain numbers is a heading too.
    const isName = (box: Box | undefined) =>
      !isValue(box) || (hasLetters(box ?? own) && !hasLetters(own)) || (!!box && isNumbered(box))
    while (from > 0 && isOver(column[from], column[from - 1]) && isName(column[from - 1])) from--
    while (to + 1 < column.length && isHead(column[to + 1] ?? top)) to++
    // A wide heading above can have the letters of the rows.
    if (to + 2 === column.length && isOver(column[to + 1], column[to])) to++
    // In a form with two columns a row with thicker letters is a row like the others.
    if (!shaded && to + 1 < column.length && rowOf(grid, top).length < 3) return none
    return { ...none, boxes: across(grid, own, column.slice(from, to + 1).toReversed()) }
  }
  const columns = rowOf(grid, top)
  if (isValue(top) || !grid.cell(top)) return { ...none, missing: columns.length > 2 }
  const boxes = [top]
  for (let i = column.length - 2; i >= 0; i--) {
    const box = column[i]
    if (!box || !isOver(boxes.at(-1), box) || (isValue(box) && !isNumbered(box))) break
    boxes.push(box)
  }
  // The first row of a form is a row like the others. Numbers below each other have a heading.
  if (columns.length < 3 && boxes.length < 2) {
    const others = [own, ...column.slice(0, -1), ...below].flatMap((box) => grid.cell(box) ?? [])
    const isColumn = others.length > 2 && others.every(({ text }) => /^\P{L}*\d\P{L}*$/u.test(text))
    return isColumn ? { ...none, boxes: [top], guess: true } : none
  }
  const [corner] = columns
  if (corner && isValue(corner)) return { ...none, missing: true }
  // Names of columns over a cell with a number are headings.
  const row = columns.flatMap((box) => grid.cell(box) ?? [])
  const plain =
    /\d/u.test(grid.cell(own)?.text ?? '') &&
    row.every(({ value, text }) => isYear(text) || (!value && !/\d/u.test(text)))
  return { boxes: across(grid, own, boxes), missing: false, guess: !plain }
}

/**
 * The parts over a column in a row of headings that has no lines between them, from below. A cell
 * that reaches over the borders of the column is a wide heading.
 */
function partsOf(grid: Grid, box: Box, own: Box): readonly Box[] | undefined {
  if (width(box) < width(own) + grid.near) return
  const lines = grid.lines(box)
  if (!lines.some(({ cells }) => cells.length > 1)) return
  const parts: { box: Box; wide: boolean }[] = []
  for (const { cells } of lines)
    for (const { x, y, width, height } of cells) {
      if (Math.min(x + width, own.right) - Math.max(x, own.left) < 0.3 * Math.min(width, 20))
        continue
      const wide = x < own.left - 2 || x + width > own.right + 2
      const last = parts.at(-1)
      const bottom = y + height + 1
      if (last && !wide && !last.wide) last.box = { ...last.box, bottom }
      else {
        const { left, right } = wide ? { left: x - 1, right: x + width + 1 } : own
        parts.push({ box: { left, top: y - 1, right, bottom }, wide })
      }
    }
  return parts.toReversed().flatMap((part) => grid.known(part.box) ?? [])
}

const width = ({ left, right }: Box) => right - left

const rowOf = (grid: Grid, box: Box): readonly Box[] => {
  const y = (box.top + box.bottom) / 2
  return [...grid.walk(box, 'left', y).toReversed(), box, ...grid.walk(box, 'right', y)]
}

/** A cell over several columns has the headings of all of them. */
function across(grid: Grid, own: Box, boxes: readonly Box[]): readonly Box[] {
  return boxes.flatMap((box) => {
    if (spans(grid, box, own.left, own.right)) return [box]
    const y = (box.top + box.bottom) / 2
    return rowOf(grid, box).filter(
      ({ left, right, top, bottom }) =>
        Math.min(right, own.right) - Math.max(left, own.left) > 0.4 * (right - left) &&
        top < y &&
        bottom > y,
    )
  })
}

/** The name of a group of rows: a row with one cell, or with a text only in its first cell. */
function sectionOf(
  grid: Grid,
  own: Box,
  above: readonly Box[],
  first: Box | undefined,
  isFull: (box: Box) => boolean,
  heads: readonly Box[],
): Cell | undefined {
  for (const box of above) {
    if (heads.includes(box)) return
    const cell = grid.cell(box)
    if (partsOf(grid, box, own)) continue
    if (isFull(box)) {
      if (cell && box !== above.at(-1)) return cell
      continue
    }
    if (cell || !first) continue
    const name = grid.at((first.left + first.right) / 2, (box.top + box.bottom) / 2)
    const row = rowOf(grid, box)
    if (!name || name.bottom > own.top + grid.near || !row.includes(name)) continue
    const only = grid.cell(name)
    if (only && row.every((other) => other === name || !grid.cell(other))) return only
  }
  return
}
