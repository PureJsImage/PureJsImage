import type { Box } from './places.ts'
import { half, type Planes } from './planes.ts'
import { softened, strongest, turned, unlike } from './sight.ts'

/** How far something moved to the right and down, in pixels. */
export type Move = readonly [number, number]

/** A smaller place says nothing about how it moved. */
const leastSide = 8

/** The brightness of a part of a drawing that begins between two pixels. */
function between(
  { width, height, data }: Planes,
  x: number,
  y: number,
  wide: number,
  high: number,
) {
  const part = new Uint8Array(wide * high)
  const [left, top] = [Math.floor(x), Math.floor(y)]
  const [right, below] = [x - left, y - top]
  const column = (u: number) => Math.max(0, Math.min(width - 1, left + u))
  const row = (v: number) => Math.max(0, Math.min(height - 1, top + v)) * width
  for (let v = 0, i = 0; v < high; v++) {
    const [one, two] = [row(v), row(v + 1)]
    for (let u = 0; u < wide; u++, i++) {
      const [a, b] = [column(u), column(u + 1)]
      const upper = (data[one + a] ?? 0) * (1 - right) + (data[one + b] ?? 0) * right
      const lower = (data[two + a] ?? 0) * (1 - right) + (data[two + b] ?? 0) * right
      part[i] = upper * (1 - below) + lower * below + 0.5
    }
  }
  return part
}

/** The brightness of each column of a place and of `room` more columns on both sides, or of rows. */
function profile({ width, height, data }: Planes, [x, y, w, h]: Box, room: number, rows = false) {
  const result = new Float32Array((rows ? h : w) + 2 * room)
  const [left, top] = rows ? [x, y - room] : [x - room, y]
  const [wide, high] = rows ? [w, result.length] : [result.length, h]
  for (let v = 0; v < high; v++) {
    const row = Math.max(0, Math.min(height - 1, top + v)) * width
    for (let u = 0; u < wide; u++) {
      const to = rows ? v : u
      result[to] = (result[to] ?? 0) + (data[row + Math.max(0, Math.min(width - 1, left + u))] ?? 0)
    }
  }
  return result
}

/** The boxes of words are rounded. The best move is at most this many pixels away from theirs. */
const nearMove = 4
/** The move that lays one profile on the other one, which has no more places at its sides. */
function bestMove(one: Float32Array, two: Float32Array, guess: number) {
  const room = (one.length - two.length) / 2
  let [best, least] = [guess, Number.POSITIVE_INFINITY]
  for (let step = -2 * nearMove; step <= 2 * nearMove; step++) {
    const move = guess + step / 2
    let sum = 0
    for (let i = 0; i < two.length; i++) {
      const at = i + room - move
      const from = Math.floor(at)
      const share = at - from
      const own = (one[from] ?? 0) * (1 - share) + (one[from + 1] ?? 0) * share
      sum += Math.abs(own - (two[i] ?? 0))
    }
    if (sum < least) [best, least] = [move, sum]
  }
  return best
}

/**
 * The largest difference in a place of two large drawings when the words of the first one are laid
 * on those of the second one. They moved by about this many pixels.
 */
export function strongestMoved(one: Planes, two: Planes, box: Box, guess: Move) {
  // Parts of letters that come in from outside of the place may not be drawn.
  const room = Math.ceil(Math.max(Math.abs(guess[0]), Math.abs(guess[1]))) + nearMove + 1
  const [left, top] = [Math.floor(box[0]) + room, Math.floor(box[1]) + room]
  const [wide, high] = [Math.ceil(box[2]) - 2 * room, Math.ceil(box[3]) - 2 * room]
  if (wide < leastSide || high < leastSide) return 255
  const place: Box = [left, top, wide, high]
  const exact = (move: number, rows: boolean) =>
    bestMove(profile(one, place, room, rows), profile(two, place, 0, rows), move)
  const [right, below] = [exact(guess[0], false), exact(guess[1], true)]
  const part = (from: Planes, x: number, y: number) =>
    softened({
      ...turned(from, 0, wide, high, [Math.round(x), Math.round(y)]),
      data: between(from, x, y, wide, high),
    })
  const moved = unlike(part(one, left - right, top - below), part(two, left, top), 2)
  return strongest(moved, [0, 0, wide, high])
}

