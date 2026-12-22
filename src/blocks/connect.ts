import { invalidInput } from '../errors.ts'
import type { OperationJsonObject, OperationJsonValue } from '../operations/descriptor.ts'
import type { ProgramStep } from './check.ts'
import type { Inside } from './definitions.ts'
import { type Other, savedStep } from './other.ts'
import { openContext } from './source.ts'
import { type Inputs, type Opening, openingOf, type Request, type Sources } from './sources.ts'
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
  const { automatic, checks = [], notes } = other
  const steps = [at - 1, block, ...path, 'steps']
  return {
    ...step,
    automatic: [
      ...step.automatic,
      ...automatic.map((item) => ({ ...item, within: [...steps, ...(item.within ?? [])] })),
    ],
    ...(checks.length ? { checks: [...(step.checks ?? []), ...checks] } : {}),
    notes: [...step.notes, ...notes.map((note) => `In "${id}" of step ${at} (${block}): ${note}`)],
  }
}

/**
 * Follow the steps of programs from their openings. Programs that begin alike share their steps.
 * Nothing is read here.
 */
export function connector(sources: Sources, main: Opening, band: number) {
  // The same text can name other files in another request.
  const all = new Map<Inputs | undefined, Map<string, Promise<Step>>>()

  async function follow(
    { steps, inputs }: Request,
    opening: Opening,
    path: string,
    inside?: Inside,
  ): Promise<Step> {
    const made = all.get(inputs) ?? new Map<string, Promise<Step>>()
    all.set(inputs, made)
    const nested = inside ? { inside } : {}
    let current: Step
    try {
      current = sources.start(opening, band)
    } catch (error) {
      throw failureAt(openContext(inside), error)
    }
    const images = new Map([['source', current]])
    let key = path
    for (const [index, { block, definition, values, name, others = [] }] of steps.entries()) {
      key += JSON.stringify([block, values, name])
      const input = current
      const place: Context = { step: index + 1, block, images: new Map(images), ...nested }
      const connect = async () => {
        try {
          const second = new Map<string, Step>()
          for (const { id, image } of others) {
            const known = typeof image === 'string' ? images.get(image) : undefined
            const parameter = { step: index + 1, block, parameter: id, ...nested }
            const step =
              typeof image === 'string'
                ? known
                : await follow(
                    { steps: image.steps, ...(inputs ? { inputs } : {}) },
                    openingOf(opening, image.open, inputs),
                    `${key} ${id} `,
                    parameter,
                  )
            if (!step) throw invalidInput(`There is no earlier image named "${String(image)}".`)
            if (step.planes) throw planesError(step.planes.axis, id)
            second.set(id, step)
          }
          if (input.planes && !definition.planes) throw planesError(input.planes.axis)
          const { connect } = await definition.load()
          const context = { ...place, ...(others.length ? { others: second } : {}) }
          let next = await connect(input, values, context)
          for (const other of others) {
            const step = second.get(other.id)
            if (step && typeof other.image !== 'string') next = withOther(next, place, other, step)
          }
          return next
        } catch (error) {
          throw failureAt(place, error)
        }
      }
      const next = made.get(key) ?? connect()
      made.set(key, next)
      current = await next
      if (name) images.set(name, current)
    }
    return current
  }
  return (request: Request) => follow(request, main, '')
}

const planesError = (axis: string, id?: string) =>
  invalidInput(
    `${id ? `"${id}"` : 'The image'} was opened with every position along "${axis}". Use project first, or choose one position.`,
  )

/** Every result needs one picture. */
export function checkFlat({ planes }: Step) {
  if (planes) throw planesError(planes.axis)
}

const isObject = (value: OperationJsonValue | undefined): value is OperationJsonObject =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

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
