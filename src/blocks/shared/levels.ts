import type { EngineValue, Scan, Tile } from '../../engine/types.ts'
import { invalidInput } from '../../errors.ts'
import { type Context, derived, given, ownValue } from '../step.ts'
import { binEnd, bins, Histogram, histogramOf, nextAbove, otsu } from './histogram.ts'
import type { Measured } from './measured.ts'
import { type Reading, readWindow, scratch } from './window.ts'

/**
 * The level with the least cross entropy between an image and its two groups (Li and Tam 1998).
 * Whole numbers stop when a round moves the level by at most a half, as scikit-image does.
 */
export function li(histogram: Histogram) {
  const { counts, sums, total, whole, width } = histogram
  if (!total) return 0
  let from = 0
  while (from < bins && !counts[from]) from++
  let to = bins
  while (to > from && !counts[to - 1]) to--
  let all = 0
  for (let i = from; i < to; i++) all += sums[i] ?? 0
  // Logarithms need positive numbers, so the lowest value becomes zero.
  const low = (sums[from] ?? 0) / (counts[from] ?? 1)
  if (from + 1 === to) return low
  let level = all / total - low
  for (let round = 0; round < 1000; round++) {
    let count = 0
    let sum = 0
    let i = from
    for (; i < to && binEnd(histogram, i) - low <= level; i++) {
      count += counts[i] ?? 0
      sum += sums[i] ?? 0
    }
    // The level lies inside this bin. Without its share, small moves of the level would be lost.
    const share = whole ? 0 : (level + low - binEnd(histogram, i)) / width + 1
    if (share > 0 && i < to) {
      const part = share * (counts[i] ?? 0)
      count += part
      sum += part * (level + low - (share * width) / 2)
    }
    if (!count || count === total) break
    const back = sum / count - low
    const front = (all - sum) / (total - count) - low
    if (!(back > 0)) break
    const next = (back - front) / (Math.log(back) - Math.log(front))
    const moved = Math.abs(next - level)
    level = next
    if (moved <= (whole ? 0.5 : 1e-12 * level)) break
  }
  return level + low
}

/** Triangle method. Find the bin furthest below the line from the longer tail to the peak. */
function triangle(histogram: Histogram) {
  const { counts, total } = histogram
  if (!total) return 0
  let left = 0
  let right = bins - 1
  while (left < right && !counts[left]) left++
  while (right > left && !counts[right]) right--
  let peak = left
  // A whole-number signal can also be stored in floats. Skip empty fractional bins.
  let step = Math.max(1, 1 / histogram.width)
  for (let i = left; i <= right; i++) {
    const count = counts[i] ?? 0
    if (!count) continue
    if (count > (counts[peak] ?? 0)) peak = i
    if (!Number.isInteger((histogram.sums[i] ?? 0) / count)) step = 1
  }
  const tail = peak - left < right - peak ? right : left
  const length = Math.abs(peak - tail)
  const height = counts[peak] ?? 0
  const direction = Math.sign(peak - tail)
  let best = -Infinity
  let cut = tail
  for (let i = 0; i < length; i += step) {
    const bin = tail + direction * i
    const distance = height * i - length * (counts[bin] ?? 0)
    if (distance > best) {
      best = distance
      cut = bin
    }
  }
  return binEnd(histogram, cut)
}

/** Turns a median distance into the standard deviation of normally distributed noise. */
const normal = 1.482602218505602
/** The same for a mean distance. */
const normalMean = Math.sqrt(Math.PI / 2)

/** The middle of the samples, and the standard deviation of the noise around it. */
export class Noise {
  readonly median: number
  readonly deviation: number
  constructor(median: number, deviation: number) {
    this.median = median
    this.deviation = deviation
  }
}

interface Bins {
  readonly counts: Float64Array
  readonly sums: Float64Array
  /** Samples below the first bin, and all samples. */
  readonly under: number
  readonly total: number
}

const valueAt = ({ counts, sums }: Bins, bin: number) => (sums[bin] ?? 0) / (counts[bin] ?? 1)

/** The median. An even number of samples has two in the middle, and the result lies between them. */
function middle(found: Bins) {
  const { counts, under, total } = found
  const at = (rank: number) => {
    let count = under
    for (let i = 0; i < bins; i++) {
      count += counts[i] ?? 0
      if (count > rank) return valueAt(found, i)
    }
    return 0
  }
  return (at(Math.floor((total - 1) / 2)) + at(Math.floor(total / 2))) / 2
}

/** The median distance from `centre`. Walks from there to both sides. */
function middleDistance(found: Bins, centre: number) {
  const { counts, total } = found
  let right = 0
  while (right < bins && !(counts[right] && valueAt(found, right) >= centre)) right++
  let left = right - 1
  const distance = (bin: number) =>
    bin < 0 || bin >= bins ? Number.POSITIVE_INFINITY : Math.abs(valueAt(found, bin) - centre)
  const skip = () => {
    while (left >= 0 && !counts[left]) left--
    while (right < bins && !counts[right]) right++
  }
  let count = 0
  let last = 0
  const upTo = (rank: number) => {
    while (count <= rank) {
      skip()
      const near = distance(left) < distance(right) ? left-- : right++
      if (near < 0 || near >= bins) break
      last = Math.abs(valueAt(found, near) - centre)
      count += counts[near] ?? 0
    }
    return last
  }
  return (upTo(Math.floor((total - 1) / 2)) + upTo(Math.floor(total / 2))) / 2
}

