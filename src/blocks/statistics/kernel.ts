import type { Scan, Tile } from '../../engine/types.ts'
import type { OperationJsonObject } from '../../operations/descriptor.ts'
import { SampleSum } from '../../sample-sum.ts'
import { clippedAdvice, Finding } from '../shared/findings.ts'
import { digitsNote, measured } from '../shared/measured.ts'
import { meanOf, type Reading, Reference, readWindow, scratch } from '../shared/window.ts'
import {
  type Context,
  derived,
  given,
  type Layout,
  ownValue,
  type Step,
  sourceArea,
  stepKey,
  wholeArea,
} from '../step.ts'
import { Table, type TableColumn } from '../table.ts'

export interface Summary {
  readonly count: number
  readonly finiteCount: number
  readonly invalidCount: number
  readonly min: number
  readonly max: number
  readonly mean: number
  readonly populationStandardDeviation: number
  /** How many samples have the largest value. */
  readonly atMaximum: number
}

class Scanned {
  readonly summary: Summary
  constructor(summary: Summary) {
    this.summary = summary
  }
}

/** Measure the samples that are present. Without any, only the counts have a value. */
export function summarize(reading: Reading): Scan<Summary> {
  const buffer = scratch()
  let count = 0
  let present = 0
  let minimum = Number.POSITIVE_INFINITY
  let maximum = Number.NEGATIVE_INFINITY
  let atMaximum = 0
  const origin = new Reference()
  let unshifted: SampleSum | undefined
  let sum = 0
  let squares = 0
  let scale = 1
  return {
    add(tile: Tile) {
      const base = origin.find(tile, reading)
      // Compare numeric extrema in their original units even if the range exceeds 53 bits.
      const integer = typeof base === 'bigint'
      const shift = integer ? 0 : base
      const { data } = tile
      const samples =
        !reading.missing.length &&
        tile.channels === 1 &&
        tile.stride === tile.width &&
        data.length === tile.width * tile.height &&
        !(data instanceof BigUint64Array || data instanceof BigInt64Array)
          ? data
          : readWindow(tile, tile, reading, 0, 0, buffer, integer ? base : 0).samples
      count += samples.length
      // Keep the shifted sum for variance. Subtracting the origin can erase a small sample from the mean.
      let total = sum
      let squared = squares
      let low = minimum
      let high = maximum
      let hits = atMaximum
      let n = present
      // A float32 has 24 significant bits. With 4096 samples, a range of 16 binary
      // orders of magnitude still fits within 53 bits.
      const singlePrecision = data instanceof Float32Array
      if (
        singlePrecision ||
        data instanceof Float64Array ||
        data instanceof Int32Array ||
        data instanceof Uint32Array
      )
        unshifted ??= new SampleSum()
      const length = samples.length
      const group = singlePrecision ? 4096 : length
      for (let start = 0; start < length; start += group) {
        const end = Math.min(length, start + group)
        let raw = 0
        let smallest = Infinity
        for (let i = start; i < end; i++) {
          const value = Number(samples[i])
          if (!Number.isFinite(value)) continue
          n++
          const delta = value - shift
          total += delta
          raw += value
          if (value && Math.abs(value) < smallest) smallest = Math.abs(value)
          squared += delta * delta
          if (value < low) low = value
          if (value >= high) {
            hits = value === high ? hits + 1 : 1
            high = value
          }
        }

        if (!unshifted) continue
        const bound = Math.max(-low, high) * (end - start)
        if (
          singlePrecision
            ? bound <= smallest * 2 ** 28
            : !(data instanceof Float64Array) && bound <= Number.MAX_SAFE_INTEGER
        )
          unshifted.add(raw)
        else
          for (let i = start; i < end; i++) {
            const value = samples[i] ?? 0
            if (Number.isFinite(value)) unshifted.add(value)
          }
      }
      if (n === present) return
      minimum = low
      maximum = high
      atMaximum = hits
      present = n
      sum = total
      // Only extreme float64 values need rescaling before squaring.
      const largest = Math.max(shift - minimum, maximum - shift)
      // A power of two moves the exponent without rounding the sums of earlier tiles.
      const unit =
        largest && (largest < 1e-140 || largest > 1e140)
          ? 2 ** Math.min(1023, Math.max(-1022, Math.floor(Math.log2(largest))))
          : 1
      if (unit !== 1 || scale !== 1) {
        squared = squares * (scale / unit) * (scale / unit)
        scale = unit
        for (let i = 0; i < samples.length; i++) {
          const value = ((samples[i] ?? 0) - shift) / unit
          if (Number.isFinite(value)) squared += value * value
        }
      }
      squares = squared
    },
    finish: () => ({
      count,
      finiteCount: present,
      invalidCount: count - present,
      min: present
        ? typeof origin.value === 'bigint'
          ? origin.restore(minimum)
          : minimum
        : Number.NaN,
      max: present
        ? typeof origin.value === 'bigint'
          ? origin.restore(maximum)
          : maximum
        : Number.NaN,
      mean: present
        ? (unshifted?.mean(present) ?? meanOf(origin.value ?? 0, sum, present))
        : Number.NaN,
      populationStandardDeviation:
        present && Number.isFinite(sum)
          ? scale * Math.sqrt(Math.max(0, squares / present - (sum / present / scale) ** 2))
          : Number.NaN,
      atMaximum,
    }),
  }
}

function statisticsTable(
  { atMaximum: _, ...summary }: Summary,
  layout: Layout,
  area: ReturnType<typeof wholeArea>,
  unit?: string,
) {
  const rectangle = sourceArea(layout, area)
  const column = (name: string, value: number, unit?: string): TableColumn => ({
    name,
    values: Float64Array.of(value),
    ...(unit ? { unit } : {}),
  })
  return new Table(
    1,
    [
      ...(['x', 'y', 'width', 'height'] as const).map((name) =>
        column(name, rectangle[name], 'pixel'),
      ),
      ...Object.entries(summary).map(([name, value]) =>
        column(name, value, name.endsWith('ount') ? undefined : unit),
      ),
    ],
    [layout.axes[0].id, layout.axes[1].id],
  )
}

/** Measure one component. The image goes on to the next step. */
export function connect(input: Step, values: OperationJsonObject, context: Context): Step {
  const { step, image, channel, missing, component, range } = measured(input, values, context)
  const { layout } = input
  const area = wholeArea(image)
  const key = stepKey(input, context, values)
  const scanned = ownValue(context, {
    key: `${key}:summary`,
    needs: [],
    image,
    block: 256,
    bytes: 0,
    begin() {
      const scan = summarize({ channel, missing })
      return {
        ...scan,
        finish: async () => new Scanned(await scan.finish()),
      }
    },
  })
  const table = derived(context, `${key}:table`, [scanned], ([made]) =>
    statisticsTable(given(made, Scanned).summary, layout, area, component.unit),
  )
  const found = derived(context, `${key}:clipped`, [scanned], ([made]) => {
    const { max, atMaximum, finiteCount } = given(made, Scanned).summary
    return new Finding('', clippedAdvice(max, atMaximum, finiteCount, image.type, range?.[1]))
  })
  const notes = [...step.notes, ...digitsNote(image, context)]
  return { ...input, table, found, notes, ...(step.advice ? { advice: step.advice } : {}) }
}
