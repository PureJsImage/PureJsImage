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
  const wide = half(width)
  const view = (plane: Uint8Array) => new DataView(plane.buffer, plane.byteOffset, plane.byteLength)
  const a = view(one.data)
  const b = view(two.data)
  const blue = view(one.blue)
  const otherBlue = view(two.blue)
  const red = view(one.red)
  const otherRed = view(two.red)
  let [detail, equal] = [0, 0]
  for (let top = 0, block = 0; top < height; top += side) {
    const bottom = Math.min(top + side, height)
    for (let left = 0; left < width; left += side, block++) {
      const right = Math.min(left + side, width)
      let low = 255
      let high = 0
      let most = 0
      for (let y = top; y < bottom; y++) {
        const at = y * width + left
        const end = y * width + right
        // A flat, unchanged strip contributes just one brightness.
        if (end - at === side && end <= b.byteLength) {
          const light = a.getUint8(at)
          const flat = light * 0x01010101
          if (
            a.getUint32(at) === flat &&
            a.getUint32(at + 4) === flat &&
            b.getUint32(at) === flat &&
            b.getUint32(at + 4) === flat
          ) {
            low = Math.min(low, light)
            high = Math.max(high, light)
            continue
          }
        }
        for (let i = at; i < end; i++) {
          const light = a.getUint8(i)
          most = Math.max(most, Math.abs(light - (two.data[i] ?? 0)))
          low = Math.min(low, light)
          high = Math.max(high, light)
        }
      }
      for (let y = top / 2; y < half(bottom); y++) {
        const end = y * wide + half(right)
        const at = y * wide + left / 2
        if (
          end - at === 4 &&
          end <= otherBlue.byteLength &&
          blue.getUint32(at) === otherBlue.getUint32(at) &&
          red.getUint32(at) === otherRed.getUint32(at)
        )
          continue
        for (let i = at; i < end; i++) {
          most = Math.max(
            most,
            Math.abs((one.blue[i] ?? 0) - (two.blue[i] ?? 0)),
            Math.abs((one.red[i] ?? 0) - (two.red[i] ?? 0)),
          )
        }
      }
      levels[block] = most
      if (high - low < 16) continue
      detail++
      if (!most) equal++
    }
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
