import type { Area } from '../engine/types.ts'
import { bottomOf, median, middleX, middleY, rightOf } from './boxes.ts'
import type { Placed } from './direction.ts'
import { type Box, Grid } from './drawn.ts'
import type { Plane } from './rules.ts'
import type { Look } from './table.ts'

/** Difference in brightness between a line and the paper. */
const step = 60

/** The brightness of the paper in a part of a page, and how far each pixel is from it. */
function inksIn({ width, height, data }: Plane, box: Box) {
  const [left, right] = [Math.max(0, Math.floor(box.left)), Math.min(width, Math.ceil(box.right))]
  const rows: Uint8Array[] = []
  for (let y = Math.max(0, Math.floor(box.top)); y < Math.min(height, box.bottom); y++)
    rows.push(data.subarray(y * width + left, y * width + right))
  const paper = median(rows.flatMap((row) => [...row])) ?? 255
  return rows.map((row) => Array.from(row, (value) => Math.abs(value - paper)))
}

/** Whether a line runs through the middle of all words, from the first letter to the last one. */
export function isStruck(plane: Plane, words: readonly Placed[]) {
  const letters = words.filter(({ text }) => /[\p{L}\d]/u.test(text))
  return (
    letters.length > 0 &&
    letters.every(({ x, y, width, height }) => {
      const rows = inksIn(plane, { left: x, right: x + width, top: y, bottom: y + height })
      const middle = rows.slice(Math.floor(0.3 * rows.length), Math.ceil(0.75 * rows.length))
      return (
        width >= height &&
        middle.some((row) => row.filter((ink) => ink >= step).length >= 0.97 * row.length)
      )
    })
  )
}

/** Whether something is drawn in a cell without words, such as a check mark. */
export function isDrawn(look: Look, cell: Area) {
  const grid = Grid.of(look)
  const box = grid.at(middleX(cell), middleY(cell))
  // Several rows can stand between two lines. Then only the place itself is looked at.
  const isCell = box && box.bottom - box.top < 12 * look.letters && !grid.cell(box)
  const inner = isCell
    ? { left: box.left + 4, right: box.right - 4, top: box.top + 4, bottom: box.bottom - 4 }
    : { left: cell.x, right: rightOf(cell), top: cell.y, bottom: bottomOf(cell) }
  const inks = inksIn(look.plane, inner).flat()
  return inks.filter((ink) => ink >= step).length >= look.letters
}