/** Strips of a page that are laid on each other to see how it was drawn. */
const strips = 5
/** Less light and dark in a strip is empty paper. */
const leastInk = 2000

/** The move at each point of a page that was drawn a little smaller or larger, along one side. */
function driftAlong(one: Planes, two: Planes, rows: boolean) {
  const [length, across] = rows ? [two.height, two.width] : [two.width, two.height]
  const size = Math.floor(length / strips)
  const points: Move[] = []
  for (let k = 0; k < strips; k++) {
    const place: Box = rows ? [0, k * size, across, size] : [k * size, 0, size, across]
    const next = profile(two, place, 0, rows)
    const ink = next.reduce((sum, v, i) => sum + Math.abs(v - (next[i - 1] ?? v)), 0)
    if (ink < leastInk) continue
    points.push([(k + 0.5) * size, bestMove(profile(one, place, nearMove + 1, rows), next, 0)])
  }
  if (points.length < 3) return
  const mean = (k: 0 | 1) => points.reduce((sum, point) => sum + point[k], 0) / points.length
  const [middle, move] = [mean(0), mean(1)]
  const [up, down] = points.reduce(
    ([up, down], [at, own]) => [up + (at - middle) * (own - move), down + (at - middle) ** 2],
    [0, 0],
  )
  const line = (at: number) => move + (up / down) * (at - middle)
  return points.every(([at, own]) => Math.abs(line(at) - own) < 0.8) ? line : undefined
}

/** How far each column and each row of a page moved, in pixels. */
export interface Drift {
  right(x: number): number
  below(y: number): number
}

/**
 * Some programs draw the content of a page less than a thousandth smaller, so that it drifts to one
 * side by a pixel. Gives nothing when the page did not drift.
 */
export function driftOf(one: Planes, two: Planes): Drift | undefined {
  const [right, below] = [driftAlong(one, two, false), driftAlong(one, two, true)]
  if (!right || !below) return
  const { width, height } = two
  const most = Math.max(...[right(0), right(width), below(0), below(height)].map(Math.abs))
  if (most < 0.5) return
  return { right, below }
}

/** Lays the old page on the new one. */
export function straightened(planes: Planes, { right, below }: Drift): Planes {
  const plane = (data: Uint8Array, width: number, height: number, by: 1 | 2) => {
    const from = (length: number, move: (at: number) => number) =>
      Float32Array.from({ length }, (_, i) =>
        Math.max(0, Math.min(length - 1, i - move(i * by) / by)),
      )
    const [xs, ys] = [from(width, right), from(height, below)]
    const moved = new Uint8Array(data.length)
    for (let y = 0, i = 0; y < height; y++) {
      const v = ys[y] ?? 0
      const row = Math.floor(v) * width
      const next = Math.min(height - 1, Math.floor(v) + 1) * width
      const down = v - Math.floor(v)
      for (let x = 0; x < width; x++, i++) {
        const u = xs[x] ?? 0
        const left = Math.floor(u)
        const beside = Math.min(width - 1, left + 1)
        const share = u - left
        const upper = (data[row + left] ?? 0) * (1 - share) + (data[row + beside] ?? 0) * share
        const lower = (data[next + left] ?? 0) * (1 - share) + (data[next + beside] ?? 0) * share
        moved[i] = upper * (1 - down) + lower * down + 0.5
      }
    }
    return moved
  }
  const { width, height } = planes
  const [wide, high] = [half(width), half(height)]
  return {
    width,
    height,
    data: plane(planes.data, width, height, 1),
    blue: plane(planes.blue, wide, high, 2),
    red: plane(planes.red, wide, high, 2),
  }
}
