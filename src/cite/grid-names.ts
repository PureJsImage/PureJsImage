import { type Cell, hasNumber, isCode, numberOf } from './cells.ts'
import { isReading } from './column-kinds.ts'
import { type Box, columnOf, type Grid, middleOf, rowOf } from './drawn.ts'
import { isDrawn } from './ink.ts'
import { remembered } from './once.ts'

/** Names and values are short. A cell with more words describes something. */
const mostWords = 8
/** A cell with more words is a text about the row. */
const mostName = 14

/** Cells of a column without its headings. */
const rowsOf = (grid: Grid, box: Box, heads: readonly Box[]) =>
  columnOf(grid, box).filter(
    (one) => !heads.some((head) => middleOf(head) > one.top && middleOf(head) < one.bottom),
  )

const textIn = (grid: Grid, box: Box) => grid.cell(box)?.text ?? ''

const headings = remembered<Box, string>()

/**
 * The cells of a row that belong to a place when the same headings come again, as in
 * "Channel | Frequency | Channel | Frequency". Then the table has several halves beside each other.
 */
export function halfOf(grid: Grid, row: readonly Box[], at: number, heads: readonly Box[]) {
  const all = { from: 0, to: row.length }
  if (!heads.length || row.length < 4) return all
  const lowest = Math.max(...heads.map(({ bottom }) => bottom))
  // A line through the shade behind the letters can part one heading in some of the columns.
  const texts = row.map((box) =>
    headings(box, lowest, () =>
      grid
        .walk(box, 'up', (box.left + box.right) / 2)
        .filter(
          (one) => middleOf(one) < lowest && one.right - one.left < 1.5 * (box.right - box.left),
        )
        .map((one) => textIn(grid, one).toLowerCase())
        .toReversed()
        .join(' ')
        .trim(),
    ),
  )
  const size = texts.indexOf(texts[0] ?? '', 1)
  if (!texts[0] || size < 2 || row.length % size) return all
  if (!texts.every((text, i) => text === texts[i % size])) return all
  const from = at - (at % size)
  return { from, to: from + size }
}

const sections = remembered<Box, Box | undefined>()

/** The first cell of a row when all others are empty. It names the rows below it. */
export const sectionIn = (grid: Grid, box: Box): Box | undefined =>
  sections(box, '', () => {
    const [name, ...others] = rowOf(grid, box)
    return name && others.length && grid.cell(name) && !others.some((one) => grid.cell(one))
      ? name
      : undefined
  })

/** The cells of a column in the rows around a cell that have the same name above them. */
function sectionAround(grid: Grid, own: Box, heads: readonly Box[]): readonly Box[] {
  const column = rowsOf(grid, own, heads)
  const at = column.indexOf(own)
  // The name of a group can have one cell over the whole table.
  const isWide = (box: Box) => box.right - box.left > 1.5 * (own.right - own.left)
  const isBorder = (box: Box) =>
    box !== own && (!!sectionIn(grid, box) || (isWide(box) && rowOf(grid, box).length === 1))
  const from = column.slice(0, at).findLastIndex(isBorder) + 1
  const to = column.findIndex((box, i) => i > at && isBorder(box))
  return column.slice(from, to < 0 ? column.length : to)
}

/** Rows on each side of a cell that show whether the numbers go on from one row to the next. */
const nearRows = 6

const rowNumbers = remembered<
  Box,
  { readonly count: number; readonly numbers: readonly number[] }
>()

/** Whether the numbers of all cells grow from left to right and from each row to the next one. */
export function goesOnBelow(grid: Grid, own: Box, heads: readonly Box[]) {
  const column = rowsOf(grid, own, heads)
  const at = column.indexOf(own)
  const near = column.slice(Math.max(0, at - nearRows), at + nearRows + 1).map((box) =>
    rowNumbers(box, '', () => {
      const cells = rowOf(grid, box).flatMap((one) => grid.cell(one) ?? [])
      const values = cells.filter(({ value }) => value)
      return { count: cells.length, numbers: values.map(({ text }) => numberOf(text)) }
    }),
  )
  const numbers = near.flatMap((row) => row.numbers)
  const count = near.reduce((sum, row) => sum + row.count, 0)
  if (near.filter((row) => row.count > 2).length < 3 || numbers.length < 0.9 * count) return false
  const steps = numbers.slice(1).map((value, i) => value - (numbers[i] ?? value))
  // One number can be read wrong, which breaks two steps.
  return steps.filter((step) => step > 0).length >= Math.max(steps.length - 2, 0.9 * steps.length)
}

