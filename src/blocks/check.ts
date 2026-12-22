import type { ImageKind } from '../engine/types.ts'
import { invalidInput } from '../errors.ts'
import {
  normalizeOperationJsonObject,
  type OperationJsonObject,
  type OperationJsonValue,
} from '../operations/descriptor.ts'
import type { BlockDefinition, NumbersParameter, Parameter } from './block.ts'
import { blur } from './blur/block.ts'
import { accepts, checkKeys, expected, StepError } from './definitions.ts'
import { fillHoles } from './fillHoles/block.ts'
import { gray } from './gray/block.ts'
import { median } from './median/block.ts'
import { morphology } from './morphology/block.ts'
import { objects } from './objects/block.ts'
import { outline } from './outline/block.ts'
import { region } from './region/block.ts'
import { split } from './split/block.ts'
import { statistics } from './statistics/block.ts'
import { kindNames } from './step.ts'
import { subtractBackground } from './subtractBackground/block.ts'
import { threshold } from './threshold/block.ts'

/** The blocks of the new engine. One folder each. */
export const blocks: ReadonlyMap<string, BlockDefinition> = new Map(
  Object.entries({
    region,
    gray,
    blur,
    median,
    subtractBackground,
    threshold,
    morphology,
    fillHoles,
    split,
    objects,
    statistics,
    outline,
  }),
)

/** A checked step with its defaults filled in. */
export interface ProgramStep {
  readonly block: string
  readonly definition: BlockDefinition
  readonly values: OperationJsonObject
  readonly name?: string
}

const example = ({ properties }: NumbersParameter) =>
  `{ ${Object.keys(properties)[0]}: ${Object.values(properties)[0]?.enum?.[0] ?? 3} }`

/** Say what is wrong with a value, or nothing. */
function problem(field: Parameter, value: OperationJsonValue | undefined): string | undefined {
  if ('anyOf' in field) {
    const [number, { enum: words }, rule] = field.anyOf
    if (typeof value === 'string' && words.includes(value)) return
    if (typeof value === 'number' && accepts(number, value)) return
    if (isNumbers(value) && !problem(rule, value)) return
    return `Set it to a number, ${words.map((word) => `'${word}'`).join(', ')} or ${example(rule)}.`
  }
  if (field.type !== 'object')
    return accepts(field, value) ? undefined : `Set it to ${expected(field)}.`
  const { properties, required = [], minProperties } = field
  const names = Object.keys(properties)
  const text = `Set it to an object with ${names.join(minProperties ? ' or ' : ' and ')}, such as ${example(field)}.`
  if (!isNumbers(value)) return text
  const keys = Object.keys(value)
  if (keys.some((key) => !names.includes(key)) || required.some((key) => !keys.includes(key)))
    return text
  if (minProperties && !keys.length) return text
  for (const [key, number] of Object.entries(properties))
    if (keys.includes(key) && !accepts(number, value[key]))
      return `Set "${key}" to ${expected(number)}.`
  return
}

const isNumbers = (value: OperationJsonValue | undefined): value is OperationJsonObject =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

function checkValue(
  { refused }: BlockDefinition,
  key: string,
  field: Parameter,
  value: OperationJsonValue | undefined,
) {
  const wrong = problem(field, value)
  if (!wrong) return
  const known = typeof value === 'string' && Object.hasOwn(refused ?? {}, value) && refused?.[value]
  throw invalidInput(known || `${value === undefined ? 'Missing' : 'Invalid'} "${key}". ${wrong}`)
}

function resolve(definition: BlockDefinition, raw: OperationJsonObject) {
  const { parameters, choose = [], some = [], optional = [] } = definition
  checkKeys(raw, Object.keys(parameters), 'parameter')
  if (choose.length && choose.filter((key) => Object.hasOwn(raw, key)).length !== 1)
    throw invalidInput(`Set exactly one of ${choose.join(' or ')}.`)
  if (some.length && !some.some((key) => Object.hasOwn(raw, key)))
    throw invalidInput(`Set ${some.join(', ')} or both.`)
  const values: Record<string, OperationJsonValue> = { ...raw }
  for (const [key, field] of Object.entries(parameters)) {
    if (!Object.hasOwn(raw, key)) {
      if ([...choose, ...some, ...optional].includes(key)) continue
      if ('default' in field && field.default !== undefined) values[key] = field.default
    }
    checkValue(definition, key, field, values[key])
  }
  return Object.freeze(values)
}

const maximumSteps = 64

/** Check a whole program from its text alone. Nothing is opened or read. */
export function checkProgram(steps: unknown): readonly ProgramStep[] {
  if (!Array.isArray(steps)) throw invalidInput('Set "steps" to an array of steps.')
  if (steps.length > maximumSteps) throw invalidInput(`Use at most ${maximumSteps} steps.`)
  const available = `Available blocks: ${[...blocks.keys()].join(', ')}.`
  const names = new Set(['source'])
  // Not known for the source until its headers are read.
  let kind: ImageKind | undefined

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
    const values = resolve(definition, normalizeOperationJsonObject(rest[block]))
    if (kind && !definition.accepts.includes(kind))
      throw invalidInput(
        `${block} needs ${definition.accepts.map((item) => kindNames[item]).join(' or ')}, and the step before it gives ${kindNames[kind]}. Use threshold first.`,
      )
    if (definition.gives !== 'same') kind = definition.gives
    if (typeof values.on === 'string' && !names.has(values.on))
      throw invalidInput(
        `There is no earlier image named "${values.on}". Available images: ${[...names].join(', ')}.`,
      )
    if (name === undefined) return { block, definition, values }
    if (typeof name !== 'string' || !/^[\p{L}\p{N}][\p{L}\p{N} ._-]{0,63}$/u.test(name))
      throw invalidInput('Name a step with up to 64 letters, digits, spaces, dots or dashes.')
    if (names.has(name))
      throw invalidInput(`"${name}" is already used. Used names: ${[...names].join(', ')}.`)
    names.add(name)
    return { block, definition, values, name }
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
