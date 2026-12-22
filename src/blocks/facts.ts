import type { EngineValue } from '../engine/types.ts'
import type { ProgramStep } from './check.ts'
import {
  type Finding,
  markedShare,
  objectSizes,
  readBy,
  rowNumbers,
  sampleQuality,
} from './shared/findings.ts'
import type { Context, Step } from './step.ts'

export interface Fact {
  /** 0 is the input. Steps count from 1. */
  readonly step: number
  readonly value: EngineValue<Finding>
}

/**
 * What the report says about each step. Every fact is found while `wanted` is made, from pixels
 * that it reads anyway, so none needs a pass of its own.
 */
export function factsOf(
  trail: readonly Step[],
  steps: readonly ProgramStep[],
  wanted: readonly EngineValue[],
): readonly Fact[] {
  const facts: Fact[] = []
  const at = (step: number): Context => ({
    step,
    block: steps[step - 1]?.block ?? 'open',
    images: new Map(),
  })
  const read = readBy(wanted)
  const [start] = trail
  const measures = steps.some(({ definition: { table, gives } }) => table || gives === 'mask')
  const part = start && measures ? read.area(start.image) : undefined
  const quality = start && part && sampleQuality(at(0), start, part)
  if (quality) facts.push({ step: 0, value: quality })
  for (let step = 1; step < trail.length; step++) {
    const before = trail[step - 1]
    const after = trail[step]
    if (!before || !after) continue
    const { image, layout, runs, table } = after
    const context = at(step)
    const add = (value: EngineValue<Finding>) => facts.push({ step, value })
    const part = read.area(image)
    if (image.kind === 'mask' && image !== before.image && part)
      add(markedShare(context, after, part))
    if (!table || table === before.table) continue
    // Sizes come from the parts of rows, and only when the result finds all objects.
    if (runs && image.kind === 'labels') {
      if (read.makes(runs)) add(objectSizes(context, layout, runs))
    } else if (read.makes(table)) add(rowNumbers(context, table))
  }
  for (const { step, value } of trail.at(-1)?.found ?? []) {
    const made = value(read)
    if (made) facts.push({ step, value: made })
  }
  return facts
}
