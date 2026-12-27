import type { Tile } from '../../engine/types.ts'
import { integerMean } from '../shared/integer-mean.ts'
import type { Reading } from '../shared/window.ts'
import type { Summary } from './kernel.ts'

/** The square root of the exact variance, rounded once at the same scale as integerMean. */
function deviation(square: bigint, n: bigint) {
  if (!n || !square) return { value: n ? 0 : NaN }
  const scaled = (square << 216n) / (n * n)
  // Start near the root. The first Newton step is at or above its integer part.
  let root = BigInt(Math.sqrt(Number(scaled)))
  root = (root + scaled / root) >> 1n
  while (root * root > scaled) root = (root + scaled / root) >> 1n
  const exact = (root * n) ** 2n === square << 216n
  return {
    value: Number(exact ? root : root | 1n) / 2 ** 108,
    ...(exact && root % (1n << 108n) === 0n ? { whole: root >> 108n } : {}),
  }
}

/** The sum and sum of squares fit in 117 and 181 bits even at the largest safe count. */
export class IntegerStatistics {
  count = 0
  present = 0
  minimum = 0n
  maximum = 0n
  hits = 0
  sum = 0n
  squares = 0n

  add(
    { stride, channels, width, height }: Tile,
    data: BigInt64Array | BigUint64Array,
    { channel, missing }: Reading,
  ) {
    this.count += width * height
    let { present, minimum, maximum, hits, sum, squares } = this
    for (let y = 0; y < height; y++) {
      let at = y * stride + channel
      for (let x = 0; x < width; x++, at += channels) {
        const sample = data[at] ?? 0n
        if (missing.length && missing.includes(sample)) continue
        if (!present || sample < minimum) minimum = sample
        if (!present || sample > maximum) {
          maximum = sample
          hits = 0
        }
        if (sample === maximum) hits++
        present++
        sum += sample
        squares += sample * sample
      }
    }
    this.present = present
    this.minimum = minimum
    this.maximum = maximum
    this.hits = hits
    this.sum = sum
    this.squares = squares
  }

  finish(): Summary {
    const { count, present, minimum, maximum, hits, sum, squares } = this
    const n = BigInt(present)
    const spread = deviation(squares * n - sum * sum, n)
    const mean = present && sum % n === 0n ? sum / n : undefined
    return {
      count,
      finiteCount: present,
      invalidCount: count - present,
      min: present ? Number(minimum) : NaN,
      max: present ? Number(maximum) : NaN,
      mean: mean === undefined ? integerMean(sum, present) : Number(mean),
      populationStandardDeviation: spread.value,
      atMaximum: hits,
      integers: {
        populationStandardDeviation: spread.whole ?? 0n,
        min: minimum,
        max: maximum,
        mean: mean ?? 0n,
      },
    }
  }
}
