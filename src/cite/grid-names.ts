import { bottomOf } from './boxes.ts'
import { type Cell, numberOf } from './cells.ts'
import { type Box, columnOf, type Grid, middleOf, rowOf } from './drawn.ts'

/** Names and values are short. A cell with more words describes something. */
const mostWords = 8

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
  const [head] = heads.toReversed()
  const all = { from: 0, to: row.length }
  if (!head || row.length < 4) return all
  const over = rowOf(grid, head)
  const x = (box: Box) => (box.left + box.right) / 2
  const texts = row.map((box) => {
    const found = over.find(({ left, right }) => x(box) > left && x(box) < right)
    return found ? textIn(grid, found).toLowerCase() : ''
  })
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

/** The cells on the left that name the row of a cell, from the group to the row itself. */
export function labelsOf(
  grid: Grid,
  own: Box,
  before: readonly Box[],
  heads: readonly Box[],
): readonly Box[] {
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
  const highest = grid.walk(first, 'up', x).at(-1)
  const column = rowsOf(grid, first, heads).filter((box) => box !== highest)
  const isTall = (box: Box) => {
    const row = grid.at(box.right + grid.near, box.top + grid.near)
    return !!row && row.top < box.top + grid.near && row.bottom < box.bottom - grid.near
  }
  const under = grid.next(first, 'down', x)
  const beside = under && grid.next(under, 'right', middleOf(under))
  // The name of a group can stand in its first row only, with empty cells below it.
  const isFirst =
    !!under &&
    !grid.cell(under) &&
    !!beside &&
    beside.left < own.left - grid.near &&
    /\p{L}{2}/u.test(textIn(grid, beside))
  const groups = isFirst || column.some(isTall)
  let last = first
  if (!grid.cell(first) && names.length === 1) {
    // The name of a group can stand in its first row only.
    const above = grid.walk(first, 'up', x).slice(0, -1)
    const group = above.find((box) => grid.cell(box))
    // A second value of the row above has no name of its own either.
    const next = grid.next(own, 'up', (own.left + own.right) / 2)
    const goesOn = group && next && !heads.includes(next) && middleOf(next) > group.top
    if (group && (rest.some((box) => grid.cell(box)) || (goesOn && middleOf(next) < group.bottom)))
      names.unshift(group)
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
  return [...names, ...furtherOf(grid, own, names, rest, heads)]
}

/**
 * Cells behind the first name that name the row too: codes such as a model number, and the next cell
 * when the same first name stands in other rows, as in "7.0 | 20 Hz" and "7.0 | 30 Hz".
 */
function furtherOf(
  grid: Grid,
  own: Box,
  names: readonly Box[],
  rest: readonly Box[],
  heads: readonly Box[],
): readonly Box[] {
  const last = names.at(-1)
  if (!last || !names.some((name) => grid.cell(name))) return []
  const found: Box[] = []
  let same = names.reduce(
    (rows, name) => rowsWith(grid, name, rows, heads),
    sectionAround(grid, own, heads),
  )
  for (const box of rest) {
    if (box.left < last.right - grid.near || names.length + found.length > 3) continue
    const { text = '', words = [] } = grid.cell(box) ?? {}
    if (!/[\p{L}\d]/u.test(text)) continue
    const fewer = rowsWith(grid, box, same, heads)
    const isKey = same.length > 1 && fewer.length < same.length && words.length <= mostWords
    const column = rowsOf(grid, box, heads)
    if (!isKey && !holdsValues(grid, own, box, column) && codesIn(grid, column) < 0.8) break
    same = fewer
    found.push(box)
  }
  return found
}

/** Those of some rows that have the same text in a column. */
function rowsWith(grid: Grid, box: Box, rows: readonly Box[], heads: readonly Box[]) {
  const text = textIn(grid, box)
  const alike = rowsOf(grid, box, heads).filter((one) => textIn(grid, one) === text)
  return rows.filter((row) =>
    alike.some(({ top, bottom }) => middleOf(row) > top && middleOf(row) < bottom),
  )
}

/**
 * Whether cells beside the first names stand for several of them, and the values have their height.
 * Then a value belongs to such a cell, as in "710 | 745 | 780" beside "704-787".
 */
function holdsValues(grid: Grid, own: Box, box: Box, column: readonly Box[]) {
  const isAlike = (a: Box, b: Box) =>
    Math.abs(a.top - b.top) < grid.near && Math.abs(a.bottom - b.bottom) < grid.near
  const wide = column.filter((one) => {
    const name = grid.next(one, 'left', one.top + grid.near)
    const value = grid.at((own.left + own.right) / 2, middleOf(one))
    return !!name && !!value && isAlike(value, one) && name.bottom < one.bottom - grid.near
  })
  const values = column.map((one) => grid.at((own.left + own.right) / 2, middleOf(one)))
  const isBound = values.every((value, i) => {
    const one = column[i]
    return !value || !one || isAlike(value, one)
  })
  return grid.cell(box) !== undefined && isBound && wide.length > 1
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
