import { arrays } from '../../engine/tile.ts'
import type { EngineImage, Scan, Tile } from '../../engine/types.ts'
import { invalidInput } from '../../errors.ts'
import type { OutputOptions } from '../../programs/types.ts'
import { type Context, derived, given, ownValue, type Range, type Step } from '../step.ts'
import { absolute, type Reading, Reference, readWindow, scratch } from './window.ts'

export const bins = 65536

/**
 * Counts and sums of differences from `origin`, the first present sample. Bin `i` holds differences
 * above `(first + i) * width`, up to and including the next multiple of `width`. Whole numbers of up
 * to 16 bits have a bin each.
 */
export class Histogram {
  readonly origin: number | bigint
  readonly first: number
  readonly width: number
  readonly counts: Float64Array
  readonly sums: Float64Array
  readonly total: number
  readonly whole: boolean
  constructor(
    origin: number | bigint,
    first: number,
    width: number,
    counts: Float64Array,
    sums: Float64Array,
    total: number,
    whole: boolean,
  ) {
    this.origin = origin
    this.first = first
    this.width = width
    this.counts = counts
    this.sums = sums
    this.total = total
    this.whole = whole
  }
}

const histogramBytes = 4 * bins * 8

/**
 * Count in one pass without knowing the range. The width of a bin is a power of two. It doubles
 * when a value does not fit, and then two neighbouring bins become one.
 */
export function countValues(
  readings: readonly Reading[],
  whole: boolean,
  content?: Step['grayContent'],
): Scan<Histogram> {
  let counts = new Float64Array(bins)
  let sums = new Float64Array(bins)
  let spareCounts = new Float64Array(bins)
  let spareSums = new Float64Array(bins)
  const origin = new Reference()
  let first = -bins / 2
  let width = whole ? 1 : 0
  // The lowest and the highest bin in use, counted from zero.
  let low = -1
  let high = -1
  let total = 0
  const buffer = scratch()

  function widen(bottom: number, top: number) {
    if (!Number.isFinite(bottom) || !Number.isFinite(top))
      throw invalidInput(
        'The sample range is too large for a finite histogram or threshold. Rescale the values.',
      )
    let step = 1
    const bin = (edge: number) => Math.ceil(edge / (width * step)) - 1
    while (bin(top) - bin(bottom) >= bins) step *= 2
    if (!Number.isFinite(step))
      throw invalidInput('The sample range is too wide for a finite threshold. Rescale the values.')
    // Leave the same room on both sides, so that slowly growing values rarely come here.
    const start = bin(bottom) - ((bins - 1 - bin(top) + bin(bottom)) >> 1)
    spareCounts.fill(0)
    spareSums.fill(0)
    for (let i = low - first; i <= high - first; i++) {
      if (!counts[i]) continue
      const to = Math.floor((first + i) / step) - start
      spareCounts[to] = (spareCounts[to] ?? 0) + (counts[i] ?? 0)
      spareSums[to] = (spareSums[to] ?? 0) + (sums[i] ?? 0)
    }
    ;[counts, spareCounts, sums, spareSums] = [spareCounts, counts, spareSums, sums]
    low = Math.floor(low / step)
    high = Math.floor(high / step)
    width *= step
    first = start
  }

  function count(samples: Float64Array) {
    // Until a sample differs from the first, all counts belong to the bin ending at zero.
    let i = 0
    if (!width) {
      for (; i < samples.length; i++) {
        const sample = samples[i] ?? 0
        if (Number.isNaN(sample)) continue
        if (sample !== 0) {
          if (!Number.isFinite(sample))
            throw invalidInput(
              'The sample range is too wide for a finite threshold. Rescale the values.',
            )
          width = 2 ** Math.max(-1074, Math.floor(Math.log2(Math.abs(sample))) - 14)
          break
        }
        total++
      }
      counts[-1 - first] = total
    }
    for (; i < samples.length; i++) {
      const value = samples[i] ?? 0
      if (Number.isNaN(value)) continue
      let bin = Math.ceil(value / width) - 1
      if (bin < first || bin >= first + bins) {
        widen(Math.min(value, (low + 1) * width), Math.max(value, (high + 1) * width))
        bin = Math.ceil(value / width) - 1
      }
      if (bin < low) low = bin
      if (bin > high) high = bin
      const at = bin - first
      counts[at] = (counts[at] ?? 0) + 1
      sums[at] = (sums[at] ?? 0) + value
      total++
    }
  }

  return {
    add(tile: Tile) {
      if (content) tile = content(tile)
      for (const reading of readings)
        count(readWindow(tile, tile, reading, 0, 0, buffer, origin.find(tile, reading)).samples)
    },
    finish: () => new Histogram(origin.value ?? 0, first, width || 1, counts, sums, total, whole),
  }
}

