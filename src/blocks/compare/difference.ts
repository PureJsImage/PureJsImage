import { blankTile, part } from '../../engine/tile.ts'
import type { EngineImage, EngineValue, Tile } from '../../engine/types.ts'
import { invalidInput } from '../../errors.ts'
import { type Reading, readWindow, scratch, type Window } from '../shared/window.ts'
import { around, type Context, given, isWide, ownImage } from '../step.ts'
import { Alignment, outside } from './align.ts'
import { colorDifference } from './color.ts'
import { type Filter, ignored } from './filter.ts'

/** Which components of two images belong together. */
export interface Pair {
  readonly a: readonly (Reading | undefined)[]
  readonly b: readonly (Reading | undefined)[]
  /** Components that are colors or values. The others are transparency. */
  readonly colors: number
  /** The sample of an image without transparency. */
  readonly opaque: number
}

/** Black and white, or the smallest and the largest sample of both images. */
export class Extent {
  readonly low: number
  readonly high: number
  constructor(low: number, high: number) {
    this.low = low
    this.high = high
  }
}

const fallback: Reading = { channel: 0, missing: [] }

/** Pixels on each side of the 7 x 7 window of the similarity. */
const reach = 3
const side = 2 * reach + 1

/**
 * Mean structural similarity (Wang 2004) of one component around each pixel, with equal weights and
 * the sample covariance. Every sum runs along a row first and down a column second. A window with a
 * missing sample has no answer.
 */
function similarity(
  a: Window,
  b: Window,
  extent: Extent,
  low: number,
  sums: Float64Array,
  output: Float64Array,
) {
  const { width, height, stride } = a
  const rows = height + 2 * reach
  const size = rows * width
  const part = (i: number) => sums.subarray(i * size, (i + 1) * size)
  const [sumA, sumB, sumAA, sumBB, sumAB, gone] = [0, 1, 2, 3, 4, 5].map(part)
  if (!sumA || !sumB || !sumAA || !sumBB || !sumAB || !gone) return
  // Samples count from `low`, because small numbers keep more digits in the squares.
  for (let row = 0, to = 0; row < rows; row++) {
    const from = row * stride
    let sa = 0
    let sb = 0
    let saa = 0
    let sbb = 0
    let sab = 0
    let holes = 0
    for (let x = 0; x < stride; x++) {
      const p = (a.samples[from + x] ?? 0) - low
      const q = (b.samples[from + x] ?? 0) - low
      if (Number.isNaN(p + q)) holes++
      else {
        sa += p
        sb += q
        saa += p * p
        sbb += q * q
        sab += p * q
      }
      if (x < side - 1) continue
      sumA[to] = sa
      sumB[to] = sb
      sumAA[to] = saa
      sumBB[to] = sbb
      sumAB[to] = sab
      gone[to] = holes
      to++
      const u = (a.samples[from + x - side + 1] ?? 0) - low
      const v = (b.samples[from + x - side + 1] ?? 0) - low
      if (Number.isNaN(u + v)) holes--
      else {
        sa -= u
        sb -= v
        saa -= u * u
        sbb -= v * v
        sab -= u * v
      }
    }
  }
  const range = extent.high > extent.low ? extent.high - extent.low : 1
  const c1 = (0.01 * range) ** 2
  const c2 = (0.03 * range) ** 2
  const count = side * side
  for (let y = 0, i = 0; y < height; y++)
    for (let x = 0; x < width; x++, i++) {
      let sa = 0
      let sb = 0
      let saa = 0
      let sbb = 0
      let sab = 0
      let holes = 0
      for (let k = 0, at = y * width + x; k < side; k++, at += width) {
        sa += sumA[at] ?? 0
        sb += sumB[at] ?? 0
        saa += sumAA[at] ?? 0
        sbb += sumBB[at] ?? 0
        sab += sumAB[at] ?? 0
        holes += gone[at] ?? 0
      }
      if (holes) {
        output[i] = Number.NaN
        continue
      }
      const meanA = sa / count
      const meanB = sb / count
      const varianceA = (saa - sa * meanA) / (count - 1)
      const varianceB = (sbb - sb * meanB) / (count - 1)
      const both = (sab - sa * meanB) / (count - 1)
      const p = meanA + extent.low
      const q = meanB + extent.low
      output[i] =
        (output[i] ?? 0) +
        ((2 * p * q + c1) * (2 * both + c2)) / ((p * p + q * q + c1) * (varianceA + varianceB + c2))
    }
}

