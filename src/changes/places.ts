import { type Cells, cellSide } from './cells.ts'
import type { Planes } from './planes.ts'

/** Left, top, width and height. */
export type Box = readonly [number, number, number, number]

/** True when two places touch, or lie closer than `room`. */
export const meets = (a: Box, b: Box, room: number) =>
  a[0] < b[0] + b[2] + room &&
  b[0] < a[0] + a[2] + room &&
  a[1] < b[1] + b[3] + room &&
  b[1] < a[1] + a[3] + room

/** A connected place where the pictures differ. */
export interface Place {
  /** In pixels of the grid. */
  readonly box: Box
  /** The strongest difference, where 1 is usual for this kind of place. */
  readonly peak: number
  /** Number of cells with a clear difference. */
  readonly cells: number
  /** From 0 to 1: how little the two pictures have in common here, also after a small move. */
  readonly unlike: number
  readonly color: boolean
  /** The largest difference as a level from 0 to 255. */
  readonly levels: number
}

/** Compression, scaling and sharpening leave more where the picture has strong edges. */
const usual = (light: number, contrast: number) => light / (3 + 0.05 * contrast)
const usualColor = (color: number, tint: number) => color / (4 + 0.12 * tint)

/**
 * The usual difference in this pair, at least 1. It comes from the cells in the middle of all with
 * detail, so that a change that covers a tenth of the detail does not count as usual.
 * With less detail than `least` one change could be all there is.
 */
function level(values: Float32Array, cells: Cells, detail: Uint8Array, least: number) {
  const counts = new Uint32Array(256)
  let [n, all] = [0, 0]
  for (let i = 0; i < values.length; i++) {
    if (!cells.inside[i]) continue
    all++
    if ((detail[i] ?? 0) < 16) continue
    const bin = Math.min(255, Math.floor((values[i] ?? 0) * 32))
    counts[bin] = (counts[bin] ?? 0) + 1
    n++
  }
  if (n < least * all) return 1
  const at = (share: number) => {
    let bin = 255
    for (let rest = 0; bin > 0; bin--) {
      rest += counts[bin] ?? 0
      if (rest > n * (1 - share)) break
    }
    return (bin + 1) / 32
  }
  return Math.max(1, 2 * at(0.75))
}

export interface Found {
  readonly places: readonly Place[]
  /** Usual differences of this pair in brightness and color. 1 or more. */
  readonly noise: readonly [number, number]
  /** Share of the cells with detail that differ clearly. */
  readonly changed: number
  /** The same without the five strongest places. */
  readonly elsewhere: number
  /** Cells that both pictures cover. */
  readonly covered: number
}

const seed = 2
const grown = 1.3