/**
 * The name right before a value in a table with several pairs beside each other, such as
 * "Voltage | 230 V | Weight | 4.4 kg". `at` is the place of the value in its row. Columns
 * with other headings, as in "Part | Price | Tool | Cost", are no pairs.
 */
export function pairsOf(grid: Grid, row: readonly Box[], at: number, heads: readonly Box[]) {
  const name = row[at - 1]
  if (!name) return
  const textsOf = (box: Box) => rowsOf(grid, box, heads).flatMap((one) => grid.cell(one) ?? [])
  const isWords = (cells: readonly Cell[]) => {
    const texts = cells.filter(
      ({ value: number, text, words }) =>
        !number && /\p{L}/u.test(text) && words.length <= mostWords,
    )
    const different = new Set(texts.map(({ text }) => text)).size
    return texts.length > 1 && texts.length >= 0.8 * cells.length && different >= 0.7 * cells.length
  }
  const isNumbers = (cells: readonly Cell[]) =>
    cells.filter(
      ({ value, text, words }) => value || (/\d/u.test(text) && words.length <= mostWords),
    ).length >=
    0.6 * cells.length
  const before = at > 2
  const [first, value] = before ? [row[at - 3], row[at - 2]] : [row[at + 1], row[at + 2]]
  if (!first || !value) return
  if (!isWords(textsOf(name)) || !isWords(textsOf(first)) || !isNumbers(textsOf(value))) return
  // With headings the same ones come again, as in "Name | Price | Name | Price".
  if (!heads.length) return name
  const over = textOver(grid, heads, name)
  return over && over === textOver(grid, heads, first) ? name : undefined
}

/** The text of the lowest heading over a cell of the table. */
function textOver(grid: Grid, heads: readonly Box[], box: Box) {
  const [head] = heads.toReversed()
  const x = (box.left + box.right) / 2
  const found = head && rowOf(grid, head).find(({ left, right }) => x > left && x < right)
  return found && grid.cell(found)?.text
}

/** Whether a cell is a name or a description, and no measured value. */
const isWords = (cell: Cell | undefined) =>
  !!cell &&
  !cell.value &&
  /[\p{L}\d]/u.test(cell.text) &&
  cell.words.length <= mostName &&
  !hasNumber(cell)

/** The cells on the left that name the row of a cell, from the group to the row itself. */
export function labelsOf(
  grid: Grid,
  own: Box,
  before: readonly Box[],
  heads: readonly Box[],
): readonly Box[] {
  const [first, ...rest] = before.toReversed()
  if (!first) return []
  const x = (first.left + first.right) / 2
  // A cell over several rows has the names of all of them.
  const names: Box[] = [first]
  for (let y = first.bottom + 3; y < own.bottom - 3 && names.length < 12; ) {
    const box = grid.at(x, y)
    if (!box) break
    names.push(box)
    y = box.bottom + 3
  }
  for (let y = first.top - 3; y > own.top + 3 && names.length < 12; ) {
    const box = grid.at(x, y)
    if (!box) break
    names.unshift(box)
    y = box.top - 3
  }
  const isTall = (box: Box) => box.bottom - box.top > own.bottom - own.top + grid.near
  const section = sectionAround(grid, own, heads)
  let same = names.reduce((rows, name) => rowsWith(grid, name, rows, heads), section)
  const followEachOther = ([first, ...others]: readonly Box[]) => {
    const at = first ? section.indexOf(first) : -1
    return others.every((box, i) => section[at + i + 1] === box)
  }
  // Numbers below the same wide heading as the value stand beside it and name nothing.
  const wide = heads.find((head) => head.right - head.left > own.right - own.left + grid.near)
  const kindOver = (box: Box) => textOver(grid, heads, box)?.replace(/\d+/gu, '').trim()
  const kind = kindOver(own)
  // So do those below "Unit 1" and "Unit 2", or below the same heading, unless words stand between
  // them: those name the second half of a table.
  const isBeside = (box: Box) =>
    (!!wide && box.left > wide.left - grid.near) ||
    (!!kind &&
      /\p{L}/u.test(kind) &&
      kindOver(box) === kind &&
      rest.slice(rest.indexOf(box) + 1).every((one) => !/\p{L}{2}/u.test(textIn(grid, one))))
  // The words of "50 | 32 | Keyboard" name the row, and not its number.
  const hasLetters = (box: Box) =>
    /^\P{N}*\p{L}{2}|^\d[\d.,]* ?(?:to|[-–]) ?[\d.,]+$/u.test(textIn(grid, box))
  const words = /\p{L}{2}/u.test(textIn(grid, first)) ? -1 : rest.findIndex(hasLetters)
  let last = first
  for (const [i, box] of rest.entries()) {
    const cell = grid.cell(box)
    if (!cell || !/[\p{L}\d]/u.test(cell.text)) continue
    if (!/\p{L}/u.test(cell.text) && isBeside(box)) break
    // Readings make repeated names unique too, and stay values.
    if (i > words && cell.value && isReading(textOver(grid, heads, box) ?? '')) break
    const fewer = rowsWith(grid, box, same, heads)
    // "7.0 | 20 Hz" and "7.0 | 30 Hz" need both cells, and so does a name of several rows. A plain
    // number does that only for rows that follow each other. Others are rows of several groups.
    const isKey =
      same.length > 1 &&
      fewer.length < same.length &&
      cell.words.length <= mostWords &&
      (/\p{L}/u.test(cell.text) || followEachOther(same))
    // The name of a group needs the next cell, unless the names say already which row it is.
    const isOpen = isTall(last) && same.length > 1
    if (i > words && !isOpen && !isWords(cell) && !isKey && !isCode(cell)) break
    names.push(box)
    same = fewer
    last = box
  }
  return names
}

