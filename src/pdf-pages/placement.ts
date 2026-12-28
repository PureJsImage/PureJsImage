import type { Matrix } from '../readers/pdf/pages.ts'
import type { Extent } from './scan.ts'
import type { Grid } from './shrink.ts'

/** PDF programs round their numbers. An edge this close to a pixel edge, in pixels, is on it. */
export const near = 1 / 16
/** Two strips with a smaller gap than this many pixels touch. */
const joined = 1 / 64

/**
 * Which pixels a picture covers.
 * - `touched`: each pixel that it reaches. Strips of one scan meet without a gap.
 * - `centers`: each pixel whose center it reaches. A stencil has ink only at some of its samples,
 *   so its edge must not grow.
 * - `once`: the same for ink that one can see through. Two strips with a common edge never cover
 *   the same pixel, because it would get darker.
 * - `soft`: a pixel on the edge gets the covered part of the ink, like the edge of a letter.
 */
export type Rule = 'touched' | 'centers' | 'once' | 'soft'

/** The columns or the rows of a picture on the page, in pixels. */
export interface Side {
  /** Where the first sample begins. */
  origin: number
  /** From there to the end of the last sample. Negative if they run to the left or up. */
  length: number
  /** The first pixel that shows the picture, and the one after the last. */
  from: number
  to: number
}
/** A picture with sides that are parallel to those of the page. */
export interface Placement {
  /** The columns run down or up the page, as after a quarter turn. */
  turned: boolean
  columns: Side
  rows: Side
}

/**
 * The pixels between two edges. `end` is the size of the page, which can end within a pixel. What
 * reaches the end of the page covers that pixel too.
 */
export function pixels(start: number, stop: number, rule: Rule, end: number) {
  let from = Math.floor(start),
    to = Math.ceil(stop)
  if (rule === 'touched') {
    from = Math.floor(start + near)
    to = Math.ceil(stop - near)
  } else if (rule !== 'soft') {
    from = Math.ceil(start - 0.5 - joined)
    to = rule === 'once' ? Math.ceil(stop - 0.5 - joined) : Math.floor(stop - 0.5 + joined) + 1
  }
  if (rule !== 'soft' && start < end && stop >= end - near) to = Math.max(to, Math.ceil(end - 1e-9))
  if (to > from) return { from, to }
  // Something thinner than a pixel still gets one.
  from = Math.floor((start + stop) / 2)
  return { from, to: from + 1 }
}

function side(origin: number, length: number, rule: Rule, end: number): Side {
  const stop = origin + length
  return { origin, length, ...pixels(Math.min(origin, stop), Math.max(origin, stop), rule, end) }
}

/** The result is undefined for a picture at another angle. */
export function placement(
  [a, b, c, d, e, f]: Matrix,
  rule: Rule,
  [width, height]: readonly [number, number],
): Placement | undefined {
  // A drift this small over the whole picture cannot be seen.
  if (Math.abs(b) <= near && Math.abs(c) <= near && a && d)
    return {
      turned: false,
      columns: side(e + c / 2, a, rule, width),
      rows: side(d + f + b / 2, -d, rule, height),
    }
  if (Math.abs(a) <= near && Math.abs(d) <= near && b && c)
    return {
      turned: true,
      columns: side(f + d / 2, b, rule, height),
      rows: side(c + e + a / 2, -c, rule, width),
    }
  return
}

/** The box of a picture on the page, as the file gives it. */
export function box({ turned, columns, rows }: Placement): Extent {
  const [x, y] = turned ? [rows, columns] : [columns, rows]
  return {
    left: x.origin + Math.min(0, x.length),
    right: x.origin + Math.max(0, x.length),
    top: y.origin + Math.min(0, y.length),
    bottom: y.origin + Math.max(0, y.length),
  }
}

/** Round the visible `part` of a picture. The result is undefined if a clip leaves nothing of it. */
export function window(
  spot: Placement,
  part: Extent,
  rule: Rule,
  [width, height]: readonly [number, number],
): Extent | undefined {
  const whole = box(spot)
  const gone = (seen: number, all: number) => seen < Math.min(near, all / 2)
  if (
    gone(part.right - part.left, whole.right - whole.left) ||
    gone(part.bottom - part.top, whole.bottom - whole.top)
  )
    return
  if (rule === 'soft') return part
  const x = pixels(part.left, part.right, rule, width),
    y = pixels(part.top, part.bottom, rule, height)
  return { left: x.from, top: y.from, right: x.to, bottom: y.to }
}

/** From the first edge of a picture to the first of its pixels. */
export const begin = ({ origin, length, from, to }: Side) =>
  (length > 0 ? from : -to) - (length > 0 ? origin : -origin)

/**
 * The samples under each pixel of a side, or undefined if a pixel is not larger than a sample.
 * The cells count from the first sample on, so a mirrored picture runs from its last pixel.
 */
export function grid(side: Side, size: number, step = 0): Grid | undefined {
  const { length, from, to } = side
  const scale = size / Math.abs(length)
  if (scale <= 1 + 1e-9) return
  const start = step ? Math.round(begin(side) / step) * step : begin(side)
  return { count: to - from, start: start * scale, step: scale }
}

/**
 * A place on the page times `k` plus `o` is the place among the samples. `first` is where the first
 * cell of a smaller picture begins, in pixels from its edge.
 */
export function backward({ origin, length }: Side, size: number, first: number | undefined) {
  const k = first === undefined ? size / length : Math.sign(length)
  return { k, o: -origin * k - (first ?? 0) }
}

/**
 * The first cell or sample that the pixels from `low` to `high` mix, and the one after the last.
 * There are `count` of them, and `first` is the same as above. One more at both ends leaves room for
 * rounding, and `spare` for more.
 */
export function needed(
  side: Side,
  count: number,
  first: number | undefined,
  [low, high]: readonly [number, number],
  spare: number,
) {
  const { k, o } = backward(side, count, first)
  const a = (low + 0.5) * k + o - 0.5,
    b = (high - 0.5) * k + o - 0.5
  const from = Math.max(0, Math.min(count - 1, Math.floor(Math.min(a, b)) - 1 - spare))
  const to = Math.max(from + 1, Math.min(count, Math.floor(Math.max(a, b)) + 3 + spare))
  return { from, to }
}
