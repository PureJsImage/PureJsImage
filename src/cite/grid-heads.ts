import { hasNumber, isYear } from './cells.ts'
import { type Box, type Grid, rowOf, widthOf as width } from './drawn.ts'

/** Rows on each side of a cell that show how thick the letters of a row are here. */
const nearRows = 8

export interface Heads {
  /** From the top. */
  readonly boxes: readonly Box[]
  readonly missing: boolean
  /** Set when nothing marks the headings. */
  readonly guess: boolean
  /** Set when the cell belongs to a table inside of a cell of this one. */
  readonly inner?: boolean
}

/** A heading with more words than that is a text in a row. */
const mostHeading = 14

/** Whether a text has a number of its own. "CH1" has none. */
const holdsNumber = (text: string) => /(?:^|\s)[<>≤≥~±+−-]?\d/u.test(text)
const isWhole = (text: string) => /^\d{1,3}$/u.test(text)

/** The headings among the cells above a cell. */
export function headsOf(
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
  const textOf = (box: Box | undefined) => (box && grid.cell(box)?.text) ?? ''
  const isValue = (box: Box | undefined) => !!box && !!grid.cell(box)?.value && !isYear(textOf(box))
  const hasLetters = (box: Box) => /\p{L}/u.test(textOf(box))
  const around = [own, ...below.slice(0, nearRows), ...column.slice(0, nearRows)]
  const isBolder = (box: Box) => grid.isBolder(box, own, around)
  // The background says more than the letters. Rows can have two backgrounds in turn.
  const shaded = grid.isShaded(top, own)
  /** "0 | 1 | 2" below a wide heading, without a name on the left, or in thicker letters. */
  const isNumbered = (box: Box) => {
    const [name, ...others] = rowOf(grid, box)
    return (
      !!name &&
      others.length > 1 &&
      others.every((other) => /^\d+$/u.test(textOf(other))) &&
      (!grid.cell(name) || isBolder(box))
    )
  }
  /** "Run | 1 | 2 | 3" in the first row counts the columns. */
  const isCounted = (box: Box) => {
    const [name, ...others] = rowOf(grid, box)
    const numbers = others.map(textOf).filter(isWhole).map(Number)
    const steps = numbers.slice(1).map((value, i) => value - (numbers[i] ?? value))
    const even = steps.filter((step) => step === 1).length
    return (
      !!name &&
      name !== box &&
      hasLetters(name) &&
      numbers.length > 2 &&
      numbers.length >= others.length - 1 &&
      even >= (isBolder(box) ? 0.5 : 1) * steps.length
    )
  }
  if (isCounted(top)) return { ...none, boxes: [top] }
  /** Words such as "About 1500 sheets" have more ink than the numbers below them. */
  const isPhrase = (box: Box) => {
    const cell = grid.cell(box)
    return !!cell && hasNumber(cell)
  }
  const isRow = (box: Box) =>
    box !== top && rowOf(grid, box).filter((one) => isWhole(textOf(one))).length > 1
  const columns = rowOf(grid, top)
  const depth = depthOf(grid, top, columns)
  /** A wide heading stands over the headings of its columns. */
  const isOver = (over: Box | undefined, box: Box | undefined) =>
    !!over && !!box && width(over) > 1.3 * width(box)
  // Numbers can be headings too, in the shade that starts at the top or beside a higher cell.
  let shades = column.length
  while (shaded && shades > 0 && !grid.isShaded(column[shades - 1] ?? own, top)) shades--
  const isHead = (box: Box) =>
    ((box.bottom <= depth || column.indexOf(box) >= shades) &&
      (!isValue(box) || isOver(top, box) || isOver(box, own))) ||
    (!isValue(box) &&
      !isRow(box) &&
      (shaded
        ? grid.isShaded(box, own) && !grid.isShaded(box, top)
        : isBolder(box) && (box === top || !isPhrase(box))))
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
    if (!shaded && to + 1 < column.length && columns.length < 3) return none
    return { ...none, boxes: across(grid, own, column.slice(from, to + 1).toReversed()) }
  }
  // Where a wide cell parts into columns, a row in thicker letters has their headings.
  const part = wide > 0 ? column[wide - 1] : undefined
  if (part && isBolder(part) && !isRow(part)) return { ...none, boxes: [part] }
  if (isValue(top) || !grid.cell(top)) return { ...none, missing: columns.length > 2 }
  const boxes = [top]
  for (let i = column.length - 2; i >= 0; i--) {
    const box = column[i]
    const last = boxes.at(-1) ?? top
    // A row over the whole table parts the headings from the rows below it.
    if (!box || box.top > last.bottom + grid.near || (isValue(box) && !isNumbered(box))) break
    if (!isOver(last, box) && box.bottom > depth) break
    boxes.push(box)
  }
  // Nothing marks a first row of words, unless numbers stand below one of them.
  const last = boxes.at(-1) ?? top
  const isNamed = (box: Box) => {
    const [name, ...others] = [box, ...grid.walk(box, 'down', (box.left + box.right) / 2)].map(
      textOf,
    )
    const texts = others.filter((text) => text)
    return (
      !!name &&
      !holdsNumber(name) &&
      texts.length > 1 &&
      texts.filter((text) => /\d/u.test(text)).length > 0.8 * texts.length
    )
  }
  // The empty cell over the names of the rows marks a first row of words too.
  const [name, ...others] = rowOf(grid, last)
  const isOpen =
    !!name && !grid.cell(name) && others.every((box) => grid.cell(box) && !isValue(box))
  if (others.length < 2 && !isOpen) return none
  if (!isOpen && (holdsNumber(textOf(last)) || !rowOf(grid, last).some(isNamed))) return none
  const [corner] = columns
  if (corner && isValue(corner)) return { ...none, missing: true }
  const row = columns.flatMap((box) => grid.cell(box) ?? [])
  // A table that goes on from the page before starts with a row like the others.
  const isData = (box: Box) => {
    const under = grid.next(box, 'down', (box.left + box.right) / 2)
    return isValue(box) && !!under && isValue(under) && (!hasLetters(box) || hasLetters(under))
  }
  if (columns.some(isData) || row.some(({ words }) => words.length > mostHeading))
    return { ...none, missing: true }
  // Names of columns over a cell with a number are headings.
  const plain =
    /\d/u.test(textOf(own)) &&
    row.every(({ value, text }) => isYear(text) || (!value && !/\d/u.test(text)))
  return { boxes: across(grid, own, boxes), missing: false, guess: !plain }
}

/**
 * Where the headings end when all other cells of the first row are as high as several rows, as in
 * "Phase | Limit" with two lines of headings beside them.
 */
function depthOf(grid: Grid, top: Box, columns: readonly Box[]) {
  const others = columns.filter((box) => box !== top && width(box) < 2 * width(top))
  const [first] = columns
  const ends = others.map(({ bottom }) => bottom)
  const least = Math.min(...ends)
  const isTall =
    first !== top &&
    ends.length > 0 &&
    least > top.bottom + grid.near &&
    Math.max(...ends) - least <= grid.near &&
    others.every((box) => grid.cell(box) && !grid.cell(box)?.value)
  return isTall ? least + grid.near : 0
}

/**
 * The parts over a column in a row of headings that has no lines between them, from below. A cell
 * that reaches over the borders of the column is a wide heading.
 */
export function partsOf(grid: Grid, box: Box, own: Box): readonly Box[] | undefined {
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

const spans = (grid: Grid, box: Box, left: number, right: number) =>
  box.left <= left + grid.near && box.right >= right - grid.near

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
