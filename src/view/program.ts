import type { ProgramStep } from '../blocks/check.ts'
import type { connector } from '../blocks/connect.ts'
import type { Opening, Request } from '../blocks/sources.ts'
import { keyOf, partOf } from '../blocks/sources.ts'
import { type Context, pixelImage, type Step } from '../blocks/step.ts'
import type { Area, EngineImage, EngineValue } from '../engine/types.ts'
import { invalidInput } from '../errors.ts'
import type { LevelOptions, Levels, SourceLevel } from './levels.ts'
import type { OpenFile } from './open-file.ts'

/** Blocks that use all of another image, and not only the part under the image before them. */
const wholeImage = new Set(['match', 'matchColor', 'montage'])

/** A step that reads an image of its own, or more of the source than a region of it. */
const readsMore = ({ block, others = [] }: ProgramStep) =>
  others.some(
    ({ image }) => typeof image !== 'string' || (image === 'source' && wholeImage.has(block)),
  )

/**
 * What a program reads first. Its levels are made from this part only. A program that lays another
 * image over it needs the grid of the whole image, so its region stays a step.
 */
export function startOf(open: Area | undefined, steps: readonly ProgramStep[]) {
  const [first] = steps
  if (steps.some(readsMore)) return { region: undefined, skip: 0 }
  if (first?.block !== 'region') return { region: open, skip: 0 }
  const { x, y, width, height } = first.values
  const region = { x: Number(x), y: Number(y), width: Number(width), height: Number(height) }
  return { region, skip: 1 }
}

/** Every image that a program starts from, at each size. */
export interface ProgramLevels extends Omit<Levels, 'levels' | 'close'> {
  /** Those of the first image. */
  readonly levels: readonly SourceLevel[]
  /** What a program starts from at one level. `change` is for each of these images. */
  at(level: number, change?: (step: Step) => Step): Parameters<typeof connector>[0]
  release(): Promise<void>
}

/** Open the levels of every image that a program names. `region` is the part of the first one. */
export async function levelsOf(
  file: OpenFile,
  program: Request,
  options: LevelOptions,
): Promise<ProgramLevels> {
  const needed = await file.open([program])
  const opened = new Map<string, Awaited<ReturnType<OpenFile['levels']>>>()
  const release = async () => {
    for (const levels of opened.values()) await levels.release()
  }
  try {
    for (const [key, { opening }] of needed) opened.set(key, await file.levels(opening, options))
  } catch (error) {
    await release()
    throw error
  }
  const all = [...opened.values()]
  const [first] = all
  if (!first) throw invalidInput('There is no image')
  const levelOf = (opening: Opening, level: number) => {
    const step = opened.get(keyOf(opening))?.levels[level]?.step
    if (!step) throw invalidInput('There is no such level')
    // The levels start at the region already, or they are those of the whole image.
    const { region, ...select } = opening.select
    return partOf(step, options.region || !region ? select : { ...select, region })
  }
  return {
    levels: first.levels,
    strips: all.flatMap(({ strips }) => strips),
    memoryBytes: () => all.reduce((sum, levels) => sum + levels.memoryBytes(), 0),
    busy: () => all.some((levels) => levels.busy()),
    async ready(image, area, signal) {
      await Promise.all(all.map((levels) => levels.ready(image, area, signal)))
    },
    at: (level, change = (step) => step) => ({
      load: file.sources.load,
      start: (opening) => change(levelOf(opening, level)),
      // The largest level equals the result, so a montage takes the same stored copies.
      ...(level ? {} : { panel: (...panel) => file.sources.panel(...panel) }),
    }),
    release,
  }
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
    const { earlier, checks, planes } = item
    if (earlier)
      changes.earlier = new Map(Array.from(earlier, ([name, step]) => [name, changeStep(step)]))
    if (checks) changes.checks = checks.map(changeValue)
    if (planes) changes.planes = { ...planes, steps: planes.steps.map(changeStep) }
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
