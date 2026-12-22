import type { EngineImage } from '../engine/types.ts'
import { invalidInput } from '../errors.ts'
import type { OperationJsonObject, OperationJsonValue } from '../operations/descriptor.ts'
import type { ProgramStep } from './check.ts'
import type { Inside } from './definitions.ts'
import { isObject, type Other, savedStep } from './other.ts'
import { openContext } from './source.ts'
import {
  firstOf,
  type Inputs,
  type Opening,
  openingOf,
  type Request,
  type Sources,
} from './sources.ts'
import { type Context, failureAt, type Step } from './step.ts'

type Path = readonly (string | number)[]

/**
 * Take over what a step of a second image leaves to the end: numbers that it found, conditions and
 * notes.
 */
function withOther(
  step: Step,
  { step: at, block }: Context,
  { id, path }: Other,
  other: Step,
): Step {
  const { automatic, checks = [], notes, advice = [] } = other
  const steps = [at - 1, block, ...path, 'steps']
  return {
    ...step,
    automatic: [
      ...step.automatic,
      ...automatic.map((item) => ({ ...item, within: [...steps, ...(item.within ?? [])] })),
    ],
    ...(checks.length ? { checks: [...(step.checks ?? []), ...checks] } : {}),
    ...(advice.length ? { advice: [...(step.advice ?? []), ...advice] } : {}),
    notes: [...step.notes, ...notes.map((note) => `In "${id}" of step ${at} (${block}): ${note}`)],
  }
}

export interface ConnectOptions {
  /** The part of a turned photo that is in memory at once. */
  readonly band?: number
  /** Steps at the start of a program that its opened image already contains. */
  readonly skip?: number
  /**
   * Change what a step gives before the next one gets it. `known` are the images before it. Steps
   * of second images are not changed.
   */
  readonly adapt?: (step: Step, index: number, known: ReadonlySet<EngineImage>) => Step
}

/**
 * Follow the steps of programs from their openings. Programs that begin alike share their steps.
 * Nothing is read here.
 */
export function connector(
  sources: Pick<Sources, 'start'>,
  main: Opening,
  { band = 1, skip = 0, adapt }: ConnectOptions = {},
) {
  // The same text can name other files in another request.
  const all = new Map<Inputs | undefined, Map<string, Promise<Step>>>()

  async function follow(
    { steps, inputs }: Request,
    find: () => Opening,
    path: string,
    inside?: Inside,
    seen?: (step: Step) => void,
  ): Promise<Step> {
    const made = all.get(inputs) ?? new Map<string, Promise<Step>>()
    all.set(inputs, made)
    let opening: Opening
    let current: Step
    try {
      opening = find()
      current = sources.start(opening, band)
      seen?.(current)
    } catch (error) {
      throw failureAt(openContext(inside), error)
    }
    const images = new Map([['source', current]])
    const known = new Set([current.image])
    let key = path

    /** The images that a step uses besides the one before it. */
    async function second({ others = [] }: ProgramStep, { step, block }: Context) {
      const found = new Map<string, Step>()
      for (const { id, image } of others) {
        const parameter = { step, block, parameter: id, ...(inside ? { inside } : {}) }
        const other =
          typeof image === 'string'
            ? images.get(image)
            : await follow(
                { steps: image.steps, ...(inputs ? { inputs } : {}) },
                () => openingOf(opening, image.open, inputs, main),
                `${key} ${id} `,
                parameter,
              )
        if (!other) throw invalidInput(`There is no earlier image named "${String(image)}".`)
        found.set(id, other)
      }
      return found
    }

    async function connect(item: ProgramStep, input: Step, context: Context) {
      const { definition, values, others = [] } = item
      try {
        const found = await second(item, context)
        const { connect } = await definition.load()
        const { planes } = input
        const { images } = context
        let next: Step
        if (planes && !definition.planes) {
          for (const [id, { planes: other }] of found)
            if (other && other.steps.length !== planes.steps.length) throw planesError(other, id)
          const made = planes.steps.map((plane, i) => {
            const same = (all: ReadonlyMap<string, Step>) =>
              new Map(Array.from(all, ([id, step]) => [id, step.planes?.steps[i] ?? step]))
            const own = { ...context, images: same(images) }
            return connect(plane, values, others.length ? { ...own, others: same(found) } : own)
          })
          next = everyPlane(input, await Promise.all(made), planes.axes)
        } else {
          for (const [id, { planes }] of found) if (planes) throw planesError(planes, id)
          next = await connect(
            input,
            values,
            others.length ? { ...context, others: found } : context,
          )
        }
        for (const other of others) {
          const step = found.get(other.id)
          if (step && typeof other.image !== 'string') next = withOther(next, context, other, step)
        }
        return next
      } catch (error) {
        throw failureAt(context, error)
      }
    }

    async function connected(item: ProgramStep, index: number, context: Context) {
      const next = await connect(item, current, context)
      return adapt && !inside ? adapt(next, index, known) : next
    }

    for (const [index, item] of steps.entries()) {
      const { block, values, name } = item
      key += JSON.stringify([block, values, name])
      if (index < skip && !inside) {
        seen?.(current)
        if (name) images.set(name, current)
        continue
      }
      const context: Context = {
        step: index + 1,
        block,
        images: new Map(images),
        ...(inside ? { inside } : {}),
      }
      const next = made.get(key) ?? connected(item, index, context)
      made.set(key, next)
      current = await next
      known.add(current.image)
      seen?.(current)
      for (const [earlier, step] of current.earlier ?? []) images.set(earlier, step)
      if (name) images.set(name, current)
    }
    return current
  }
  /** `seen` gets the opened image and then what each step gives. */
  return (request: Request, seen?: (step: Step) => void) =>
    follow(
      request,
      () => firstOf(main, request),
      request.open ? JSON.stringify(request.open) : '',
      undefined,
      seen,
    )
}

