import { bottomOf } from './boxes.ts'
import type { Cell } from './cells.ts'
import { type Box, columnOf, type Grid, middleOf, rowOf } from './drawn.ts'

/**
 * The name right before a value in a table with several pairs beside each other, such as
 * "Voltage | 230 V | Weight | 4.4 kg". `at` is the place of the value in its row. It is not sure when
 * the columns have other headings, as in "Part | Price | Tool | Cost".
 */
export function pairsOf(grid: Grid, row: readonly Box[], at: number, heads: readonly Box[]) {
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
export function labelsOf(grid: Grid, own: Box, before: readonly Box[]): readonly Box[] {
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