/**
 * For each pixel: the largest difference of its components, their mean difference, and the mean
 * similarity of its colors. The first is infinite when only one image has a sample, and NaN when
 * both miss the whole pixel. The mean is over the components that both images have, and NaN when
 * there is none. The similarity is NaN at the edge and near missing samples.
 * The automatic filter also reads mean brightness and signed differences.
 */
export function differenceImage(
  context: Context,
  key: string,
  a: EngineImage,
  b: EngineImage,
  pair: Pair,
  extentOf: EngineValue<Extent>,
  filter: Filter,
  color: boolean,
  fit: EngineValue<Alignment> | undefined,
  source: EngineImage,
  automatic: boolean,
): EngineImage {
  const { width, height, place } = a
  // Keep signed color differences only for the current tile.
  const channels = automatic ? 5 + pair.colors : 4
  const [first, second, sums, likeness] = [scratch(), scratch(), scratch(), scratch()]
  const both = scratch()
  const wide = isWide(a.type) || isWide(b.type)
  return ownImage(context, {
    key,
    width,
    height,
    place,
    channels,
    type: 'float64',
    kind: 'values',
    keep: false,
    // Two windows, six sums, the similarity and a count as float64, shared by two images.
    scratch: 40,
    inputs: [a, b],
    values: fit ? [extentOf, fit] : [extentOf],
    needs: (area) => around(a, area, reach),
    compute(area, [one, two], [made, aligned]) {
      if (!one || !two) throw invalidInput('compare needs two images')
      const extent = given(made, Extent)
      const transform = fit ? given(aligned, Alignment).found.matrix : undefined
      const rgb = new Float64Array(6)
      const span = extent.high - extent.low || 1
      const { x: left, y: top, width: columns, height: rows } = area
      const output = blankTile({ channels, type: 'float64' }, area)
      const { data } = output
      if (!(data instanceof Float64Array)) throw invalidInput('compare calculates in float64')
      const similar = likeness(columns * rows).fill(0)
      const counts = both(columns * rows).fill(0)
      const work = sums(6 * columns * (rows + 2 * reach))
      // Form the small differences for covariance before rounding the original integers.
      const origin = wide && Number.isInteger(extent.low) ? BigInt(extent.low) : 0
      const read = (tile: Tile, reading: Reading | undefined, buffer: typeof first): Window => {
        const { samples, ...window } = readWindow(
          tile,
          area,
          reading ?? fallback,
          reach,
          reach,
          buffer,
          origin,
        )
        return {
          ...window,
          samples: reading ? samples : samples.fill(pair.opaque - Number(origin)),
        }
      }
      for (let c = 0; c < pair.a.length; c++) {
        const p = read(one, pair.a[c], first)
        const q = read(two, pair.b[c], second)
        if (c < pair.colors) {
          // A window that touches an ignored rectangle has no SSIM score.
          for (const box of filter.ignore) {
            const x0 = Math.max(0, box.x - left + reach),
              x1 = Math.min(p.stride, box.x + box.width - left + reach)
            const y0 = Math.max(0, box.y - top + reach),
              y1 = Math.min(rows + 2 * reach, box.y + box.height - top + reach)
            if (x0 < x1)
              for (let y = y0; y < y1; y++) {
                p.samples.fill(Number.NaN, y * p.stride + x0, y * p.stride + x1)
                q.samples.fill(Number.NaN, y * p.stride + x0, y * p.stride + x1)
              }
          }
          similarity(p, q, extent, extent.low - Number(origin), work, similar)
        }
        if (wide)
          exactDifferences(
            part(one, area),
            part(two, area),
            pair.a[c],
            pair.b[c],
            p.samples,
            q.samples,
            p.start,
            p.stride,
          )
        subtract(p, q, data, counts, channels, c)
      }
      for (let y = 0, i = 0; y < rows; y++) {
        const inside = top + y >= reach && top + y < height - reach
        for (let x = 0; x < columns; x++, i++) {
          const to = i * channels
          if (
            ignored(filter.ignore, left + x, top + y) ||
            (transform && outside(transform, source, left + x, top + y))
          ) {
            data.fill(Number.NaN, to, to + channels)
            continue
          }
          if (Number(data[to]) <= filter.tolerance) {
            data[to] = 0
            data[to + 1] = 0
          }
          if (color && Number(data[to]) > 0 && Number.isFinite(data[to])) {
            const p = (top + y - one.y) * one.stride + (left + x - one.x) * one.channels
            const q = (top + y - two.y) * two.stride + (left + x - two.x) * two.channels
            for (let c = 0; c < 3; c++) {
              rgb[c] = (Number(one.data[p + c]) - extent.low) / span
              rgb[c + 3] = (Number(two.data[q + c]) - extent.low) / span
            }
            data[to + 3] = colorDifference(rgb)
          }
          data[to + 1] = (data[to + 1] ?? 0) / (counts[i] ?? 0)
          data[to + 2] =
            inside && left + x >= reach && left + x < width - reach
              ? (similar[i] ?? 0) / pair.colors
              : Number.NaN
        }
      }
      return output
    },
  })
}