/** What a step gives for each plane, as one step. The report describes the first plane. */
function everyPlane({ automatic: known }: Step, steps: readonly Step[], axes: readonly string[]) {
  const [first] = steps
  if (!first) throw invalidInput('The image has no planes.')
  // A saved program has room for one number.
  const found = first.automatic[known.length]
  if (found)
    throw invalidInput(
      `Every plane would get its own "${found.parameter}". Set it to a number, or choose one plane.`,
    )
  const checks = steps.flatMap((step) => step.checks ?? [])
  const earlier = Array.from(first.earlier ?? [], ([name, one]): [string, Step] => [
    name,
    { ...one, planes: { axes, steps: steps.map((step) => step.earlier?.get(name) ?? one) } },
  ])
  return {
    ...first,
    ...(checks.length ? { checks } : {}),
    ...(earlier.length ? { earlier: new Map(earlier) } : {}),
    planes: { axes, steps },
  }
}

const planesError = ({ axes }: NonNullable<Step['planes']>, id?: string) =>
  invalidInput(
    `${id ? `"${id}"` : 'The image'} was opened with every position along ${axes.map((axis) => `"${axis}"`).join(' and ')}. Use project first, or choose one position.`,
  )

/** Every result but an OME file needs one picture. */
export function checkFlat({ planes }: Step) {
  if (planes) throw planesError(planes)
}

/** Change one value inside a program, which stays as it is. */
function changed(
  value: OperationJsonValue,
  [key, ...rest]: Path,
  change: (value: OperationJsonValue) => OperationJsonValue,
): OperationJsonValue {
  if (key === undefined) return change(value)
  if (Array.isArray(value))
    return value.map((item: OperationJsonValue, i) =>
      i === key ? changed(item, rest, change) : item,
    )
  if (!isObject(value)) return value
  return Object.fromEntries(
    Object.entries(value).map(([name, item]) => [
      name,
      name === key ? changed(item, rest, change) : item,
    ]),
  )
}

/** The program as a caller saves it, with the numbers that were found. */
export function savedProgram(
  steps: readonly ProgramStep[],
  { automatic }: Step,
  found: readonly unknown[],
): readonly OperationJsonObject[] {
  let program: OperationJsonValue = steps.map(savedStep)
  for (const [i, { step, parameter, within = [] }] of automatic.entries())
    program = changed(program, [...within, step - 1], (saved) => {
      // The block comes first in a saved step, before its name.
      const [[block, values] = [], ...rest] = isObject(saved) ? Object.entries(saved) : []
      if (block === undefined || !isObject(values)) return saved
      return { [block]: { ...values, [parameter]: Number(found[i]) }, ...Object.fromEntries(rest) }
    })
  return Array.isArray(program) ? program.filter(isObject) : []
}
