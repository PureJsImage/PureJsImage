import type { ImageKind } from '../engine/types.ts'
import { invalidInput } from '../errors.ts'
import {
  normalizeOperationJsonObject,
  type OperationJsonObject,
  type OperationJsonValue,
} from '../operations/descriptor.ts'
import type { BlockDefinition, ImageParameter, ImagesParameter, Parameter } from './block.ts'
import { blur } from './blur/block.ts'
import { calculate } from './calculate/block.ts'
import { accepts, checkKeys, expected, StepError } from './definitions.ts'
import { gray } from './gray/block.ts'
import { mask } from './mask/block.ts'
import { match } from './match/block.ts'
import { objects } from './objects/block.ts'
import { checkOther, type Other, type OtherProgram } from './other.ts'
import { outline } from './outline/block.ts'
import { project } from './project/block.ts'
import { region } from './region/block.ts'
import { statistics } from './statistics/block.ts'
import { kindNames } from './step.ts'
import { threshold } from './threshold/block.ts'

/** The blocks of the new engine. One folder each. */
export const blocks: ReadonlyMap<string, BlockDefinition> = new Map(
  Object.entries({
    region,
    gray,
    blur,
    threshold,
    objects,
    statistics,
    outline,
    calculate,
    mask,
    match,
    project,
  }),
)

/** A checked step with its defaults filled in. */
export interface ProgramStep {
  readonly block: string
  readonly definition: BlockDefinition
  readonly values: OperationJsonObject
  readonly name?: string
  /** The other images that the step uses. `values` holds them as they are saved. */
  readonly others?: readonly Other[]
}

const isObject = (value: OperationJsonValue | undefined): value is OperationJsonObject =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

function checkSpan(key: string, value: OperationJsonValue | undefined) {
  const { min, max, ...rest } = isObject(value) ? value : { '': null }
  const number = (item: OperationJsonValue | undefined) =>
    item === undefined || typeof item === 'number'
  const given = typeof min === 'number' || typeof max === 'number'
  const ordered = typeof min !== 'number' || typeof max !== 'number' || min <= max
  if (Object.keys(rest).length || !given || !number(min) || !number(max) || !ordered)
    throw invalidInput(
      `${value === undefined ? 'Missing' : 'Invalid'} "${key}". Set it to { "min": 40, "max": 80 } or to one of the two.`,
    )
}

function checkValue(
  key: string,
  field: Exclude<Parameter, ImageParameter | ImagesParameter>,
  value: OperationJsonValue | undefined,
) {
  if (field.type === 'span') return checkSpan(key, value)
  if ('anyOf' in field) {
    const [number, { enum: words }] = field.anyOf
    if (typeof value === 'string' ? words.includes(value) : accepts(number, value)) return
    throw invalidInput(
      `Invalid "${key}". Set it to a number${words.map((word) => ` or '${word}'`).join('')}.`,
    )
  }
  if (!accepts(field, value))
    throw invalidInput(
      `${value === undefined ? 'Missing' : 'Invalid'} "${key}". Set it to ${expected(field)}.`,
    )
}

/** Names that a formula can use, and `image` is taken. */
const formulaName = /^(?!image$)[A-Za-z_][A-Za-z0-9_]{0,63}$/u

function resolve(
  definition: BlockDefinition,
  raw: OperationJsonObject,
  checkImage: (field: ImageParameter, other: Other) => void,
) {
  const { parameters, choose = [], optional = [] } = definition
  checkKeys(raw, Object.keys(parameters), 'parameter')
  if (choose.length && choose.filter((key) => Object.hasOwn(raw, key)).length !== 1)
    throw invalidInput(`Set exactly one of ${choose.join(' or ')}.`)
  const values: Record<string, OperationJsonValue> = { ...raw }
  const others: Other[] = []
  /** Check a second image and give back how it is saved. */
  const image = (field: ImageParameter, path: readonly string[], value?: OperationJsonValue) => {
    const id = path.at(-1) ?? ''
    const { other, saved } = checkOther(id, path, value, checkNested)
    checkImage(field, other)
    others.push(other)
    return saved
  }
  for (const [key, field] of Object.entries(parameters)) {
    if (!Object.hasOwn(raw, key)) {
      if (choose.includes(key) || optional.includes(key)) continue
      if ('default' in field && field.default !== undefined) values[key] = field.default
    }
    const value = values[key]
    if (field.type === 'image') values[key] = image(field, [key], value)
    else if (field.type === 'images') {
      if (!isObject(value)) throw invalidInput(`Set "${key}" to an object of named images.`)
      const saved: Record<string, OperationJsonValue> = {}
      for (const [name, item] of Object.entries(value)) {
        if (!formulaName.test(name))
          throw invalidInput(
            `A formula cannot use the name "${name}". Use letters, digits and _, and not "image", which is the present image.`,
          )
        saved[name] = image({ type: 'image' }, [key, name], item)
      }
      values[key] = saved
    } else checkValue(key, field, value)
  }
  return { values: Object.freeze(values), others }
}

