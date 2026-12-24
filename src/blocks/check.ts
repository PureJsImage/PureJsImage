import type { ImageKind } from '../engine/types.ts'
import { invalidInput } from '../errors.ts'
import {
  normalizeOperationJsonObject,
  type OperationJsonObject,
  type OperationJsonValue,
} from '../json-value.ts'
import type {
  BlockDefinition,
  ImageParameter,
  ImagesParameter,
  ListParameter,
  NumbersParameter,
  Parameter,
} from './block.ts'
import { blur } from './blur/block.ts'
import { calculate } from './calculate/block.ts'
import { compare } from './compare/block.ts'
import { component } from './component/block.ts'
import { accepts, checkKeys, expected, kindNames, StepError } from './definitions.ts'
import { despeckle } from './despeckle/block.ts'
import { evenLight } from './evenLight/block.ts'
import { expect } from './expect/block.ts'
import { fillHoles } from './fillHoles/block.ts'
import { flip } from './flip/block.ts'
import { gray } from './gray/block.ts'
import { keep } from './keep/block.ts'
import { mask } from './mask/block.ts'
import { match } from './match/block.ts'
import { matchColor } from './matchColor/block.ts'
import { median } from './median/block.ts'
import { merge } from './merge/block.ts'
import { montage } from './montage/block.ts'
import { morphology } from './morphology/block.ts'
import { blockMeantBy } from './names.ts'
import { objects } from './objects/block.ts'
import { checkOther, isObject, type Other, type OtherProgram } from './other.ts'
import { outline } from './outline/block.ts'
import { overlay } from './overlay/block.ts'
import { pageFacts } from './pageFacts/block.ts'
import { project } from './project/block.ts'
import { rectify } from './rectify/block.ts'
import { region } from './region/block.ts'
import { removeBorders } from './removeBorders/block.ts'
import { resize } from './resize/block.ts'
import { rotate } from './rotate/block.ts'
import { scaleBar } from './scaleBar/block.ts'
import { sharpen } from './sharpen/block.ts'
import { split } from './split/block.ts'
import { statistics } from './statistics/block.ts'
import { straighten } from './straighten/block.ts'
import { subtractBackground } from './subtractBackground/block.ts'
import { text } from './text/block.ts'
import { threshold } from './threshold/block.ts'

/** The built-in blocks. One folder each. Types, checks, docs and tool definitions come from here. */
export const builtIn = {
  region,
  component,
  resize,
  flip,
  rotate,
  gray,
  blur,
  median,
  sharpen,
  matchColor,
  subtractBackground,
  calculate,
  match,
  project,
  mask,
  threshold,
  morphology,
  fillHoles,
  split,
  objects,
  keep,
  statistics,
  outline,
  merge,
  overlay,
  montage,
  text,
  scaleBar,
  compare,
  despeckle,
  removeBorders,
  evenLight,
  pageFacts,
  straighten,
  rectify,
  expect,
} as const satisfies Record<string, BlockDefinition>
export const blocks: ReadonlyMap<string, BlockDefinition> = new Map(Object.entries(builtIn))

/** A checked step with its defaults filled in. */
export interface ProgramStep {
  readonly block: string
  readonly definition: BlockDefinition
  readonly values: OperationJsonObject
  readonly name?: string
  /** The other images that the step uses. `values` holds them as they are saved. */
  readonly others?: readonly Other[]
}

const isSpan = (value: OperationJsonValue | undefined) => {
  if (!isObject(value)) return false
  const { min, max, ...rest } = value
  const number = (item: OperationJsonValue | undefined) =>
    item === undefined || typeof item === 'number'
  const given = typeof min === 'number' || typeof max === 'number'
  const ordered = typeof min !== 'number' || typeof max !== 'number' || min <= max
  return !Object.keys(rest).length && given && number(min) && number(max) && ordered
}

const example = ({ properties }: NumbersParameter) =>
  `{ ${Object.keys(properties)[0]}: ${Object.values(properties)[0]?.enum?.[0] ?? 3} }`

type PlainParameter = Exclude<Parameter, ImageParameter | ImagesParameter | ListParameter>

