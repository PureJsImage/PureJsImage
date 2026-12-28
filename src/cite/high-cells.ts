import type { Area } from '../engine/types.ts'
import { middleX, middleY, rightOf, shared, spanOf } from './boxes.ts'
import { type Cell, nameIn, sameLine } from './cells.ts'
import { keyOf } from './name-ties.ts'
import type { Look, TableParts } from './table.ts'
import { boxOf } from './zone.ts'

/** Rows on each side of a value that are looked at. */
const mostRows = 12

/** A value that holds for several rows and stands in the middle of them. */
export interface High {
  readonly cell: Cell
  /** The names of its rows. */
  readonly rows: readonly string[]
  /** The same with their places. */
  readonly names: readonly Cell[]
  /** The page shows it. Otherwise the other rows can also be without a value. */
  readonly sure: boolean
}

/** What a table looks like around a row and a column. */
interface Crossing {
  /** The names of the row, from the group to the row itself. */
  readonly label: readonly Cell[]
  /** A place in the column. */
  readonly column: Area
  readonly cells: readonly Cell[]
  readonly tableOf: (cell: Cell) => TableParts | undefined
}

/** The value of a column that holds for a row and for others around it. */
export function highCell(look: Look, crossing: Crossing): High | undefined {
  const { label, column, cells } = crossing
  const name = label.at(-1)
  if (!name) return
  const isBelow = (cell: Cell, other: Area) => shared(spanOf(cell), spanOf(other)) > 0
  const y = middleY(name)
  const values = cells
    .filter((cell) => isBelow(cell, column))
    .sort((a, b) => Math.abs(middleY(a) - y) - Math.abs(middleY(b) - y))
    .slice(0, 3)
    .filter((cell) => cell.value)
  const names = cells
    .filter((cell) => isBelow(cell, name) && Math.abs(cell.x - name.x) < 3 * look.letters)
    .sort((a, b) => a.y - b.y)
  for (const value of values) {
    const found = drawnAround(look, crossing, value, names) ?? inGroup(look, crossing, value, names)
    if (found) return found
  }
  return
}

/** Whether lines between rows stop between a name and a value, which then holds for all of them. */
export function isParted({ rules, letters }: Look, value: Area, name: Area) {
  const { top, bottom } = boxOf(rules, value)
  if (!top || !bottom) return
  const [x, left] = [middleX(value), rightOf(name)]
  const parted = rules.across.some(
    ({ at, from, to }) =>
      at > top.at + 0.3 * letters &&
      at < bottom.at - 0.3 * letters &&
      (from > x || to < x) &&
      shared({ from, to }, { from: Math.min(left, x), to: Math.max(left, x) }) > 2 * letters,
  )
  return parted ? { top: top.at, bottom: bottom.at } : undefined
}

/** Lines between the rows end before the column of a value that holds for all of them. */
function drawnAround(
  look: Look,
  { label, cells, column }: Crossing,
  value: Cell,
  names: readonly Cell[],
): High | undefined {
  const name = label.at(-1)
  const sides = name && isParted(look, value, name)
  if (!sides) return
  const isIn = (cell: Area) => middleY(cell) > sides.top && middleY(cell) < sides.bottom
  const others = cells.filter((cell) => isIn(cell) && shared(spanOf(cell), spanOf(column)) > 0)
  if (!isIn(name) || others.some((cell) => cell !== value)) return
  const inside = names.filter(isIn)
  return { cell: value, rows: inside.map(nameIn), names: inside, sure: true }
}

/** Whether two cells stand at one height, up to a part of a letter. */
export const levelIn = (letters: number) => (a: Area, b: Area) =>
  Math.abs(middleY(a) - middleY(b)) < 0.35 * letters

/** The name of a group stands in the middle of its rows, and so does the value for all of them. */
function inGroup(
  { letters }: Look,
  { label, cells, column, tableOf }: Crossing,
  value: Cell,
  names: readonly Cell[],
): High | undefined {
  const [group, inner] = [label[0], label.at(-1)]
  if (!group || !inner || label.length < 2) return
  const isLevel = levelIn(letters)
  const groupOf = (cell: Cell | undefined) => {
    const [first] = (cell && tableOf(cell)?.label) ?? []
    return first && keyOf([first])
  }
  const own = keyOf([group])
  if (!isLevel(group, value) || groupOf(value) !== own) return
  const isColumn = (cell: Cell) => shared(spanOf(cell), spanOf(column)) > 0
  // Another row of the group has its own value, wherever its name stands.
  if (cells.some((cell) => cell !== value && cell.value && isColumn(cell) && groupOf(cell) === own))
    return
  const isOwn = (name: Cell) =>
    groupOf(
      cells.find(
        (cell) => cell.value && cell.x > rightOf(name) && sameLine(cell, name) && !isColumn(cell),
      ),
    ) === own
  const at = names.findIndex((name) => sameLine(name, inner))
  if (at < 0) return
  let [first, last] = [at, at]
  while (first > 0 && at - first < mostRows && isOwn(names[first - 1] ?? inner)) first--
  while (last < names.length - 1 && last - at < mostRows && isOwn(names[last + 1] ?? inner)) last++
  const rows = names.slice(first, last + 1)
  const isIn = (cell: Cell) => rows.some((row) => sameLine(row, cell))
  if (rows.length < 2 || cells.some((cell) => cell !== value && isColumn(cell) && isIn(cell)))
    return
  // Between two rows it can only belong to both. One such value shows how the column is made.
  const isFree = (cell: Cell) =>
    cell.value && tableOf(cell)?.label.length === 1 && !names.some((name) => isLevel(name, cell))
  const sure = cells.some((cell) => isColumn(cell) && isFree(cell))
  return { cell: value, rows: rows.map(nameIn), names: rows, sure }
}
