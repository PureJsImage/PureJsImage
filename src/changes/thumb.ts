import type { Gray } from '../locate/features.ts'
import type { Matrix } from '../locate/fit.ts'

/** Long side of the tiny view that finds a picture among many. */
const side = 32
/** Long sides of a picture that lost a part of the other one. */
const sides = [32, 30, 28, 26, 24, 22]
/** Range of brightness from which a picture has something to find. */
const least = 3

/** Two copies of a photo resemble each other much more than this, also when one lost its rim. */
const leastWhole = 0.6

interface Tiny {
  readonly width: number
  readonly height: number
  readonly data: Float32Array
}

/** Tiny views of one picture. They are all that stays in memory for it. */
export interface Thumb {
  /** Width divided by height. */
  readonly ratio: number
  /** Range of the brightness. A picture without detail has close to 0. */
  readonly range: number
  readonly gray: Gray
}

/** A view of 64 pixels from up to 24 by 24 points for each of them. Fewer would miss thin lines. */
export function thumbOf({ width, height, data: pixels }: Gray): Thumb {
  const by = Math.min(1, 64 / Math.max(width, height))
  const w = Math.max(1, Math.round(width * by))
  const h = Math.max(1, Math.round(height * by))
  const points = Math.min(24, Math.max(1, Math.ceil(1 / by)))
  const [across, down] = [points * w, points * h]
  const columns = Uint32Array.from({ length: across }, (_, i) => ((i + 0.5) * width) / across)
  const sums = new Uint32Array(w * h)
  for (let y = 0; y < down; y++) {
    const row = Math.floor(((y + 0.5) * height) / down) * width
    const to = Math.floor(y / points) * w
    for (let i = 0, x = 0; i < w; i++) {
      let sum = 0
      for (const end = x + points; x < end; x++) sum += pixels[row + (columns[x] ?? 0)] ?? 0
      sums[to + i] = (sums[to + i] ?? 0) + sum
    }
  }
  let [low, high] = [Infinity, 0]
  for (const sum of sums) {
    low = Math.min(low, sum)
    high = Math.max(high, sum)
  }
  const range = (high - low) / points ** 2
  // Thin lines on paper are almost even at this size, so a small range is stretched.
  const gain = Math.min(8, Math.max(1, 64 / range)) / points ** 2
  const data = Uint8Array.from(sums, (sum) => (sum - low) * gain + 0.5)
  return { ratio: width / height, range, gray: { width: w, height: h, data } }
}

/**
 * The share of a picture, from 0 to 1, that shows something else than its place in another one. The
 * place can be wrong by a pixel of these small views.
 */
export function apart({ gray: part }: Thumb, { gray: whole }: Thumb, matrix: Matrix) {
  const { width, height, data } = part
  const { a, b, c, d, tx, ty } = matrix
  const block = 4
  let [count, other] = [0, 0]
  const seen = (x: number, y: number) => {
    const [u, v] = [(x + 0.5) / width, (y + 0.5) / height]
    const across = Math.floor((a * u + b * v + tx) * whole.width)
    const down = Math.floor((c * u + d * v + ty) * whole.height)
    return [across, down] as const
  }
  for (let top = 0; top + block <= height; top += block)
    for (let left = 0; left + block <= width; left += block, count++) {
      let least = Infinity
      for (let dy = -1; dy <= 1; dy++)
        for (let dx = -1; dx <= 1; dx++) {
          let sum = 0
          for (let y = top; y < top + block; y++)
            for (let x = left; x < left + block; x++) {
              const [u, v] = seen(x, y)
              const across = Math.min(whole.width - 1, Math.max(0, u + dx))
              const down = Math.min(whole.height - 1, Math.max(0, v + dy))
              sum += Math.abs(
                (data[y * width + x] ?? 0) - (whole.data[down * whole.width + across] ?? 0),
              )
            }
          least = Math.min(least, sum)
        }
      if (least > 20 * block * block) other++
    }
  return count ? other / count : 0
}

/** The view at a long side, turned to one of 8 positions, softened, with a mean of 0. */
function tiny({ gray, ratio }: Thumb, long: number, position: number): Tiny {
  const w = Math.max(1, Math.round(ratio >= 1 ? long : long * ratio))
  const h = Math.max(1, Math.round(ratio >= 1 ? long / ratio : long))
  const plain = new Float32Array(w * h)
  // Four by four points per pixel are close to the exact mean at this size.
  const n = 4
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      let sum = 0
      for (let j = 0; j < n; j++)
        for (let i = 0; i < n; i++) {
          const u = Math.floor(((x + (i + 0.5) / n) * gray.width) / w)
          const v = Math.floor(((y + (j + 0.5) / n) * gray.height) / h)
          sum += gray.data[v * gray.width + u] ?? 0
        }
      plain[y * w + x] = sum / n ** 2
    }
  const swapped = position % 2 === 1
  const [width, height] = swapped ? [h, w] : [w, h]
  const turned = new Float32Array(w * h)
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const [u, v] = original(position, x, y, width, height)
      turned[y * width + x] = plain[v * w + u] ?? 0
    }
  const data = new Float32Array(w * h)
  let sum = 0
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      let [v, weights] = [0, 0]
      for (let j = Math.max(0, y - 1); j <= Math.min(height - 1, y + 1); j++)
        for (let i = Math.max(0, x - 1); i <= Math.min(width - 1, x + 1); i++) {
          const weight = (i === x ? 2 : 1) * (j === y ? 2 : 1)
          v += weight * (turned[j * width + i] ?? 0)
          weights += weight
        }
      v /= weights
      data[y * width + x] = v
      sum += v
    }
  const mean = sum / data.length
  for (let i = 0; i < data.length; i++) data[i] = (data[i] ?? 0) - mean
  return { width, height, data }
}

