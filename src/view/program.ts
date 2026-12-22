import type { ProgramStep } from '../blocks/check.ts'
import { stepFailure } from '../blocks/definitions.ts'
import type { Context, Step } from '../blocks/step.ts'
import { pixelImage } from '../blocks/step.ts'
import type { Area, EngineImage, EngineValue } from '../engine/types.ts'

/** What a program reads first. Its levels are made from this part only. */
export function startOf(open: Area | undefined, steps: readonly ProgramStep[]) {
  const [first] = steps
  if (first?.block !== 'region') return { region: open, skip: 0 }
  const { x, y, width, height } = first.values
  const region = { x: Number(x), y: Number(y), width: Number(width), height: Number(height) }
  return { region, skip: 1 }
}

export interface Follow {
  /** Steps at the start that `source` already contains. */
  readonly skip?: number
  /** Change what a step gives. `known` are the images before it. */
  readonly adapt?: (next: Step, index: number, known: ReadonlySet<EngineImage>) => Step
}

/** The source, and then what each step makes of the one before it. Nothing is read here. */
export async function* follow(
  steps: readonly ProgramStep[],
  source: Step,
  { skip = 0, adapt = (next) => next }: Follow = {},
): AsyncGenerator<Step, void, undefined> {
  const images = new Map([['source', source]])
  const known = new Set([source.image])
  let current = source
  yield source
  for (const [index, { block, definition, values, name }] of steps.entries()) {
    if (index >= skip) {
      const context: Context = { step: index + 1, block, images: new Map(images) }
      try {
        const { connect } = await definition.load()
        current = adapt(await connect(current, values, context), index, known)
      } catch (error) {
        throw stepFailure(index + 1, block, error)
      }
      known.add(current.image)
    }
    if (name) images.set(name, current)
    yield current
  }
}

/** The image after the last step. */
export async function resultOfSteps(...given: Parameters<typeof follow>): Promise<Step> {
  let [, last] = given
  for await (const step of follow(...given)) last = step
  return last
}

const isObject = (value: unknown): value is object => typeof value === 'object' && value !== null
const isValue = (value: unknown): value is EngineValue =>
  isObject(value) && 'begin' in value && 'needs' in value
const isStep = (value: unknown): value is Step =>
  isObject(value) && 'image' in value && 'layout' in value

/**
 * The numbers about the whole image that a step brings in, always in the same order. `known` are
 * the images before the step.
 */
export function summariesOf(step: Step, known: ReadonlySet<EngineImage>): readonly EngineValue[] {
  const found = new Set<EngineValue>()
  const seen = new Set<unknown>(known)
  function visitValue(value: EngineValue) {
    if (value.summary) found.add(value)
    if (value.summary || seen.has(value)) return
    seen.add(value)
    for (const need of value.needs) visitValue(need)
    if (value.image) visit(value.image)
  }
  function visit(image: EngineImage) {
    if (seen.has(image)) return
    seen.add(image)
    for (const value of image.values) visitValue(value)
    for (const input of image.inputs) visit(input)
  }
  visit(step.image)
  return [...found]
}

/**
 * The same step with other values in place of some of its own. Images and values that use them get
 * new keys, because equal keys mean equal samples.
 */
export function replaceValues(
  step: Step,
  replacements: ReadonlyMap<EngineValue, EngineValue>,
  mark: string,
): Step {
  if (!replacements.size) return step
  const images = new Map<EngineImage, EngineImage>()
  const values = new Map<EngineValue, EngineValue>(replacements)
  const same = <T>(before: readonly T[], after: readonly T[]) =>
    before.every((item, i) => item === after[i])
  function changeValue(value: EngineValue): EngineValue {
    const known = values.get(value)
    if (known) return known
    const needs = value.needs.map(changeValue)
    const image = value.image && changeImage(value.image)
    const next =
      same(value.needs, needs) && image === value.image
        ? value
        : { ...value, key: `${value.key}${mark}`, needs, ...(image ? { image } : {}) }
    values.set(value, next)
    return next
  }
  function changeImage(image: EngineImage): EngineImage {
    const known = images.get(image)
    if (known) return known
    const inputs = image.inputs.map(changeImage)
    const needed = image.values.map(changeValue)
    const next =
      same(image.inputs, inputs) && same(image.values, needed)
        ? image
        : { ...image, key: `${image.key}${mark}`, inputs, values: needed }
    images.set(image, next)
    return next
  }
  /** Every image and value of a step, wherever a block keeps it. */
  function changeStep(item: Step): Step {
    const changes: Record<string, unknown> = { image: changeImage(item.image) }
    for (const [name, value] of Object.entries(item))
      if (isValue(value)) changes[name] = changeValue(value)
      else if (isStep(value)) changes[name] = changeStep(value)
    const automatic = item.automatic.map((found) => {
      const value = replacements.get(found.value)
      // The replacement is the same kind of number from another copy of the image.
      return value ? { ...found, value: { ...found.value, ...value } } : found
    })
    return Object.assign({}, item, changes, { automatic })
  }
  return changeStep(step)
}

const context: Context = { step: 0, block: 'open', images: new Map() }

/** A mask again, from the shares of a smaller copy. At least half of a pixel must be marked. */
export function marked(step: Step): Step {
  const { image } = step
  if (image.kind !== 'mask' || image.type !== 'float32') return step
  return {
    ...step,
    image: pixelImage(
      context,
      image,
      { key: `${image.key}/marked`, type: 'uint8', kind: 'mask' },
      ({ data, stride }, { width, height }, output) => {
        for (let row = 0, i = 0; row < height; row++)
          for (let x = 0; x < width; x++, i++)
            output[i] = Number(data[row * stride + x] ?? 0) >= 0.5 ? 1 : 0
      },
    ),
  }
}
