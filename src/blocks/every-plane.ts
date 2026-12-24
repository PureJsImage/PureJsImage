import { invalidInput } from '../errors.ts'
import { planesError } from './connect.ts'
import type { Context, Step } from './step.ts'

/** Run a step on each plane of a stack. A stack as a second image gives the plane at that place. */
export async function onEveryPlane(
  input: Step,
  { axes, steps }: NonNullable<Step['planes']>,
  context: Context,
  run: (plane: Step, context: Context) => Step | Promise<Step>,
): Promise<Step> {
  const { images, others } = context
  for (const [id, { planes }] of others ?? [])
    if (planes && planes.steps.length !== steps.length) throw planesError(planes, id)
  const made = steps.map((plane, i) => {
    const same = (all: ReadonlyMap<string, Step>) =>
      new Map(Array.from(all, ([id, step]) => [id, step.planes?.steps[i] ?? step]))
    return run(plane, {
      ...context,
      images: same(images),
      ...(others ? { others: same(others) } : {}),
    })
  })
  return everyPlane(input, await Promise.all(made), axes)
}

/** What a step gives for each plane, as one step. The report describes the first plane. */
function everyPlane(
  { automatic: known, onceRead: before = [] }: Step,
  steps: readonly Step[],
  axes: readonly string[],
) {
  const [first] = steps
  if (!first) throw invalidInput('The image has no planes.')
  // A saved program has room for one number.
  const found = first.automatic[known.length]
  if (found)
    throw invalidInput(
      `Every plane would get its own "${found.parameter}". Set it to a number, or choose one plane.`,
    )
  const checks = steps.flatMap((step) => step.checks ?? [])
  const onceRead = [...before, ...steps.flatMap((step) => step.onceRead ?? [])]
  const earlier = Array.from(first.earlier ?? [], ([name, one]): [string, Step] => [
    name,
    { ...one, planes: { axes, steps: steps.map((step) => step.earlier?.get(name) ?? one) } },
  ])
  return {
    ...first,
    ...(checks.length ? { checks } : {}),
    ...(onceRead.length ? { onceRead } : {}),
    ...(earlier.length ? { earlier: new Map(earlier) } : {}),
    planes: { axes, steps },
  }
}
