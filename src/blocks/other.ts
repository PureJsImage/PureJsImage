import type { ImageKind } from '../engine/types.ts'
import { invalidInput } from '../errors.ts'
import { checkedTolerance } from '../input-keys.ts'
import type { OperationJsonObject, OperationJsonValue } from '../operations/descriptor.ts'
import { choices } from '../picture.ts'
import type { ProgramStep } from './check.ts'
import { checkKeys, kindNames } from './definitions.ts'
import type { SourceOptions } from './source.ts'

/** What a second image reads. Fields that are left out are those of the program around it. */
export interface OtherOpen
  extends Pick<
    SourceOptions,
    | 'reader'
    | 'page'
    | 'dataset'
    | 'axes'
    | 'at'
    | 'component'
    | 'channel'
    | 'frame'
    | 'level'
    | 'region'
    | 'kind'
    | 'stored'
    | 'tolerantDecoding'
  > {
  /**
   * A file from `inputs`, or `source` for the input of the run. Nothing is taken from the program
   * around it then.
   */
  readonly file?: string
}

/** A program that gives an image to a step of another program. Its names are its own. */
export interface OtherProgram {
  readonly open?: OtherOpen
  readonly steps: readonly ProgramStep[]
}

/** A second image of a step. */
export interface Other {
  /** The name that the block uses: a parameter, or a name in a formula. */
  readonly id: string
  /** Where its value is written, from the values of the step. */
  readonly path: readonly string[]
  /** The name of an earlier step, or a program of its own. */
  readonly image: string | OtherProgram
}

export const isObject = (value: OperationJsonValue | undefined): value is OperationJsonObject =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const isIndex = (value: OperationJsonValue | undefined): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0

const isKind = (value: OperationJsonValue | undefined): value is ImageKind =>
  typeof value === 'string' && Object.hasOwn(kindNames, value)

export const selection = ['reader', ...choices, 'level', 'region', 'tolerantDecoding'] as const

const fields = ['file', ...selection]

function wrong(field: string, expected: string): never {
  throw invalidInput(`Set "${field}" in "open" to ${expected}.`)
}

function region(value: OperationJsonValue) {
  const { x, y, width, height } = isObject(value) ? value : {}
  if (!isIndex(x) || !isIndex(y) || !isIndex(width) || !isIndex(height) || !width || !height)
    return wrong('region', '{ x, y, width, height } in whole pixels')
  return { x, y, width, height }
}

function positions(value: OperationJsonValue) {
  const at: Record<string, number | 'all'> = {}
  for (const [axis, index] of Object.entries(isObject(value) ? value : { '': null })) {
    if (index !== 'all' && !isIndex(index))
      return wrong('at', 'one zero-based index for each axis, such as { "z": 3 }')
    if (axis === '__proto__') return wrong('at', 'an axis listed by inspect')
    at[axis] = index
  }
  return at
}

/** Read the `open` of a second image. Everything in it comes from outside. */
export function checkOpen(value: OperationJsonValue): OtherOpen {
  if (!isObject(value)) throw invalidInput('Set "open" to an object.')
  checkKeys(value, fields, 'open field')
  const open: { -readonly [K in keyof OtherOpen]: OtherOpen[K] } = {}
  for (const field of ['page', 'dataset', 'channel', 'frame', 'level', 'component'] as const) {
    const index = value[field]
    if (index === undefined) continue
    if (field === 'channel' && typeof index === 'string' && index) {
      open.channel = index
      continue
    }
    if (!isIndex(index)) return wrong(field, 'a zero-based index')
    open[field] = index
  }
  for (const field of ['file', 'reader'] as const) {
    const text = value[field]
    if (text === undefined) continue
    if (typeof text !== 'string' || !text)
      return wrong(field, field === 'file' ? 'a name in "inputs"' : 'a reader ID')
    open[field] = text
  }
  const { axes, at, kind, stored, tolerantDecoding } = value
  if (axes !== undefined) {
    const [across, down] = Array.isArray(axes) && axes.length === 2 ? axes : []
    if (typeof across !== 'string' || typeof down !== 'string') return wrong('axes', 'two names')
    open.axes = [across, down]
  }
  if (at !== undefined) open.at = positions(at)
  if (value.region !== undefined) open.region = region(value.region)
  if (kind !== undefined) {
    if (!isKind(kind)) return wrong('kind', `one of ${Object.keys(kindNames).join(', ')}`)
    open.kind = kind
  }
  if (stored !== undefined) {
    if (typeof stored !== 'boolean') return wrong('stored', 'true or false')
    open.stored = stored
  }
  if (tolerantDecoding !== undefined) open.tolerantDecoding = checkedTolerance(tolerantDecoding)
  return open
}

/** Read a second image. `check` reads the steps of a program of its own. */
export function checkOther(
  id: string,
  path: readonly string[],
  value: OperationJsonValue | undefined,
  check: (steps: OperationJsonValue) => readonly ProgramStep[],
): { readonly other: Other; readonly saved: OperationJsonValue } {
  if (typeof value === 'string') return { other: { id, path, image: value }, saved: value }
  if (!isObject(value))
    throw invalidInput(
      `${value === undefined ? 'Missing' : 'Invalid'} "${id}". Set it to the name of an earlier step, or to a program such as { "open": { "file": "before" } }.`,
    )
  checkKeys(value, ['open', 'steps'])
  const open = value.open === undefined ? undefined : checkOpen(value.open)
  let steps: readonly ProgramStep[]
  try {
    steps = check(value.steps ?? [])
  } catch (error) {
    throw invalidInput(`In "${id}": ${error instanceof Error ? error.message : String(error)}`)
  }
  return {
    other: { id, path, image: { steps, ...(open ? { open } : {}) } },
    saved: {
      ...(value.open === undefined ? {} : { open: value.open }),
      steps: steps.map(savedStep),
    },
  }
}

/** A checked step as a caller saves it. */
export const savedStep = ({ block, values, name }: ProgramStep): OperationJsonObject => ({
  [block]: values,
  ...(name ? { name } : {}),
})
