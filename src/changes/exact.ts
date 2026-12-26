import type { Box } from './places.ts'
import { half, type Planes } from './planes.ts'

/** A place where two pictures of one size differ, while the pixels around it are equal. */
export interface ExactPlace {
  readonly box: Box
  /** The largest difference of a pixel, from 0 to 255. */
  readonly levels: number
}

const side = 8

/**
 * The places that differ when nearly all of the detail is equal to the last bit. No picture that
 * was compressed again or made smaller is like that, so that even one pixel is then a change.
 */
export function exactPlaces(one: Planes, two: Planes): ExactPlace[] | undefined {
  const { width, height } = one
  const across = Math.ceil(width / side)
  const down = Math.ceil(height / side)
  const levels = new Uint8Array(across * down)
  const [low, high] = [new Uint8Array(across * down).fill(255), new Uint8Array(across * down)]
  for (let y = 0, i = 0; y < height; y++)
    for (let x = 0; x < width; x++, i++) {
      const block = (y >> 3) * across + (x >> 3)
      const a = one.data[i] ?? 0
      const by = Math.abs(a - (two.data[i] ?? 0))
      if (by > (levels[block] ?? 0)) levels[block] = by
      if (a < (low[block] ?? 0)) low[block] = a
      if (a > (high[block] ?? 0)) high[block] = a
    }
  const [wide, tall] = [half(width), half(height)]
  for (let y = 0, i = 0; y < tall; y++)
    for (let x = 0; x < wide; x++, i++) {
      const block = (y >> 2) * across + (x >> 2)
      const by = Math.max(
        Math.abs((one.blue[i] ?? 0) - (two.blue[i] ?? 0)),
        Math.abs((one.red[i] ?? 0) - (two.red[i] ?? 0)),
      )
      if (by > (levels[block] ?? 0)) levels[block] = by
    }
  let [detail, equal] = [0, 0]
  for (let i = 0; i < levels.length; i++) {
    if ((high[i] ?? 0) - (low[i] ?? 0) < 16) continue
    detail++
    if (!levels[i]) equal++
  }
  if (detail < 20 || equal < 0.9 * detail) return
  const places: ExactPlace[] = []
  const queue: number[] = []
  for (let start = 0; start < levels.length; start++) {
    if (!levels[start]) continue
    let [left, top, right, bottom, most] = [across, down, 0, 0, 0]
    queue.push(start)
    for (let at = queue.pop(); at !== undefined; at = queue.pop()) {
      const own = levels[at] ?? 0
      if (!own) continue
      levels[at] = 0
      most = Math.max(most, own)
      const x = at % across
      const y = (at - x) / across
      left = Math.min(left, x)
      right = Math.max(right, x)
      top = Math.min(top, y)
      bottom = Math.max(bottom, y)
      for (let j = Math.max(0, y - 2); j <= Math.min(down - 1, y + 2); j++)
        for (let i = Math.max(0, x - 2); i <= Math.min(across - 1, x + 2); i++)
          if (levels[j * across + i]) queue.push(j * across + i)
    }
    const [x, y] = [left * side, top * side]
    const box = [
      x,
      y,
      Math.min(width, (right + 1) * side) - x,
      Math.min(height, (bottom + 1) * side) - y,
    ] as const
    places.push({ box, levels: most })
  }
  return places.sort((a, b) => b.levels - a.levels)
}
