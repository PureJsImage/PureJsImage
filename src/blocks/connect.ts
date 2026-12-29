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
  type SourceSet,
  type Sources,
} from './sources.ts'
import { type Context, digitsNote, failureAt, isWide, type Step } from './step.ts'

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
  const { automatic, checks = [], notes, advice = [], counted = [], onceRead = [] } = other
  const steps = [at - 1, block, ...path, 'steps']
  const placed = (note: string) => `In "${id}" of step ${at} (${block}): ${note}`
  return {
    ...step,
    automatic: [
      ...step.automatic,
      ...automatic.map((item) => ({ ...item, within: [...steps, ...(item.within ?? [])] })),
    ],
    ...(counted.length
      ? { counted: [...(step.counted ?? []), ...counted.map((item) => ({ ...item, step: at }))] }
      : {}),
    ...(checks.length ? { checks: [...(step.checks ?? []), ...checks] } : {}),
    ...(advice.length ? { advice: [...(step.advice ?? []), ...advice] } : {}),
    notes: [
      ...step.notes,
      ...notes.map((note) =>
        typeof note === 'string'
          ? placed(note)
          : () => {
              const text = note()
              return text && placed(text)
            },
      ),
    ],
    ...(onceRead.length
      ? {
          onceRead: [
            ...(step.onceRead ?? []),
            ...onceRead.map((find) => () => {
              const note = find()
              return note && placed(note)
            }),
          ],
        }
      : {}),
  }
}

/** The text of a second image of a step. */
const writtenIn =
  ({ values, others = [] }: ProgramStep) =>
  (id: string) => {
    const path = others.find((other) => other.id === id)?.path ?? []
    let value: OperationJsonValue | undefined = values
    for (const key of path) value = isObject(value) ? value[key] : undefined
    return path.length ? JSON.stringify(value) : undefined
  }

export interface ConnectOptions {
  readonly viewScale?: number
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
  sources: Pick<Sources, 'start' | 'load'> & Partial<Pick<SourceSet, 'panel'>>,
  main: Opening,
  { band = 1, skip = 0, adapt, viewScale }: ConnectOptions = {},
) {
  // The same text can name other files in another request.
  const all = new Map<Inputs | undefined, Map<string, Promise<Step>>>()

  const opened = new Map<Step, Opening>()
  async function panel(step: Step, side: number) {
    const opening = opened.get(step)
    if (opening) return sources.panel?.(opening, side, band)
  }

  async function follow(
    { steps, inputs }: Request,
    find: () => Opening,
    path: string,
    inside?: Inside,
    seen?: (step: Step) => void,
    output?: Context['resizeFor'],
  ): Promise<Step> {
    const made = all.get(inputs) ?? new Map<string, Promise<Step>>()
    all.set(inputs, made)
    let opening: Opening
    let current: Step
    try {
      opening = find()
      current = sources.start(opening, band)
      opened.set(current, opening)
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
      const { block, definition, values, others = [] } = item
      try {
        const found = await second(item, context)
        const { connect } = await (definition.load?.(sources.load) ?? sources.load(block))
        const inputs = [input, ...found.values()]
        if (inputs.some((step) => isWide(step.image.type)))
          context = { ...context, precision: { inputs, check: false, rounded: false } }
        const all = others.length
          ? { ...context, others: found, written: writtenIn(item) }
          : context
        const { planes } = input
        let next: Step
        if (planes && !definition.planes) {
          const { onEveryPlane } = await import('./every-plane.ts')
          next = await onEveryPlane(input, planes, all, (plane, own) => connect(plane, values, own))
        } else {
          for (const [id, { planes }] of found) if (planes) throw planesError(planes, id)
          next = await connect(input, values, all)
        }
        // Drawing blocks use floating point windows for the colors of a measured image.
        if (
          context.precision &&
          !context.precision.check &&
          next.image.kind === 'color' &&
          next.image.type === 'uint8'
        ) {
          const wide = inputs.find(({ image }) => isWide(image.type) && image.kind !== 'labels')
          if (wide) next = { ...next, notes: [...next.notes, ...digitsNote(wide.image, context)] }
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
      let resizeFor: Context['resizeFor']
      if (block === 'resize' && index === steps.length - 1) {
        if (output === 'deep' && current.smaller && current.normalizeDepth) resizeFor = output
        if (output === 'palette' && values.fit === 'contain') resizeFor = output
      }
      key += JSON.stringify([block, values, name])
      if (resizeFor) key += resizeFor
      if (index < skip && !inside) {
        seen?.(current)
        if (name) images.set(name, current)
        continue
      }
      const context: Context = {
        step: index + 1,
        ...(resizeFor && { resizeFor }),
        ...(viewScale ? { viewScale } : {}),
        block,
        images: new Map(images),
        panel,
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
  return (request: Request, seen?: (step: Step) => void, output?: Context['resizeFor']) =>
    follow(
      request,
      () => firstOf(main, request),
      request.open ? JSON.stringify(request.open) : '',
      undefined,
      seen,
      output,
    )
}

export const planesError = ({ axes }: NonNullable<Step['planes']>, id?: string) =>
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
      String(i) === String(key) ? changed(item, rest, change) : item,
    )
  if (!isObject(value)) return value
  return Object.fromEntries(
    Object.entries(value).map(([name, item]) => [
      name,
      name === key ? changed(item, rest, change) : item,
    ]),
  )
}

/** Put a number into the parameters of a step, also where the program names nothing yet. */
function filled(
  values: OperationJsonObject,
  [key, ...rest]: readonly string[],
  number: number,
): OperationJsonObject {
  if (key === undefined) return values
  const inner = values[key]
  return {
    ...values,
    [key]: rest.length ? filled(isObject(inner) ? inner : {}, rest, number) : number,
  }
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
      // JSON cannot hold an exact integer between adjacent float64 values. Replay the rule.
      if (typeof found[i] === 'bigint') return saved
      // The block comes first in a saved step, before its name.
      const [[block, values] = [], ...rest] = isObject(saved) ? Object.entries(saved) : []
      if (block === undefined || !isObject(values)) return saved
      const path = typeof parameter === 'string' ? [parameter] : parameter
      return { [block]: filled(values, path, Number(found[i])), ...Object.fromEntries(rest) }
    })
  return Array.isArray(program) ? program.filter(isObject) : []
}
