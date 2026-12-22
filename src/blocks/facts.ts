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
 * What the report says about each step. The facts depend on the steps alone, so a table, a picture
 * and a file of the same steps have the same report. They come from the pixels that the last image
 * and the tables need. `part` is what a result makes that shows only a part of the image. Then the
 * facts are about the pixels that it reads, because the others can be many.
 */
export function factsOf(
  trail: readonly Step[],
  steps: readonly ProgramStep[],
  part?: readonly EngineValue[],
): readonly Fact[] {
  const facts: Fact[] = []
  const at = (step: number): Context => ({
    step,
    block: steps[step - 1]?.block ?? 'open',
    images: new Map(),
  })
  const last = trail.at(-1)
  const tables = trail.flatMap(({ table }) => table ?? [])
  const read = readBy(
    part ?? (last ? [{ key: 'the last image', needs: tables, image: last.image }] : []),
  )
  const [start] = trail
  const measures = steps.some(({ definition: { table, gives } }) => table || gives === 'mask')
  const opened = start && measures ? read.area(start.image) : undefined
  const quality = start && opened && sampleQuality(at(0), start, opened)
  if (quality) facts.push({ step: 0, value: quality })
  for (let step = 1; step < trail.length; step++) {
    const before = trail[step - 1]
    const after = trail[step]
    if (!before || !after) continue
    const { image, layout, runs, table } = after
    const context = at(step)
    const add = (value: EngineValue<Finding>) => facts.push({ step, value })
    const area = read.area(image)
    if (image.kind === 'mask' && image !== before.image && area)
      add(markedShare(context, after, area, part !== undefined))
    if (!table || table === before.table) continue
    if (runs && image.kind === 'labels') {
      if (!part || read.makes(runs)) add(objectSizes(context, layout, runs))
    } else if (!part || read.makes(table)) add(rowNumbers(context, table))
  }
  for (const { step, value } of trail.at(-1)?.found ?? []) {
    const made = value(read)
    if (made) facts.push({ step, value: made })
  }
  return facts
}