const maximumSteps = 64

/** The kind that a second image has at its end, when its text alone says it. */
function lastKind({ open, steps }: OtherProgram) {
  let kind = open?.kind
  for (const { definition } of steps) if (definition.gives !== 'same') kind = definition.gives
  return kind
}

/** Check the steps of a second image. They count their own steps and have their own names. */
const checkNested = (steps: OperationJsonValue) => checkProgram(steps)

/** Check a whole program from its text alone. Nothing is opened or read. */
export function checkProgram(steps: unknown): readonly ProgramStep[] {
  if (!Array.isArray(steps)) throw invalidInput('Set "steps" to an array of steps.')
  if (steps.length > maximumSteps) throw invalidInput(`Use at most ${maximumSteps} steps.`)
  const available = `Available blocks: ${[...blocks.keys()].join(', ')}.`
  // Not known for the source until its headers are read.
  let kind: ImageKind | undefined
  const names = new Map<string, ImageKind | undefined>([['source', kind]])

  function check(raw: unknown, found: (block: string) => void): ProgramStep {
    const { name, ...rest } = normalizeOperationJsonObject(raw)
    const [block, extra] = Object.keys(rest)
    if (block === undefined) throw invalidInput(`Name one block in the step. ${available}`)
    found(block)
    if (extra !== undefined)
      throw invalidInput(`Use one block in each step. This step also has "${extra}".`)
    const definition = blocks.get(block)
    if (!definition) {
      const [meant] = [...blocks].find(([, { otherNames }]) => otherNames.includes(block)) ?? []
      throw invalidInput(
        `There is no block "${block}".${meant ? ` Use "${meant}".` : ''} ${available}`,
      )
    }
    const listed = () => `Available images: ${[...names.keys()].join(', ')}.`
    const raws = normalizeOperationJsonObject(rest[block])
    const { values, others } = resolve(definition, raws, ({ accepts }, { id, image }) => {
      if (typeof image === 'string' && !names.has(image))
        throw invalidInput(`There is no earlier image named "${image}". ${listed()}`)
      const gives = typeof image === 'string' ? names.get(image) : lastKind(image)
      if (gives && accepts && !accepts.includes(gives))
        throw invalidInput(
          `"${id}" needs ${accepts.map((item) => kindNames[item]).join(' or ')}, and that image holds ${kindNames[gives]}. Use threshold first.`,
        )
    })
    if (kind && !definition.accepts.includes(kind))
      throw invalidInput(
        `${block} needs ${definition.accepts.map((item) => kindNames[item]).join(' or ')}, and the step before it gives ${kindNames[kind]}. Use threshold first.`,
      )
    if (definition.gives !== 'same') kind = definition.gives
    if (typeof values.on === 'string' && !names.has(values.on))
      throw invalidInput(`There is no earlier image named "${values.on}". ${listed()}`)
    const step = { block, definition, values, ...(others.length ? { others } : {}) }
    if (name === undefined) return step
    if (typeof name !== 'string' || !/^[\p{L}\p{N}][\p{L}\p{N} ._-]{0,63}$/u.test(name))
      throw invalidInput('Name a step with up to 64 letters, digits, spaces, dots or dashes.')
    if (names.has(name))
      throw invalidInput(`"${name}" is already used. Used names: ${[...names.keys()].join(', ')}.`)
    names.set(name, kind)
    return { ...step, name }
  }

  return steps.map((raw: unknown, index) => {
    let block = 'unknown'
    try {
      return check(raw, (found) => {
        block = found
      })
    } catch (error) {
      throw new StepError(index + 1, block, error)
    }
  })
}