/** Replace pairs by their difference and zero after the original samples have been used. */
export function exactDifferences(
  a: Tile,
  b: Tile,
  first: Reading | undefined,
  second: Reading | undefined,
  p: Float64Array,
  q: Float64Array,
  start: number,
  stride: number,
) {
  if (!first || !second) return
  for (let y = 0; y < a.height; y++) {
    let left = y * a.stride + first.channel
    let right = y * b.stride + second.channel
    for (
      let x = 0, i = start + y * stride;
      x < a.width;
      x++, i++, left += a.channels, right += b.channels
    ) {
      if (Number.isNaN(p[i]) || Number.isNaN(q[i])) continue
      const u = a.data[left] ?? 0
      const v = b.data[right] ?? 0
      const whole = typeof u === 'bigint' ? u : BigInt(Math.trunc(u))
      const other = typeof v === 'bigint' ? v : BigInt(Math.trunc(v))
      p[i] =
        Number(whole - other) +
        (typeof u === 'number' ? u % 1 : 0) -
        (typeof v === 'number' ? v % 1 : 0)
      q[i] = 0
    }
  }
}

/** Add the differences of one component to the largest one and to the sum of each pixel. */
function subtract(
  a: Window,
  b: Window,
  output: Float64Array,
  counts: Float64Array,
  channels: number,
  component: number,
) {
  const { width, height, stride, start } = a
  const weight = channels === 6 ? 1 : component === 0 ? 0.299 : component === 1 ? 0.587 : 0.114
  for (let y = 0, pixel = 0, to = 0; y < height; y++)
    for (let x = 0, i = start + y * stride; x < width; x++, i++, pixel++, to += channels) {
      const p = a.samples[i] ?? 0
      const q = b.samples[i] ?? 0
      if (component + 5 < channels) {
        output[to + 5 + component] = p - q
        output[to + 4] = Number(output[to + 4]) + weight * (p + q) * 0.5
      }
      const apart = Math.abs(p - q)
      if (component === 0) output[to] = Number.NaN
      if (Number.isNaN(apart)) {
        if (!(Number.isNaN(p) && Number.isNaN(q))) output[to] = Number.POSITIVE_INFINITY
        continue
      }
      const known = output[to] ?? 0
      if (Number.isNaN(known) || apart > known) output[to] = apart
      output[to + 1] = (output[to + 1] ?? 0) + apart
      counts[pixel] = (counts[pixel] ?? 0) + 1
    }
}
