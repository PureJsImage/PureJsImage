import type { Area } from '../engine/types.ts'
import { bottomOf, middleX, middleY, rightOf } from './boxes.ts'
import { type Box, Grid } from './drawn.ts'
import type { Plane } from './rules.ts'
import type { Look } from './table.ts'

/** Difference in brightness between a line and the paper. */
const step = 60

/** How many pixels of a part of a page are darker or lighter than its paper. */
function inksIn({ width, height, data }: Plane, box: Box) {
  const [left, right] = [Math.max(0, Math.floor(box.left)), Math.min(width, Math.ceil(box.right))]
  const [first, last] = [Math.max(0, Math.floor(box.top)), Math.min(height, box.bottom)]
  const counts = new Uint32Array(256)
  let all = 0
  for (let y = first; y < last; y++)
    for (let at = y * width + left; at < y * width + right; at++, all++) {
      const value = data[at] ?? 0
      counts[value] = (counts[value] ?? 0) + 1
    }
  // The color in the middle of all of them.
  let paper = 0
  for (let below = counts[0] ?? 0; below <= all >> 1 && paper < 255; ) below += counts[++paper] ?? 0
  let inks = 0
  for (const [value, count] of counts.entries()) if (Math.abs(value - paper) >= step) inks += count
  return inks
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
  return inksIn(look.plane, inner) >= look.letters
}