function meanDistance(found: Bins, centre: number) {
  let sum = 0
  for (let i = 0; i < bins; i++) {
    const count = found.counts[i]
    if (count) sum += Math.abs((found.sums[i] ?? 0) - count * centre)
  }
  return sum / found.total
}

/** With more than half of the samples equal, the median distance is zero and says nothing. */
const noiseFrom = (median: number, distance: number, coarse: Bins) =>
  new Noise(median, distance ? normal * distance : normalMean * meanDistance(coarse, median))

const binsOf = ({ counts, sums, total }: Histogram): Bins => ({ counts, sums, total, under: 0 })

/** Bins that are as wide as their data needs cannot resolve the noise when a few samples are extreme. */
function countNear(histogram: Histogram, reading: Reading): Scan<Noise> {
  const coarse = binsOf(histogram)
  const { total, width } = histogram
  const centre = total ? middle(coarse) : 0
  const reach = (total ? middleDistance(coarse, centre) : 0) + 4 * width
  const low = centre - reach
  const scale = bins / (2 * reach)
  const counts = new Float64Array(bins)
  const sums = new Float64Array(bins)
  let under = 0
  const buffer = scratch()
  return {
    add(tile: Tile) {
      const { samples } = readWindow(tile, tile, reading, 0, 0, buffer, histogram.origin)
      for (let i = 0; i < samples.length; i++) {
        const value = samples[i] ?? 0
        const bin = Math.floor((value - low) * scale)
        if (bin < 0) under++
        else if (bin < bins) {
          counts[bin] = (counts[bin] ?? 0) + 1
          // Small numbers keep their digits when many of them are added.
          sums[bin] = (sums[bin] ?? 0) + (value - centre)
        }
      }
    },
    finish() {
      if (!total) return new Noise(0, 0)
      const fine: Bins = { counts, sums, under, total }
      const median = middle(fine)
      return noiseFrom(median + centre, middleDistance(fine, median), coarse)
    },
  }
}

/**
 * The median of the image and its noise: the median distance of a sample from that median, times
 * 1.4826. When more than half of the samples are equal, the mean distance times 1.2533 is used.
 */
function noiseOf(
  context: Context,
  { image, channel, missing }: Measured,
  histogram: EngineValue<Histogram>,
): EngineValue<Noise> {
  const reading = { channel, missing }
  const key = `${histogram.key}:noise`
  if (/^u?int(?:8|16)$/u.test(image.type))
    return derived(context, key, [histogram], ([made]) => {
      const found = binsOf(given(made, Histogram))
      if (!found.total) return new Noise(0, 0)
      const median = middle(found)
      return noiseFrom(median, middleDistance(found, median), found)
    })
  return ownValue(context, {
    key,
    needs: [histogram],
    image,
    block: 256,
    bytes: 2 * bins * 8,
    begin: ([made]) => countNear(given(made, Histogram), reading),
  })
}

export type Rule = 'otsu' | 'li' | 'triangle' | { readonly deviations: number }

/** Round toward the unmarked side so a strict test still selects the same samples. */
function cutoff(origin: number | bigint, delta: number, below: boolean) {
  const value = Number(origin) + delta
  if (!Number.isFinite(value))
    throw invalidInput(
      'The automatic threshold is not finite. Rescale the samples or set a numeric threshold.',
    )
  if (typeof origin === 'bigint') {
    const exact = origin + BigInt(below ? Math.ceil(delta) : Math.floor(delta))
    const rounded = Number(exact)
    return Number.isSafeInteger(rounded) ? rounded : exact
  }
  // Recover the rounding error of the sum, including when the offset is larger than the signal.
  const added = value - origin
  const error = origin - (value - added) + (delta - added)
  const level =
    below && error > 0 ? nextAbove(value) : !below && error < 0 ? -nextAbove(-value) : value
  if (!Number.isFinite(level))
    throw invalidInput('The automatic threshold is not finite. Rescale the samples.')
  return level
}

/** One level for the whole image. */
export function levelOf(
  context: Context,
  chosen: Measured,
  rule: Rule,
  below: boolean,
): EngineValue<number | bigint> {
  const { image, channel, missing } = chosen
  const histogram = histogramOf(context, image, [{ channel, missing }])
  if (typeof rule === 'object') {
    const noise = noiseOf(context, chosen, histogram)
    const away = below ? -rule.deviations : rule.deviations
    return derived(context, `${noise.key}:${away} ${below}`, [noise, histogram], ([made, bins]) => {
      const { median, deviation } = given(made, Noise)
      return cutoff(given(bins, Histogram).origin, median + away * deviation, below)
    })
  }
  const key = `${histogram.key}:${rule} ${below ? 'below' : 'above'}`
  return derived(context, key, [histogram], ([made]) => {
    const found = given(made, Histogram)
    const cut =
      rule === 'otsu' ? otsu(found, below) : rule === 'triangle' ? triangle(found) : li(found)
    const level =
      below && rule !== 'otsu' ? (found.whole ? Math.floor(cut) + 1 : nextAbove(cut)) : cut
    return cutoff(found.origin, level, below)
  })
}
