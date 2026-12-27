import { is64Bit } from '../../engine/tile.ts'
import type { Scan, Tile } from '../../engine/types.ts'
import type { OperationJsonObject } from '../../operations/descriptor.ts'
import { SampleSum } from '../../sample-sum.ts'
import { clippedAdvice, Finding } from '../shared/findings.ts'
import { measured } from '../shared/measured.ts'
import { type Reading, Reference, readWindow, scratch } from '../shared/window.ts'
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
import { IntegerStatistics } from './integers.ts'

export interface Summary {
  readonly integers?: Readonly<Record<string, bigint>>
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
  let integers: IntegerStatistics | undefined
  let count = 0
  let present = 0
  let minimum = Number.POSITIVE_INFINITY
  let maximum = Number.NEGATIVE_INFINITY
  let atMaximum = 0
  const origin = new Reference()
  const exact = new SampleSum()
  let sum = 0
  let squares = 0
  let scale = 1
  return {
    add(tile: Tile) {
      const { data } = tile
      if (is64Bit(data)) {
        integers ??= new IntegerStatistics()
        integers.add(tile, data, reading)
        return
      }
      const shift = Number(origin.find(tile, reading))
      const samples =
        !reading.missing.length &&
        tile.channels === 1 &&
        tile.stride === tile.width &&
        data.length === tile.width * tile.height
          ? data
          : readWindow(tile, tile, reading, 0, 0, buffer).samples
      count += samples.length
      // Keep the shifted sum for variance. Subtracting the origin can erase a small sample from the mean.
      let total = sum
      let squared = squares
      let low = minimum
      let high = maximum
      let hits = atMaximum
      let n = present
      // The sum of 4096 whole numbers fits in 53 bits. A float32 has 24 bits, so the same is true
      // for samples within 16 binary orders of magnitude.
      for (let start = 0; start < samples.length; start += 4096) {
        const end = Math.min(samples.length, start + 4096)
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

        const wide =
          data instanceof Float32Array && Math.max(-low, high) * (end - start) > smallest * 2 ** 28
        if (wide || data instanceof Float64Array)
          for (let i = start; i < end; i++) {
            const value = samples[i] ?? 0
            if (Number.isFinite(value)) exact.add(value)
          }
        else exact.add(raw)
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
    finish: () =>
      integers
        ? integers.finish()
        : {
            count,
            finiteCount: present,
            invalidCount: count - present,
            min: present ? minimum : Number.NaN,
            max: present ? maximum : Number.NaN,
            mean: present ? exact.mean(present) : Number.NaN,
            populationStandardDeviation:
              present && Number.isFinite(sum)
                ? scale * Math.sqrt(Math.max(0, squares / present - (sum / present / scale) ** 2))
                : Number.NaN,
            atMaximum,
          },
  }
}

function statisticsTable(
  { atMaximum: _, integers, ...summary }: Summary,
  layout: Layout,
  area: ReturnType<typeof wholeArea>,
  unit?: string,
) {
  const rectangle = sourceArea(layout, area)
  const column = (name: string, value: number, unit?: string): TableColumn => ({
    name,
    values: Float64Array.of(value),
    ...(integers?.[name] !== undefined && Number.isFinite(value)
      ? {
          integers:
            value < 0 ? BigInt64Array.of(integers[name]) : BigUint64Array.of(integers[name]),
        }
      : {}),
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
  return {
    ...input,
    table,
    found,
    notes: step.notes,
    ...(step.advice ? { advice: step.advice } : {}),
  }
}