/** Say what is wrong with a value, or nothing. */
function problem(field: PlainParameter, value: OperationJsonValue | undefined): string | undefined {
  if (field.type === 'span')
    return isSpan(value) ? undefined : 'Set it to { "min": 40, "max": 80 } or to one of the two.'
  if (field.type === 'spans') {
    const { names } = field
    const known =
      isObject(value) &&
      Object.keys(value).every((key) => names.includes(key) && isSpan(value[key]))
    return known
      ? undefined
      : `Set it to an object with ${names.join(', ')}, such as { "${names[0]}": { "min": 40, "max": 80 } }.`
  }
  if (field.type === 'color')
    return typeof value === 'string' && /^#[\da-f]{6}$/iu.test(value)
      ? undefined
      : 'Set it to a color such as "#ff8800", with two digits each for red, green and blue.'
  if ('anyOf' in field) {
    const [number, { enum: words }, rule] = field.anyOf
    if (typeof value === 'string' && words.includes(value)) return
    if (typeof value === 'number' && accepts(number, value)) return
    if (isObject(value) && !problem(rule, value)) return
    return `Set it to a number, ${words.map((word) => `'${word}'`).join(', ')} or ${example(rule)}.`
  }
  if (field.type !== 'object')
    return accepts(field, value) ? undefined : `Set it to ${expected(field)}.`
  const { properties, required = [], minProperties } = field
  const names = Object.keys(properties)
  const text = `Set it to an object with ${names.join(minProperties ? ' or ' : ' and ')}, such as ${example(field)}.`
  if (!isObject(value)) return text
  const keys = Object.keys(value)
  if (keys.some((key) => !names.includes(key)) || required.some((key) => !keys.includes(key)))
    return text
  if (minProperties && !keys.length) return text
  for (const [key, number] of Object.entries(properties))
    if (keys.includes(key) && !accepts(number, value[key]))
      return `Set "${key}" to ${expected(number)}.`
  return
}

function checkValue(
  { refused }: BlockDefinition,
  key: string,
  field: PlainParameter,
  value: OperationJsonValue | undefined,
) {
  const wrong = problem(field, value)
  if (!wrong) return
  const known = typeof value === 'string' && Object.hasOwn(refused ?? {}, value) && refused?.[value]
  throw invalidInput(known || `${value === undefined ? 'Missing' : 'Invalid'} "${key}". ${wrong}`)
}

/** Names that a formula can use, and `image` is taken. */
const formulaName = /^(?!image$)[A-Za-z_][A-Za-z0-9_]{0,63}$/u

function resolve(
  definition: BlockDefinition,
  raw: OperationJsonObject,
  checkImage: (field: ImageParameter, other: Other) => void,
  checkNested: (steps: OperationJsonValue) => readonly ProgramStep[],
) {
  const { parameters, columns, choose = [], some = [], optional = [] } = definition
  const extra = Object.keys(raw).filter((key) => columns && !Object.hasOwn(parameters, key))
  checkKeys(raw, [...Object.keys(parameters), ...extra], 'parameter')
  if (choose.length && choose.filter((key) => Object.hasOwn(raw, key)).length !== 1)
    throw invalidInput(`Set exactly one of ${choose.join(' or ')}.`)
  if (some.length && !extra.length && !some.some((key) => Object.hasOwn(raw, key))) {
    const last = columns ? 'or a column of the table' : some.length > 2 ? 'or several' : 'or both'
    throw invalidInput(`Set ${some.map((key) => `"${key}"`).join(' or ')}, ${last}.`)
  }
  const values: Record<string, OperationJsonValue> = { ...raw }
  const others: Other[] = []
  /** Check a second image and give back how it is saved. */
  const image = (
    field: ImageParameter,
    path: readonly string[],
    value: OperationJsonValue | undefined,
    id = path.at(-1) ?? '',
  ) => {
    const { other, saved } = checkOther(id, path, value, checkNested)
    checkImage(field, other)
    others.push(other)
    return saved
  }
  for (const [key, field] of Object.entries(parameters)) {
    if (!Object.hasOwn(raw, key)) {
      if ([...choose, ...some, ...optional].includes(key)) continue
      if ('default' in field && field.default !== undefined) values[key] = field.default
    }
    const value = values[key]
    if (field.type === 'image') values[key] = image(field, [key], value)
    else if (field.type === 'array') {
      if (!Array.isArray(value) || value.length < field.minItems || value.length > field.maxItems)
        throw invalidInput(
          `Set "${key}" to a list of ${field.minItems} to ${field.maxItems} items.`,
        )
      values[key] = value.map((item: OperationJsonValue, index) => {
        if (field.items === 'image')
          return image({ type: 'image' }, [key, String(index)], item, `picture ${index + 1}`)
        if (typeof field.items === 'object') {
          checkValue(definition, `${key}[${index}]`, field.items, item)
          return item
        }
        if (typeof item !== 'string')
          throw invalidInput(`Set item ${index + 1} of "${key}" to text.`)
        return item
      })
    } else if (field.type === 'images') {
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
    } else checkValue(definition, key, field, value)
  }
  if (columns) for (const key of extra) checkValue(definition, key, columns, raw[key])
  return { values: Object.freeze(values), others }
}