export function placesOf(grid: Planes, cells: Cells): Found {
  const { across, down, light, color, contrast, tint, inside } = cells
  const size = across * down
  const one = new Float32Array(size)
  const two = new Float32Array(size)
  for (let i = 0; i < size; i++) {
    one[i] = usual(light[i] ?? 0, contrast[i] ?? 0)
    two[i] = usualColor(color[i] ?? 0, tint[i] ?? 0)
  }
  const noise = [level(one, cells, contrast, 0), level(two, cells, tint, 0.05)] as const
  const score = new Float32Array(size)
  let [detail, different, covered] = [0, 0, 0]
  for (let i = 0; i < size; i++) {
    if (!inside[i]) continue
    covered++
    const x = i % across
    const outer = !x || x === across - 1 || i < across || i >= size - across
    // Scaling leaves more at the edge of a picture.
    const v = (outer ? 0.7 : 1) * Math.max((one[i] ?? 0) / noise[0], (two[i] ?? 0) / noise[1])
    score[i] = v
    if ((contrast[i] ?? 0) < 16 && v < seed) continue
    detail++
    if (Math.max(one[i] ?? 0, two[i] ?? 0) >= seed) different++
  }
  const state = new Uint8Array(size)
  const queue = new Uint32Array(size)
  const places: Place[] = []
  for (let start = 0; start < size; start++) {
    if (state[start] || (score[start] ?? 0) < seed) continue
    let [left, top, right, bottom] = [across, down, 0, 0]
    let [peak, count, byColor, levels] = [0, 0, 0, 0]
    let length = 1
    queue[0] = start
    state[start] = 1
    for (let head = 0; head < length; head++) {
      const at = queue[head] ?? 0
      const x = at % across
      const y = (at - x) / across
      left = Math.min(left, x)
      right = Math.max(right, x)
      top = Math.min(top, y)
      bottom = Math.max(bottom, y)
      const v = score[at] ?? 0
      if (v > peak) {
        peak = v
        byColor = (two[at] ?? 0) / noise[1] > (one[at] ?? 0) / noise[0] ? 1 : 0
      }
      if (v >= seed) {
        count++
        levels = Math.max(levels, light[at] ?? 0, color[at] ?? 0)
      }
      // Parts of one letter can lie two cells apart.
      const reach = v >= seed ? 2 : 1
      for (let j = Math.max(0, y - reach); j <= Math.min(down - 1, y + reach); j++)
        for (let i = Math.max(0, x - reach); i <= Math.min(across - 1, x + reach); i++) {
          const next = j * across + i
          if (state[next] || (score[next] ?? 0) < grown) continue
          state[next] = 1
          queue[length++] = next
        }
    }
    const x = left * cellSide
    const y = top * cellSide
    const box = [
      x,
      y,
      Math.min(grid.width, (right + 1) * cellSide) - x,
      Math.min(grid.height, (bottom + 1) * cellSide) - y,
    ] as const
    places.push({
      box,
      peak,
      cells: count,
      unlike: unlike(grid, cells.drawn, box, !!byColor),
      color: !!byColor,
      levels,
    })
  }
  places.sort((a, b) => b.peak - a.peak)
  const named = places.slice(0, 5).reduce((sum, place) => sum + place.cells, 0)
  return {
    places,
    noise,
    changed: detail ? different / detail : 0,
    elsewhere: detail ? Math.max(0, different - named) / detail : 0,
    covered,
  }
}

/** One minus the squared correlation of a small part, at the best of some moves by up to two pixels. */
function unlike(grid: Planes, drawn: Planes, [x, y, width, height]: Box, color: boolean) {
  const planes = color
    ? ([
        [grid.blue, drawn.blue],
        [grid.red, drawn.red],
      ] as const)
    : ([[grid.data, drawn.data]] as const)
  const by = color ? 2 : 1
  const pitch = Math.ceil(grid.width / by)
  const rows = Math.ceil(grid.height / by)
  const left = Math.max(3, Math.floor(x / by) - 2)
  const top = Math.max(3, Math.floor(y / by) - 2)
  const right = Math.min(pitch - 4, Math.ceil((x + width) / by) + 2)
  const bottom = Math.min(rows - 4, Math.ceil((y + height) / by) + 2)
  const step = Math.max(1, Math.floor(Math.sqrt(((right - left) * (bottom - top)) / 6000)))
  let best = 1
  const reach = color ? 1 : 2
  for (let v = -reach; v <= reach; v++)
    for (let u = -reach; u <= reach; u++) {
      let [n, all, both, own] = [0, 0, 0, 0]
      for (const [a, b] of planes) {
        let [sa, sb, saa, sbb, sab, m] = [0, 0, 0, 0, 0, 0]
        for (let j = top; j < bottom; j += step)
          for (let i = left; i < right; i += step) {
            const p = j * pitch + i
            const q = p + v * pitch + u
            // The mean of a cross of five pixels takes away most of the noise.
            const g =
              (a[p] ?? 0) +
              (a[p - 1] ?? 0) +
              (a[p + 1] ?? 0) +
              (a[p - pitch] ?? 0) +
              (a[p + pitch] ?? 0)
            const d =
              (b[q] ?? 0) +
              (b[q - 1] ?? 0) +
              (b[q + 1] ?? 0) +
              (b[q - pitch] ?? 0) +
              (b[q + pitch] ?? 0)
            sa += g
            sb += d
            saa += g * g
            sbb += d * d
            sab += g * d
            m++
          }
        if (!m) continue
        n += m
        all += saa - (sa * sa) / m
        own += sbb - (sb * sb) / m
        both += sab - (sa * sb) / m
      }
      // Five steps of noise per pixel do not count as detail.
      const flat = 25 * n
      const alike = both > 0 ? (both * both) / ((all + flat) * (own + flat)) : 0
      best = Math.min(best, 1 - alike)
    }
  return best
}
