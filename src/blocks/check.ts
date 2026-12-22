import type { ImageKind } from '../engine/types.ts'
import { invalidInput } from '../errors.ts'
import {
  normalizeOperationJsonObject,
  type OperationJsonObject,
  type OperationJsonValue,
} from '../operations/descriptor.ts'
import type { BlockDefinition, Parameter } from './block.ts'
import { blur } from './blur/block.ts'
import { component } from './component/block.ts'
import { accepts, checkKeys, expected, StepError } from './definitions.ts'
import { gray } from './gray/block.ts'
import { objects } from './objects/block.ts'
import { outline } from './outline/block.ts'
import { region } from './region/block.ts'
import { resize } from './resize/block.ts'
import { statistics } from './statistics/block.ts'
import { kindNames } from './step.ts'
import { threshold } from './threshold/block.ts'

/** The blocks of the new engine. One folder each. */
export const blocks: ReadonlyMap<string, BlockDefinition> = new Map(
  Object.entries({
    region,
    component,
    resize,
    gray,
    blur,
    threshold,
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

function checkValue(key: string, field: Parameter, value: OperationJsonValue | undefined) {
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

function resolve(definition: BlockDefinition, raw: OperationJsonObject) {
  const { parameters, choose = [], either = [], optional = [] } = definition
  checkKeys(raw, Object.keys(parameters), 'parameter')
  if (choose.length && choose.filter((key) => Object.hasOwn(raw, key)).length !== 1)
    throw invalidInput(`Set exactly one of ${choose.join(' or ')}.`)
  if (either.length && !either.some((key) => Object.hasOwn(raw, key)))
    throw invalidInput(`Set ${either.map((key) => `"${key}"`).join(' or ')}, or both.`)
  const values: Record<string, OperationJsonValue> = { ...raw }
  for (const [key, field] of Object.entries(parameters)) {
    if (!Object.hasOwn(raw, key)) {
      if ([...choose, ...either, ...optional].includes(key)) continue
      if ('default' in field && field.default !== undefined) values[key] = field.default
    }
    checkValue(key, field, values[key])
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
    if (definition.gives === 'smaller') kind = kind === 'mask' ? 'values' : kind
    else if (definition.gives !== 'same') kind = definition.gives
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
