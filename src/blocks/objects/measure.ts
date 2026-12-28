import { is64Bit } from '../../engine/tile.ts'
import type { EngineValue, SampleType, Tile } from '../../engine/types.ts'
import { remainder } from '../../sample-sum.ts'
import { clippedAdvice, Finding } from '../shared/findings.ts'
import { integerMean } from '../shared/integer-mean.ts'
import { measured } from '../shared/measured.ts'
import { Runs } from '../shared/runs.ts'
import { type Reading, readWindow, scratch } from '../shared/window.ts'
import { type Advice, type Context, derived, given, ownValue, type Step } from '../step.ts'
import { Table } from '../table.ts'

/** The samples of another image inside each object. */
class Brightness {
  readonly counts: Float64Array
  readonly narrow?: {
    corrections: Float64Array
    sums: Float64Array
    minima: Float64Array
    maxima: Float64Array
  }
  readonly wide?: {
    low: BigUint64Array
    high: BigInt64Array
    minima: BigInt64Array | BigUint64Array
    maxima: BigInt64Array | BigUint64Array
  }
  top: number | bigint = Number.NEGATIVE_INFINITY
  atTop = 0
  constructor(objects: number, type: SampleType) {
    this.counts = new Float64Array(objects)
    if (type === 'int64' || type === 'uint64') {
      const Type = type === 'int64' ? BigInt64Array : BigUint64Array
      this.wide = {
        low: new BigUint64Array(objects),
        high: new BigInt64Array(objects),
        minima: new Type(objects),
        maxima: new Type(objects),
      }
    } else {
      this.narrow = {
        corrections: new Float64Array(objects),
        sums: new Float64Array(objects),
        minima: new Float64Array(objects).fill(Number.POSITIVE_INFINITY),
        maxima: new Float64Array(objects).fill(Number.NEGATIVE_INFINITY),
      }
    }
  }
}

/** A signed 128-bit sum per object. Keep it in two words between runs and tiles. */
function total({ low, high }: NonNullable<Brightness['wide']>, i: number) {
  return ((high[i] ?? 0n) << 64n) + (low[i] ?? 0n)
}

/** Add the samples of a tile to the objects under them. Missing samples are left out. */
function collect(
  { first, from, to, object }: Runs,
  { x, y, width, height, data, channels, stride }: Tile,
  { channel, missing }: Reading,
  samples: Float64Array | undefined,
  found: Brightness,
) {
  const { wide, narrow, counts } = found
  let { top, atTop } = found
  const right = x + width
  for (let row = 0; row < height; row++) {
    const end = first[y + row + 1] ?? 0
    // Find the first run that ends behind the left edge.
    let low = first[y + row] ?? 0
    let high = end
    while (low < high) {
      const middle = (low + high) >> 1
      if ((to[middle] ?? 0) <= x) low = middle + 1
      else high = middle
    }
    const line = row * width - x
    for (let run = low; run < end && (from[run] ?? 0) < right; run++) {
      const i = (object[run] ?? 0) - 1
      const last = line + Math.min(right, to[run] ?? 0)
      const start = line + Math.max(x, from[run] ?? 0)
      let count = counts[i] ?? 0
      if (wide && is64Bit(data)) {
        let sum = total(wide, i)
        let least = wide.minima[i] ?? 0n
        let most = wide.maxima[i] ?? 0n
        for (
          let at = start, j = row * stride + (start - row * width) * channels + channel;
          at < last;
          at++, j += channels
        ) {
          const sample = data[j] ?? 0n
          if (missing.length && missing.includes(sample)) continue
          if (!count || sample < least) least = sample
          if (!count || sample > most) most = sample
          if (sample > top) {
            top = sample
            atTop = 0
          }
          if (sample === top) atTop++
          sum += sample
          count++
        }
        wide.low[i] = sum
        wide.high[i] = sum >> 64n
        wide.minima[i] = least
        wide.maxima[i] = most
        counts[i] = count
        continue
      }
      if (!narrow || !samples) continue
      const { sums, corrections, minima, maxima } = narrow
      let sum = sums[i] ?? 0
      let correction = corrections[i] ?? 0
      let least = minima[i] ?? 0
      let most = maxima[i] ?? 0
      for (let at = start; at < last; at++) {
        const sample = samples[at] ?? 0
        if (Number.isNaN(sample)) continue
        const next = sum + sample
        correction += remainder(sum, sample, next)
        sum = next
        count++
        if (sample < least) least = sample
        if (sample > most) most = sample
        if (sample > top) {
          top = sample
          atTop = 0
        }
        if (sample === top) atTop++
      }
      corrections[i] = correction
      sums[i] = sum
      counts[i] = count
      minima[i] = least
      maxima[i] = most
    }
  }
  found.top = top
  found.atTop = atTop
}

