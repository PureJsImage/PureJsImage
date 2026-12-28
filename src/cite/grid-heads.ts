import { hasNumber, isYear } from './cells.ts'
import { isColumnCount } from './column-kinds.ts'
import { type Box, type Grid, rowOf, widthOf as width } from './drawn.ts'
import { sectionIn } from './grid-names.ts'
import { saysNothing } from './names-notes.ts'

/** Rows on each side of a cell that show how thick the letters of a row are here. */
const nearRows = 8

export interface Heads {
  /** From the top. */
  readonly boxes: readonly Box[]
  readonly missing: boolean
  /** Set when nothing marks the headings. */
  readonly guess: boolean
}

/** A heading with more words than that is a text in a row. */
const mostHeading = 14

/** More rows beside a high cell are rows of the table. */
const mostDeep = 3

/** The whole answer to a question. The heading of a column asks it. */
const answer = /^(?:yes|no|pass(?:ed)?|fail(?:ed)?|[✓✔✗✘☐☑☒])$/iu

// Keep the printed note in the citation. Its number does not make this heading a reading.
const holdsNumber = (text: string) =>
  /(?:^|\s)[<>≤≥~±+−-]?\d/u.test(text.replace(/\s+note\s+\d+$/iu, ''))
const withoutNumber = (text: string) => text.replace(/\d+/gu, '')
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
  const { body } = grid.look
  const isRow = ({ top, bottom }: Box) =>
    !!body && top + bottom > 2 * body.from && top + bottom < 2 * body.to
  const column = above
    .filter((box) => !isRow(box) && !isColumnCount(grid.look, grid.cell(box)))
    .flatMap((box) => partsOf(grid, box, own) ?? (isFull(box) ? [] : [box]))
  // Beside a wide heading the cell over a column can be empty.
  while (column.length > 1 && !grid.cell(column.at(-1) ?? own)) column.pop()
  const top = column.at(-1)
  if (!top) return none
  const textOf = (box: Box | undefined) => (box && grid.cell(box)?.text) ?? ''
  /** A year is a heading, but no year when a number such as "1813" stands in its row. */
  const isYearHere = (box: Box) =>
    isYear(textOf(box)) &&
    rowOf(grid, box)
      .slice(1)
      .every((other) => !grid.cell(other)?.value || isYear(textOf(other)))
  const isValue = (box: Box | undefined) => !!box && !!grid.cell(box)?.value && !isYearHere(box)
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
  if (isCounted(top)) {
    // "CH | 1 | 2" can come again below as "CH | 36 | 38", over rows of its own.
    const nameOf = (box: Box) => textOf(rowOf(grid, box)[0])
    const isAgain = (box: Box) => nameOf(box) === nameOf(top)
    if (isAgain(own)) return none
    return column.slice(0, -1).some(isAgain)
      ? { ...none, missing: true }
      : { ...none, boxes: [top] }
  }
  /** Words such as "About 1500 sheets" have more ink than the numbers below them. */
  const isPhrase = (box: Box) => {
    const cell = grid.cell(box)
    return !!cell && hasNumber(cell)
  }
  /** A remark such as "@ 5 V" can have more ink than the rows around, and a number stands beside it. */
  const isBesideNumber = (box: Box) =>
    rowOf(grid, box)
      .slice(1)
      .some((one) => one !== box && isValue(one) && !hasLetters(one) && /\d/u.test(textOf(one)))
  const columns = rowOf(grid, top)
  const depth = depthOf(grid, top, columns)
  /** A wide heading stands over the headings of its columns. */
  const isOver = (over: Box | undefined, box: Box | undefined) =>
    !!over && !!box && width(over) > 1.3 * width(box)
  // Numbers can be headings too, in the shade that starts at the top or beside a higher cell.
  let shades = column.length
  while (shaded && shades > 0 && !grid.isShaded(column[shades - 1] ?? own, top)) shades--
  /** The name of a group in the first row, below the name of its column. */
  const isGroupRow = (box: Box) => {
    const over = column[column.indexOf(box) + 1]
    const name = over && !grid.cell(box) ? sectionIn(grid, box) : undefined
    const [first] = (over && rowOf(grid, over)) ?? []
    return !!name && !!first && !!over && !!grid.cell(first) && !!grid.cell(over)
  }
  const isHead = (box: Box) =>
    !isGroupRow(box) &&
    (((box.bottom <= depth || column.indexOf(box) >= shades) &&
      (!isValue(box) || isOver(top, box) || isOver(box, own))) ||
      (!isValue(box) &&
        (shaded
          ? grid.isShaded(box, own) && !grid.isShaded(box, top)
          : isBolder(box) && (box === top || !(isPhrase(box) || isBesideNumber(box))))))
  let from = column.findIndex(isHead)
  const wide = column.findIndex((box) => isOver(box, own))
  if (from > wide + 1 && wide >= 0 && isOver(column[from], own)) {
    // A cell of the table is divided again. The lowest names in it belong to this part.
    const name = column[wide - 1]
    const parts = name && hasLetters(name) ? column.slice(wide - 1, wide + 1) : []
    const boxes = [...parts, ...column.slice(from, from + 1)].toReversed()
    return { ...none, boxes: boxes }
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
    return { ...none, boxes: column.slice(from, to + 1).toReversed() }
  }
  // Where a wide cell parts into columns, a row in thicker letters has their headings.
  const part = wide > 0 ? column[wide - 1] : undefined
  if (part && isBolder(part)) return { ...none, boxes: [part] }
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
  // Nothing marks a first row of words, unless numbers or answers stand below one of them.
  const last = boxes.at(-1) ?? top
  /** "Unit 1 | Unit 2" are names, although they have a number. */
  const isCountedName = (text: string, all: readonly string[]) =>
    /^\p{L}{2}/u.test(text) &&
    all.some((other) => other !== text && withoutNumber(other) === withoutNumber(text))
  const lowest = rowOf(grid, last).map(textOf)
  // A single row has no second reading to confirm the heading. Look across the row too.
  const single =
    column.length === 1 &&
    !below.length &&
    rowOf(grid, own).slice(1).filter(isValue).length >= 2 &&
    columns.every((box) => !isValue(box) && hasLetters(box))
  const isNamed = (box: Box) => {
    const lower = grid.walk(box, 'down', (box.left + box.right) / 2)
    const [name, ...others] = [
      box,
      ...lower.filter((one) => !isColumnCount(grid.look, grid.cell(one))),
    ].map(textOf)
    // A dash or "not measured" can stand in a column of numbers.
    const texts = others.filter((text) => text && !saysNothing(text))
    return (
      !!name &&
      (!holdsNumber(name) || isCountedName(name, lowest)) &&
      // The rows of an earlier page have shown already that these are headings.
      texts.length > (body || single ? 0 : 1) &&
      [/\d/u, answer].some(
        (kind) => texts.filter((text) => kind.test(text)).length > 0.8 * texts.length,
      )
    )
  }
  // The empty cell over the names of the rows marks a first row of words too.
  const [name, ...others] = rowOf(grid, last)
  const isOpen =
    !!name && !grid.cell(name) && others.every((box) => grid.cell(box) && !isValue(box))
  const isData = holdsNumber(textOf(last)) && !isCountedName(textOf(last), lowest)
  if (!isOpen && (isData || !rowOf(grid, last).some(isNamed))) return none
  const row = columns.flatMap((box) => grid.cell(box) ?? [])
  if (row.some(({ words }) => words.length > mostHeading)) return { ...none, missing: true }
  // Names of columns over a cell with a number are headings.
  const texts = row.map(({ text }) => text)
  const plain =
    /\d/u.test(textOf(own)) &&
    row.every(
      ({ value, text }) =>
        isYear(text) || (!value && (!/\d/u.test(text) || isCountedName(text, texts))),
    )
  return { boxes, missing: false, guess: !plain || others.length < 2 }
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
  const lower = grid.walk(top, 'down', (top.left + top.right) / 2)
  const isTall =
    first !== top &&
    ends.length > 0 &&
    least > top.bottom + grid.near &&
    Math.max(...ends) - least <= grid.near &&
    // "Dimensions" beside ten rows of numbers names these rows.
    lower.filter(({ bottom }) => bottom <= least + grid.near).length < mostDeep &&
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