const groupNames = remembered<Box, boolean>()

/** A cell without the lines around it. */
const insideOf = ({ left, right, top, bottom }: Box) => ({
  x: left + 4,
  y: top + 4,
  width: Math.max(0, right - left - 8),
  height: Math.max(0, bottom - top - 8),
})

/**
 * The names of the groups of a row whose first cells are empty, when each column gives a name once, at
 * the first row of its group. `isOpen` says that a cell has no name above it either.
 */
export function namesAbove(
  grid: Grid,
  own: Box,
  before: readonly Box[],
  heads: readonly Box[],
): { readonly names: readonly Box[]; readonly isOpen: boolean } {
  const cells = before.toReversed()
  const empty = cells.slice(
    0,
    Math.max(
      0,
      cells.findIndex((box) => grid.cell(box)),
    ),
  )
  const inner = cells[empty.length]
  const top = Math.max(0, ...heads.map(({ bottom }) => bottom - grid.near))
  const from = empty.length ? (sectionAround(grid, own, heads)[0]?.top ?? 0) : 0
  const names: Box[] = []
  let isOpen = false
  const isInside = (one: Box, { left, right }: Box) =>
    one.left > left - grid.near && one.right < right + grid.near
  /** Where the lowest name on the left stands. */
  let start = 0
  for (const box of empty) {
    const column = rowsOf(grid, box, heads).filter((one) => one.top >= top)
    // A sign or a picture is no empty cell.
    if (isDrawn(grid.look, insideOf(box))) break
    if (!column[0] || !groupNames(column[0], '', () => areGroups(grid, column))) continue
    const name = column.slice(0, column.indexOf(box)).findLast((one) => grid.cell(one))
    // The border of a picture parts the cell that it stands in.
    if (name && empty.some((one) => isInside(one, name) && isDrawn(grid.look, insideOf(one)))) break
    // The first row of the group has its own name beside it.
    const beside = name && inner && grid.at((inner.left + inner.right) / 2, middleOf(name))
    const first = beside && grid.cell(beside)
    if (name && (!first || first.text === textIn(grid, name))) break
    if (!name || middleOf(name) < from) isOpen = true
    // A group that begins on the left has no name here.
    else if (name.bottom > start) {
      names.push(name)
      start = name.top
    }
  }
  return { names, isOpen }
}

/**
 * Whether the cells of a column have the names of groups. A name that comes again in the next row shows
 * that an empty cell has none.
 */
function areGroups(grid: Grid, column: readonly Box[]) {
  const texts = column.map((box) => textIn(grid, box))
  const named = column.flatMap((box) => grid.cell(box) ?? [])
  return (
    named.length > 0 &&
    texts.every((text, i) => !text || text !== texts[i - 1]) &&
    named.every(
      ({ value, text, words }) =>
        !value && /\p{L}/u.test(text) && !/[.:;]$/u.test(text) && words.length <= mostWords,
    )
  )
}

/** Those of some rows that have the same text in a column. */
function rowsWith(grid: Grid, box: Box, rows: readonly Box[], heads: readonly Box[]) {
  const text = textIn(grid, box)
  const alike = rowsOf(grid, box, heads).filter((one) => textIn(grid, one) === text)
  return rows.filter((row) =>
    alike.some(({ top, bottom }) => middleOf(row) > top && middleOf(row) < bottom),
  )
}
