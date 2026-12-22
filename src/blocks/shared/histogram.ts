import { arrays } from '../../engine/tile.ts'
import type { EngineImage, Scan, Tile } from '../../engine/types.ts'
import type { OutputOptions } from '../../programs/types.ts'
import { type Context, derived, given, ownValue, type Range, type Step } from '../step.ts'
import type { Measured } from './measured.ts'
import { type Reading, readWindow, scratch } from './window.ts'

const bins = 65536

/**
 * How often each value occurs. Bin `i` holds values above `(first + i) * width`, up to and
 * including the next multiple of `width`. Whole numbers of up to 16 bits have a bin each.
 */
export class Histogram {
  readonly first: number
  readonly width: number
  readonly counts: Float64Array
  readonly sums: Float64Array
  readonly total: number
  readonly whole: boolean
  constructor(
    first: number,
    width: number,
    counts: Float64Array,
    sums: Float64Array,
    total: number,
    whole: boolean,
  ) {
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
export function countValues(readings: readonly Reading[], whole: boolean): Scan<Histogram> {
  let counts = new Float64Array(bins)
  let sums = new Float64Array(bins)
  let spareCounts = new Float64Array(bins)
  let spareSums = new Float64Array(bins)
  let first = 0
  let width = 0
  // The lowest and the highest bin in use, counted from zero.
  let low = 0
  let high = -1
  let total = 0
  const buffer = scratch()

  function widen(bottom: number, top: number, value: number) {
    if (!width) {
      // The finest width that keeps every multiple exact.
      const exponent = value ? Math.floor(Math.log2(Math.abs(value))) : -1022
      width = whole ? 1 : 2 ** Math.max(-1022, exponent - 52)
      first = Math.ceil(value / width) - 1
      low = high = first
      return
    }
    let step = 1
    const bin = (edge: number) => Math.ceil(edge / (width * step)) - 1
    while (bin(top) - bin(bottom) >= bins) step *= 2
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
    for (let i = 0; i < samples.length; i++) {
      const value = samples[i] ?? 0
      if (Number.isNaN(value)) continue
      let bin = width ? Math.ceil(value / width) - 1 : -1
      if (!width || bin < first || bin >= first + bins) {
        widen(Math.min(value, (low + 1) * width), Math.max(value, (high + 1) * width), value)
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
      for (const reading of readings) count(readWindow(tile, tile, reading, 0, 0, buffer).samples)
    },
    finish: () => new Histogram(first, width, counts, sums, total, whole),
  }
}

/** The upper end of a bin. Each of its values is at most this. */
const end = ({ first, width }: Histogram, bin: number) => (first + bin + 1) * width

const float = new Float64Array(1)
const bits = new BigInt64Array(float.buffer)
/** The next float64 above a value. */
function nextAbove(value: number) {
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
  let all = 0
  for (let i = 0; i < bins; i++) all += sums[i] ?? 0
  let count = 0
  let sum = 0
  let best = -1
  let level = 0
  for (let i = 0; i < bins; i++) {
    const here = counts[i] ?? 0
    if (!here) continue
    count += here
    sum += sums[i] ?? 0
    const value = end(histogram, i)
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

/** Percentiles 1 and 99, as black and white. */
export function displayRange({ counts, sums, total }: Histogram): Range {
  const at = (percent: number) => {
    const rank = Math.round((percent / 100) * (total - 1))
    let count = 0
    for (let i = 0; i < bins; i++) {
      const here = counts[i] ?? 0
      count += here
      if (here && count > rank) return (sums[i] ?? 0) / here
    }
    return 0
  }
  const pairs: readonly Range[] = [
    [at(1), at(99)],
    [at(0), at(100)],
  ]
  return pairs.find(([black, white]) => white > black) ?? [at(0), at(0) + 1]
}

/** One pass over some components of an image. */
function histogramOf(context: Context, image: EngineImage, readings: readonly Reading[]) {
  const whole = /^u?int(?:8|16)$/u.test(image.type)
  return ownValue(context, {
    key: `${image.key}:histogram ${readings.map(({ channel }) => channel).join()}`,
    needs: [],
    image,
    block: 256,
    bytes: histogramBytes,
    begin: () => countValues(readings, whole),
  })
}

/** The Otsu level of the whole image. */
export function levelOf(context: Context, { image, channel, missing }: Measured, below: boolean) {
  const histogram = histogramOf(context, image, [{ channel, missing }])
  const key = `${histogram.key}:otsu ${below ? 'below' : 'above'}`
  return derived(context, key, [histogram], ([made]) => otsu(given(made, Histogram), below))
}

/** The black and white that the opacity of a color has. */
const opaque = (type: EngineImage['type']): Range =>
  type.startsWith('float') ? [0, 1] : [0, 2 ** (8 * arrays[type].BYTES_PER_ELEMENT) - 1]

/**
 * Black and white of each component, one pair after the other. `wanted` is a pair in the unit of
 * the samples, or `auto` to measure them. Without it, measured samples are measured, and all others
 * have the range of their type.
 */
export function rangeOf(
  context: Context,
  { image, components, ranges }: Step,
  wanted?: OutputOptions['range'],
) {
  const { kind, type } = image
  const key = `${image.key}:range${wanted ? ` ${wanted}` : ''}`
  const fixed = (pairs: readonly Range[]) =>
    derived(context, key, [], () => Float64Array.from(pairs.flat()))
  /** One pair for all components, but not for the opacity. */
  const each = (range: Range) =>
    components.map((_, i) => (kind === 'color' && i === 3 ? (ranges?.[3] ?? opaque(type)) : range))
  if (wanted && wanted !== 'auto') return fixed(each(wanted))
  // Numbered objects have colors of their own.
  if (kind === 'labels') return fixed([[0, 1]])
  if (ranges && (!wanted || kind === 'mask')) return fixed(ranges)
  const shown = kind === 'color' ? 3 : 1
  const readings = components.slice(0, shown).map(({ missing }, channel) => ({ channel, missing }))
  return derived(context, key, [histogramOf(context, image, readings)], ([made]) => {
    return Float64Array.from(each(displayRange(given(made, Histogram))).flat())
  })
}
