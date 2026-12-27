import type { EngineValue, SampleType, Tile } from '../../engine/types.ts'
import { remainder } from '../../sample-sum.ts'
import { clippedAdvice, Finding } from '../shared/findings.ts'
import { digitsNote, measured } from '../shared/measured.ts'
import { Runs } from '../shared/runs.ts'
import { difference, meanOf, type Reading, readWindow, scratch } from '../shared/window.ts'
import { type Advice, type Context, derived, given, ownValue, type Step } from '../step.ts'
import { Table } from '../table.ts'

/** The samples of another image inside each object. */
class Brightness {
  /** First integer for wide samples, or the rounding correction for other samples. */
  readonly origins: Float64Array | BigInt64Array | BigUint64Array
  readonly sums: Float64Array
  readonly counts: Float64Array
  readonly minima: Float64Array
  readonly maxima: Float64Array
  /** The largest sample in all objects, and how many samples have it. */
  top = Number.NEGATIVE_INFINITY
  atTop = 0
  constructor(objects: number, type: SampleType) {
    const Type =
      type === 'int64' ? BigInt64Array : type === 'uint64' ? BigUint64Array : Float64Array
    this.origins = new Type(objects)
    this.sums = new Float64Array(objects)
    this.counts = new Float64Array(objects)
    this.minima = new Float64Array(objects).fill(Number.POSITIVE_INFINITY)
    this.maxima = new Float64Array(objects).fill(Number.NEGATIVE_INFINITY)
  }
}

/** Add the samples of a tile to the objects under them. Missing samples are left out. */
function collect(
  { first, from, to, object }: Runs,
  { x, y, width, height, data, channels, stride }: Tile,
  channel: number,
  samples: Float64Array,
  found: Brightness,
) {
  const { origins, sums, counts, minima, maxima } = found
  const wide = data instanceof BigInt64Array || data instanceof BigUint64Array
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
      let sum = sums[i] ?? 0
      let count = counts[i] ?? 0
      let origin = origins[i] ?? 0
      let least = minima[i] ?? 0
      let most = maxima[i] ?? 0
      for (let at = line + Math.max(x, from[run] ?? 0); at < last; at++) {
        const sample = samples[at] ?? 0
        if (Number.isNaN(sample)) continue
        const value = wide
          ? (data[row * stride + (at - row * width) * channels + channel] ?? 0n)
          : sample
        if (wide) {
          if (!count) origins[i] = origin = value
          sum += difference(value, origin)
        } else {
          const next = sum + sample
          origin = Number(origin) + remainder(sum, sample, next)
          sum = next
        }
        count++
        if (sample < least) least = sample
        if (sample > most) most = sample
        if (sample > top) {
          top = sample
          atTop = 0
        }
        if (sample === top) atTop++
      }
      if (!wide) origins[i] = origin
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
            channel,
            readWindow(tile, tile, reading, 0, 0, buffer).samples,
            found,
          ),
        finish: () => found,
      }
    },
  })
  const table = derived(context, `${key}:measured`, [shapes, brightness], ([one, two]) => {
    const { rowCount, columns, axes } = given(one, Table)
    const { origins, sums, counts, minima, maxima } = given(two, Brightness)
    const { unit } = component
    const column = (name: string, values: Float64Array) => ({
      name,
      // An object without a sample has no answer.
      values: values.map((value, i) => (counts[i] ? value : Number.NaN)),
      ...(unit ? { unit } : {}),
    })
    return new Table(
      rowCount,
      [
        ...columns,
        column(
          'mean',
          sums.map((sum, i) => {
            const origin = origins[i] ?? 0
            const count = counts[i] ?? 0
            return typeof origin === 'bigint' ? meanOf(origin, sum, count) : (sum + origin) / count
          }),
        ),
        column('min', minima),
        column('max', maxima),
      ],
      axes,
    )
  })
  const found = derived(context, `${key}:clipped`, [brightness], ([made]) => {
    const { top, atTop, counts } = given(made, Brightness)
    return new Finding(
      '',
      clippedAdvice(
        top,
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
  return { table, found, notes: digitsNote(image, context), advice }
}