/** Add the mean, the smallest and the largest sample of `other` inside each object to its row. */
export function measure(
  context: Context,
  key: string,
  runs: EngineValue<Runs>,
  shapes: EngineValue<Table>,
  other: Step,
) {
  const { image, channel, missing, component, range } = measured(other, {}, context)
  const reading: Reading = { channel, missing }
  const brightness = ownValue(context, {
    key: `${key}:brightness`,
    needs: [runs],
    image,
    block: 256,
    bytes: 0,
    begin([made], grow) {
      const objects = given(made, Runs)
      grow(objects.count * 5 * 8)
      const found = new Brightness(objects.count, image.type)
      const buffer = scratch()
      return {
        add: (tile) =>
          collect(
            objects,
            tile,
            reading,
            found.wide ? undefined : readWindow(tile, tile, reading, 0, 0, buffer).samples,
            found,
          ),
        finish: () => found,
      }
    },
  })
  const table = derived(context, `${key}:measured`, [shapes, brightness], ([one, two], grow) => {
    const { rowCount, columns, axes } = given(one, Table)
    const { wide, narrow, counts } = given(two, Brightness)
    const { unit } = component
    const column = (
      name: string,
      values: Float64Array,
      integers?: BigInt64Array | BigUint64Array,
    ) => ({
      name,
      values,
      ...(integers ? { integers } : {}),
      ...(unit ? { unit } : {}),
    })
    if (wide) {
      grow(rowCount * 4 * 8)
      const { minima, maxima } = wide
      const means =
        minima instanceof BigInt64Array ? new BigInt64Array(rowCount) : new BigUint64Array(rowCount)
      const mean = counts.map((count, i) => {
        if (!count) return NaN
        const sum = total(wide, i)
        const n = BigInt(count)
        if (sum % n) return integerMean(sum, count)
        const value = sum / n
        means[i] = value
        return Number(value)
      })
      const numbers = (values: BigInt64Array | BigUint64Array) =>
        counts.map((n, i) => (n ? Number(values[i]) : NaN))
      return new Table(
        rowCount,
        [
          ...columns,
          column('mean', mean, means),
          column('min', numbers(minima), minima),
          column('max', numbers(maxima), maxima),
        ],
        axes,
      )
    }
    if (!narrow) throw new Error('Missing object measurements')
    const { sums, corrections, minima, maxima } = narrow
    const present = (values: Float64Array) => values.map((v, i) => (counts[i] ? v : NaN))
    return new Table(
      rowCount,
      [
        ...columns,
        column(
          'mean',
          sums.map((sum, i) => (sum + (corrections[i] ?? 0)) / (counts[i] ?? 0)),
        ),
        column('min', present(minima)),
        column('max', present(maxima)),
      ],
      axes,
    )
  })
  const found = derived(context, `${key}:clipped`, [brightness], ([made]) => {
    const { top, atTop, counts } = given(made, Brightness)
    return new Finding(
      '',
      clippedAdvice(
        Number(top),
        atTop,
        counts.reduce((sum, value) => sum + value, 0),
        image.type,
        range?.[1],
      ),
    )
  })
  const { step, block } = context
  const advice: Advice[] =
    other.image.kind === 'color'
      ? [
          {
            kind: 'gray',
            text: `Step ${step} (${block}) measured the colors of "measure" as gray. Use component on that image for red, green or blue.`,
          },
        ]
      : []
  return { table, found, advice }
}