/** The upper end of a bin. Each of its values is at most this. */
export const binEnd = ({ first, width }: Histogram, bin: number) => (first + bin + 1) * width

const float = new Float64Array(1)
const bits = new BigInt64Array(float.buffer)
/** The next float64 above a value. */
export function nextAbove(value: number) {
  if (value === 0) return Number.MIN_VALUE
  float[0] = value
  bits[0] = (bits[0] ?? 0n) + (value > 0 ? 1n : -1n)
  return float[0] ?? value
}

/**
 * The level that separates two groups best (Otsu 1979). `below` gives the lowest number that is
 * above every value of the darker group, because a threshold never marks its own value.
 */
export function otsu(histogram: Histogram, below: boolean) {
  const { counts, sums, total, whole } = histogram
  // A common scale keeps the square of the distance in range.
  const scale = histogram.width < 1e-140 || histogram.width > 1e130 ? histogram.width : 1
  let all = 0
  for (let i = 0; i < bins; i++) all += (sums[i] ?? 0) / scale
  let count = 0
  let sum = 0
  let best = -1
  let level = 0
  for (let i = 0; i < bins; i++) {
    const here = counts[i] ?? 0
    if (!here) continue
    count += here
    sum += (sums[i] ?? 0) / scale
    const value = binEnd(histogram, i)
    // Everything is in one group. Nothing can be marked.
    if (count === total)
      return best < 0 ? value : below ? (whole ? level + 1 : nextAbove(level)) : level
    const apart = sum / count - (all - sum) / (total - count)
    const between = count * (total - count) * apart * apart
    if (between > best) {
      best = between
      level = value
    }
  }
  return level
}

/** The mean of the bin that holds a percentile. */
export function percentile({ origin, counts, sums, total }: Histogram, percent: number) {
  const rank = Math.round((percent / 100) * (total - 1))
  let count = 0
  for (let i = 0; i < bins; i++) {
    const here = counts[i] ?? 0
    count += here
    if (here && count > rank) return absolute(origin, (sums[i] ?? 0) / here)
  }
  return 0
}

/** Percentiles 1 and 99, as black and white. */
export function displayRange(histogram: Histogram): Range {
  const at = (percent: number) => percentile(histogram, percent)
  let low = at(1)
  let high = at(99)
  if (high > low) return [low, high]
  low = at(0)
  high = at(100)
  return [low, high > low ? high : low + 1]
}

/** One pass over some components of an image. */
export function histogramOf(
  context: Context,
  image: EngineImage,
  readings: readonly Reading[],
  content?: Step['grayContent'],
) {
  const whole = /^u?int(?:8|16)$/u.test(image.type)
  return ownValue(context, {
    key: `${image.key}:histogram ${content ? 'gray' : readings.map(({ channel }) => channel).join()}`,
    needs: [],
    image,
    block: 256,
    bytes: histogramBytes,
    summary: true,
    begin: () => countValues(readings, whole, content),
  })
}

/** Black and white of colors of a type, and nothing and all of their opacity. */
export const opaque = (type: EngineImage['type']): Range =>
  type.startsWith('float') ? [0, 1] : [0, 2 ** (8 * arrays[type].BYTES_PER_ELEMENT) - 1]

/**
 * Black and white of each component, one pair after the other. `wanted` is a pair in the unit of
 * the samples, or `auto` to measure them. Without it, a picture has the window of the file. Other
 * measured samples are measured, and all others have the range of their type.
 */
export function rangeOf(
  context: Context,
  { image, components, ranges, window, grayContent }: Step,
  wanted?: OutputOptions['range'],
) {
  const { kind, type } = image
  const own = !wanted && kind === 'values' ? window : undefined
  const key = `${image.key}:range${own ? ` of the file ${own.range}` : wanted ? ` ${wanted}` : ''}`
  const fixed = (pairs: readonly Range[]) =>
    derived(context, key, [], () => Float64Array.from(pairs.flat()))
  /** One pair for all components, but not for the opacity. */
  const each = (range: Range) =>
    components.map((item, i) => (item.kind === 'alpha' ? (ranges?.[i] ?? opaque(type)) : range))
  if (wanted && wanted !== 'auto') return fixed(each(wanted))
  if (own) return fixed(each(own.range))
  // Numbered objects have colors of their own.
  if (kind === 'labels') return fixed([[0, 1]])
  if (ranges && (!wanted || kind === 'mask')) return fixed(ranges)
  const shown = kind === 'color' && !grayContent ? 3 : 1
  const readings = components.slice(0, shown).map(({ missing }, channel) => ({ channel, missing }))
  return derived(context, key, [histogramOf(context, image, readings, grayContent)], ([made]) => {
    return Float64Array.from(each(displayRange(given(made, Histogram))).flat())
  })
}