/** The block that gives the kind that is missing. */
const firstUse = (accepts: readonly ImageKind[]) =>
  accepts.includes('mask')
    ? ' Use threshold first.'
    : accepts.includes('labels')
      ? ' Use objects first.'
      : ''

const maximumSteps = 64

/** The kind after a step, when the text of the program says it. */
function kindAfter({ gives }: BlockDefinition, kind?: ImageKind) {
  if (gives === 'smaller') return kind === 'mask' ? 'values' : kind
  if (gives === 'numbers') return kind && kind !== 'color' ? 'values' : kind
  return gives === 'same' ? kind : gives
}

/** The kind that a second image has at its end. */
const lastKind = ({ open, steps }: OtherProgram) =>
  steps.reduce((kind, { definition }) => kindAfter(definition, kind), open?.kind)

/** Custom blocks by their name. */
export type CustomBlocks = ReadonlyMap<string, BlockDefinition>

/** Check a whole program from its text alone. Nothing is opened or read. */
export function checkProgram(
  steps: unknown,
  custom: CustomBlocks = new Map(),
): readonly ProgramStep[] {
  if (!Array.isArray(steps)) throw invalidInput('Set "steps" to an array of steps.')
  if (steps.length > maximumSteps) throw invalidInput(`Use at most ${maximumSteps} steps.`)
  const available = `Available blocks: ${[...blocks.keys(), ...custom.keys()].join(', ')}.`
  // The steps of a second image are counted and named on their own.
  const checkNested = (nested: OperationJsonValue) => checkProgram(nested, custom)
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
    const definition = blocks.get(block) ?? custom.get(block)
    if (!definition) {
      if (block.includes('.'))
        throw invalidInput(
          `The custom block "${block}" was not supplied. Pass it in "blocks". ${available}`,
        )
      const meant = blockMeantBy(block)
      throw invalidInput(`There is no block "${block}".${meant ? ` ${meant}` : ''} ${available}`)
    }
    const listed = () => `Available images: ${[...names.keys()].join(', ')}.`
    const raws = normalizeOperationJsonObject(rest[block])
    const { values, others } = resolve(
      definition,
      raws,
      ({ accepts }, { id, image }) => {
        if (typeof image === 'string' && !names.has(image))
          throw invalidInput(`There is no earlier image named "${image}". ${listed()}`)
        const gives = typeof image === 'string' ? names.get(image) : lastKind(image)
        if (gives && accepts && !accepts.includes(gives))
          throw invalidInput(
            `"${id}" needs ${accepts.map((item) => kindNames[item]).join(' or ')}, and that image holds ${kindNames[gives]}. Use threshold first.`,
          )
      },
      checkNested,
    )
    if (kind && !definition.accepts.includes(kind))
      throw invalidInput(
        `${block} needs ${definition.accepts.map((item) => kindNames[item]).join(' or ')}, and the step before it gives ${kindNames[kind]}.${firstUse(definition.accepts)}`,
      )
    kind = kindAfter(definition, kind)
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
