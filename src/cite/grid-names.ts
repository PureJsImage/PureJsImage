import { bottomOf } from './boxes.ts'
import { type Cell, hasNumber, numberOf } from './cells.ts'
import { type Box, columnOf, type Grid, middleOf, rowOf } from './drawn.ts'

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
    grid
      .walk(box, 'up', (box.left + box.right) / 2)
      .filter(
        (one) => middleOf(one) < lowest && one.right - one.left < 1.5 * (box.right - box.left),
      )
      .map((one) => textIn(grid, one).toLowerCase())
      .toReversed()
      .join(' ')
      .trim(),
  )
  const size = texts.indexOf(texts[0] ?? '', 1)
  if (!texts[0] || size < 2 || row.length % size) return all
  if (!texts.every((text, i) => text === texts[i % size])) return all
  const from = at - (at % size)
  return { from, to: from + size }
}

/** The first cell of a row when all others are empty. It names the rows below it. */
export function sectionIn(grid: Grid, box: Box): Box | undefined {
  const row = rowOf(grid, box)
  const [name, ...others] = row
  return name && others.length && grid.cell(name) && !others.some((one) => grid.cell(one))
    ? name
    : undefined
}

/** The cells of a column in the rows around a cell that have the same name above them. */
function sectionAround(grid: Grid, own: Box, heads: readonly Box[]): readonly Box[] {
  const column = rowsOf(grid, own, heads)
  const at = column.indexOf(own)
  const isBorder = (box: Box) => box !== own && !!sectionIn(grid, box)
  const from = column.slice(0, at).findLastIndex(isBorder) + 1
  const to = column.findIndex((box, i) => i > at && isBorder(box))
  return column.slice(from, to < 0 ? column.length : to)
}

/** Rows on each side of a cell that show whether the numbers go on from one row to the next. */
const nearRows = 6

/** Whether the numbers of all cells grow from left to right and from each row to the next one. */
export function goesOnBelow(grid: Grid, own: Box, heads: readonly Box[]) {
  const column = rowsOf(grid, own, heads)
  const at = column.indexOf(own)
  const rows = column
    .slice(Math.max(0, at - nearRows), at + nearRows + 1)
    .map((box) => rowOf(grid, box).flatMap((one) => grid.cell(one) ?? []))
  const all = rows.flat()
  const cells = all.filter(({ value }) => value)
  if (rows.filter((row) => row.length > 2).length < 3 || cells.length < 0.9 * all.length)
    return false
  const numbers = cells.map(({ text }) => numberOf(text))
  const steps = numbers.slice(1).map((value, i) => value - (numbers[i] ?? value))
  // One number can be read wrong, which breaks two steps.
  return steps.filter((step) => step > 0).length >= Math.max(steps.length - 2, 0.9 * steps.length)
}

/**
 * The name right before a value in a table with several pairs beside each other, such as
 * "Voltage | 230 V | Weight | 4.4 kg". `at` is the place of the value in its row. It is not sure when
 * the columns have other headings, as in "Part | Price | Tool | Cost".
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
  if (!grid.cell(first) && names.length === 1 && isWords(rest.map((box) => grid.cell(box))[0])) {
    // The name of a group can stand in its first row only.
    const group = grid.walk(first, 'up', x).find((box) => grid.cell(box))
    if (group && !heads.some((head) => middleOf(head) < group.bottom)) names.unshift(group)
  }
  const isTall = (box: Box) => box.bottom - box.top > own.bottom - own.top + grid.near
  let same = names.reduce(
    (rows, name) => rowsWith(grid, name, rows, heads),
    sectionAround(grid, own, heads),
  )
  // Numbers below the same wide heading as the value stand beside it and name nothing.
  const wide = heads.find((head) => head.right - head.left > own.right - own.left + grid.near)
  const isBeside = (box: Box) => !!wide && box.left > wide.left - grid.near
  // The words of "50 | 32 | Keyboard" name the row, and not its number.
  const hasLetters = (box: Box) => /^\P{N}*\p{L}{2}/u.test(textIn(grid, box))
  const words = names.some(hasLetters) ? -1 : rest.findIndex(hasLetters)
  let last = first
  for (const [i, box] of rest.entries()) {
    const cell = grid.cell(box)
    if (!cell) continue
    if (!/\p{L}/u.test(cell.text) && isBeside(box)) break
    const fewer = rowsWith(grid, box, same, heads)
    // "7.0 | 20 Hz" and "7.0 | 30 Hz" need both cells, and so does a name of several rows.
    const isKey = same.length > 1 && fewer.length < same.length && cell.words.length <= mostWords
    if (i > words && !isTall(last) && !isWords(cell) && !isKey) break
    names.push(box)
    same = fewer
    last = box
  }
  return names
}

/** Those of some rows that have the same text in a column. */
function rowsWith(grid: Grid, box: Box, rows: readonly Box[], heads: readonly Box[]) {
  const text = textIn(grid, box)
  const alike = rowsOf(grid, box, heads).filter((one) => textIn(grid, one) === text)
  return rows.filter((row) =>
    alike.some(({ top, bottom }) => middleOf(row) > top && middleOf(row) < bottom),
  )
}

/** Whether another row around a cell has all of its names too. */
export function hasTwin(grid: Grid, own: Box, names: readonly Box[], heads: readonly Box[]) {
  const same = names.reduce(
    (rows, name) => rowsWith(grid, name, rows, heads),
    sectionAround(grid, own, heads),
  )
  return names.length > 0 && same.some((row) => row !== own && !!grid.cell(row))
}

/** Whether a cell behind the names of a row can be a further name: a code that some rows lack. */
export function mayName(
  grid: Grid,
  names: readonly Box[],
  before: readonly Box[],
  heads: readonly Box[],
) {
  const last = names.at(-1)
  const next = last && before.toReversed().find((box) => box.left > last.right - grid.near)
  const text = next && textIn(grid, next)
  return !!next && /^\p{L}/u.test(text ?? '') && codesIn(grid, rowsOf(grid, next, heads)) >= 0.5
}

/**
 * The part of a column with a short code of its own for each row, such as "A-101". A column that
 * counts the rows is one too.
 */
function codesIn(grid: Grid, column: readonly Box[]) {
  const cells = column.flatMap((box) => grid.cell(box) ?? [])
  if (cells.length < 2 || new Set(cells.map(({ text }) => text)).size < 0.9 * cells.length) return 0
  const steps = cells.slice(1).map(({ text }, i) => numberOf(text) - numberOf(cells[i]?.text ?? ''))
  if (cells.length > 2 && steps.every((step) => step === 1)) return 1
  const codes = cells.filter(
    ({ value, text, words }) => !value && /^\p{L}/u.test(text) && words.length < 4,
  )
  return codes.length / cells.length
}
