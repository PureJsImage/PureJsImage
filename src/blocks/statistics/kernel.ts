import type { Scan, Tile } from '../../engine/types.ts'
import type { OperationJsonObject } from '../../operations/descriptor.ts'
import { clippedAdvice, Finding } from '../shared/findings.ts'
import { digitsNote, measured } from '../shared/measured.ts'
import { type Reading, readWindow, scratch } from '../shared/window.ts'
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
  readonly minimum: number
  readonly maximum: number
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
  let mean = 0
  let squares = 0
  return {
    add(tile: Tile) {
      const { samples } = readWindow(tile, tile, reading, 0, 0, buffer)
      // Sums of one tile first. Tiles always have the same size, so the digits never change.
      let n = 0
      let sum = 0
      for (let i = 0; i < samples.length; i++) {
        const value = samples[i] ?? 0
        if (Number.isNaN(value)) continue
        n++
        sum += value
        if (value < minimum) minimum = value
        if (value > maximum) {
          maximum = value
          atMaximum = 0
        }
        if (value === maximum) atMaximum++
      }
      count += samples.length
      if (!n) return
      const middle = sum / n
      let around = 0
      for (let i = 0; i < samples.length; i++) {
        const away = (samples[i] ?? 0) - middle
        if (!Number.isNaN(away)) around += away * away
      }
      const apart = middle - mean
      squares += around + (apart * apart * present * n) / (present + n)
      present += n
      mean += (apart * n) / present
    },
    finish: () => ({
      count,
      finiteCount: present,
      invalidCount: count - present,
      minimum: present ? minimum : Number.NaN,
      maximum: present ? maximum : Number.NaN,
      mean: present ? mean : Number.NaN,
      populationStandardDeviation: present ? Math.sqrt(squares / present) : Number.NaN,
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
  const { step, image, channel, missing, component } = measured(input, values, context)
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
    const { maximum, atMaximum, finiteCount } = given(made, Scanned).summary
    return new Finding('', clippedAdvice(maximum, atMaximum, finiteCount))
  })
  const notes = [...step.notes, ...digitsNote(image, context)]
  return { ...input, table, found, notes, ...(step.advice ? { advice: step.advice } : {}) }
}
