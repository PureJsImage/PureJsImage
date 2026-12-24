import type { Area } from '../engine/types.ts'
import type { Grid } from './paper.ts'

/** Degrees clockwise that make sideways words upright. */
export type Turn = 0 | 90 | 180 | 270

export const uprightSize = ({ width, height }: Grid, turn: Turn): Grid =>
  turn === 90 || turn === 270 ? { width: height, height: width } : { width, height }

/** A rectangle of a page, after the page was turned. */
export function upright({ x, y, width, height }: Area, page: Grid, turn: Turn): Area {
  if (turn === 90) return { x: page.height - y - height, y: x, width: height, height: width }
  if (turn === 180) return { x: page.width - x - width, y: page.height - y - height, width, height }
  if (turn === 270) return { x: y, y: page.width - x - width, width: height, height: width }
  return { x, y, width, height }
}

/** The other way round: `page` is the size before the turn. */
export function turnedBack(area: Area, page: Grid, turn: Turn): Area {
  const other: Turn = turn === 90 ? 270 : turn === 270 ? 90 : turn
  return upright(area, uprightSize(page, turn), other)
}

/** Turn pixels of three bytes. */
export function turnPixels(
  { width, height, data }: Grid & { readonly data: Uint8Array },
  turn: Turn,
): Grid & { readonly data: Uint8Array } {
  if (!turn) return { width, height, data }
  const size = uprightSize({ width, height }, turn)
  const result = new Uint8Array(data.length)
  // Where the first pixel goes, and how far apart its neighbors to the right and below land.
  const first =
    turn === 90 ? size.width - 1 : turn === 180 ? width * height - 1 : width * height - size.width
  const right = turn === 90 ? size.width : turn === 180 ? -1 : -size.width
  const down = turn === 90 ? -1 : turn === 180 ? -width : 1
  for (let y = 0, from = 0; y < height; y++)
    for (let x = 0, to = 3 * (first + y * down); x < width; x++, from += 3, to += 3 * right) {
      result[to] = data[from] ?? 0
      result[to + 1] = data[from + 1] ?? 0
      result[to + 2] = data[from + 2] ?? 0
    }
  return { ...size, data: result }
}