/** Where a pixel of the turned view comes from. Positions from 4 are mirrored first. */
function original(position: number, x: number, y: number, width: number, height: number) {
  const quarter = position % 4
  let [u, v] =
    quarter === 0
      ? [x, y]
      : quarter === 1
        ? [y, width - 1 - x]
        : quarter === 2
          ? [width - 1 - x, height - 1 - y]
          : [height - 1 - y, x]
  if (position >= 4) u = (quarter % 2 ? height : width) - 1 - u
  return [u, v] as const
}

/** The view of a whole picture. A catalog compares it with every photo of the other one. */
const wholes = new WeakMap<Thumb, Tiny>()
function wholeOf(thumb: Thumb) {
  const whole = wholes.get(thumb) ?? tiny(thumb, side, 0)
  wholes.set(thumb, whole)
  return whole
}

/** Correlation of the part with the same area of the whole, from -1 to 1. */
function agreement(part: Tiny, whole: Tiny, left: number, top: number) {
  let [s, ss, both, own] = [0, 0, 0, 0]
  for (let y = 0, i = 0; y < part.height; y++) {
    let at = (y + top) * whole.width + left
    for (let x = 0; x < part.width; x++, i++, at++) {
      const v = whole.data[at] ?? 0
      const p = part.data[i] ?? 0
      s += v
      ss += v * v
      both += v * p
      own += p * p
    }
  }
  const n = part.data.length
  const spread = (ss - (s * s) / n) * own
  return spread > n * n ? both / Math.sqrt(spread) : 0
}

export interface Resemblance {
  /** From -1 to 1. Unrelated photos stay below 0.8. */
  readonly score: number
  /** Leads from the part to the whole, where both have a width and height of 1. */
  readonly matrix: Matrix
}

/** Views of a part at all sizes, prepared once for a comparison with many pictures. */
export class Part {
  readonly #views: Tiny[]
  readonly #position: number

  /** `position` counts quarter turns. From 4 on the picture is mirrored first. */
  constructor(thumb: Thumb, position = 0) {
    this.#position = position
    this.#views = thumb.range < least ? [] : sides.map((long) => tiny(thumb, long, position))
  }

  /** False when both pictures have one shape and look different as a whole. This is quick to tell. */
  canBe(thumb: Thumb) {
    const [part] = this.#views
    const whole = wholeOf(thumb)
    if (!part || part.width !== whole.width || part.height !== whole.height) return true
    return agreement(part, whole, 0, 0) > leastWhole
  }

  /** The place in the whole picture that looks most like this part. */
  in(thumb: Thumb): Resemblance {
    let best = { score: 0, left: 0, top: 0, width: 1, height: 1 }
    const whole = wholeOf(thumb)
    if (thumb.range >= least)
      for (const part of this.#views)
        for (let top = 0; top <= whole.height - part.height; top++)
          for (let left = 0; left <= whole.width - part.width; left++) {
            const score = agreement(part, whole, left, top)
            if (score > best.score)
              best = { score, left, top, width: part.width, height: part.height }
          }
    const { score, left, top, width, height } = best
    // From the part as it is stored: turn it, then put it into its place.
    const ends = [0, 1, 2].map((k) => corner(this.#position, k))
    const [o = [0, 0], x = [1, 0], y = [0, 1]] = ends
    const [sx, sy] = [width / whole.width, height / whole.height]
    const matrix: Matrix = {
      a: (x[0] - o[0]) * sx,
      b: (y[0] - o[0]) * sx,
      c: (x[1] - o[1]) * sy,
      d: (y[1] - o[1]) * sy,
      tx: o[0] * sx + left / whole.width,
      ty: o[1] * sy + top / whole.height,
    }
    return { score, matrix }
  }
}

/** Where the top left, top right and bottom left corners go in the turned view. */
function corner(position: number, k: number): readonly [number, number] {
  let [u, v] = [k === 1 ? 1 : 0, k === 2 ? 1 : 0]
  if (position >= 4) u = 1 - u
  const quarter = position % 4
  return quarter === 0
    ? [u, v]
    : quarter === 1
      ? [1 - v, u]
      : quarter === 2
        ? [1 - u, 1 - v]
        : [v, 1 - u]
}
