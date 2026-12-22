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
  const quality =
    start &&
    opened &&
    sampleQuality(at(0), start, opened, {
      share: last?.image.kind === 'mask',
      gray: Boolean(last?.advice?.some(({ kind }) => kind === 'gray')),
    })
  if (quality) facts.push({ step: 0, value: quality })
  for (let step = 1; step < trail.length; step++) {
    const before = trail[step - 1]
    const after = trail[step]
    if (!before || !after) continue
    const { image, layout, runs, table, found } = after
    const context = at(step)
    const add = (value: EngineValue<Finding>) => facts.push({ step, value })
    const area = read.area(image)
    if (image.kind === 'mask' && image !== before.image && area)
      add(
        markedShare(
          context,
          after,
          area,
          part !== undefined,
          // Objects cover less than half of nearly every image. A share can be large and right.
          steps.slice(step).some(({ definition: { gives } }) => gives === 'labels') ? 0.5 : 0.6,
        ),
      )
    if (!table || table === before.table) continue
    if (runs && image.kind === 'labels') {
      const apart =
        start?.image.kind === 'labels' ||
        steps.slice(0, step).some(({ block }) => block === 'split')
      if (!part || read.makes(runs)) add(objectSizes(context, layout, runs, table, apart))
    } else if (!part || read.makes(table)) add(rowNumbers(context, table))
    if (found && found !== before.found && (!part || read.makes(table))) add(found)
  }
  for (const { step, value } of trail.at(-1)?.counted ?? []) {
    const made = value(read)
    if (made) facts.push({ step, value: made })
  }
  return facts
}
