import type { ImageKind } from '../engine/types.ts'
import { ImageError, invalidInput, limitExceeded } from '../errors.ts'
import { checkHost } from '../host-globals.ts'
import { checkKeys } from '../input-keys.ts'
import type { OperationJsonObject } from '../operations/descriptor.ts'

interface FieldText {
  readonly description?: string
}
/** One JSON parameter, written as standard JSON Schema. A parameter without a default is required. */
export type BlockParameter =
  | (FieldText & {
      readonly type: 'number' | 'integer'
      readonly minimum?: number
      readonly exclusiveMinimum?: number
      readonly maximum?: number
      readonly enum?: readonly number[]
      readonly default?: number
    })
  | (FieldText & {
      readonly type: 'string'
      readonly enum?: readonly string[]
      readonly default?: string
    })
  | (FieldText & { readonly type: 'boolean'; readonly default?: boolean })
export type BlockParameters = Readonly<Record<string, BlockParameter>>

type Value<F extends BlockParameter> = F extends { enum: readonly (infer T)[] }
  ? T
  : F['type'] extends 'string'
    ? string
    : F['type'] extends 'boolean'
      ? boolean
      : number
/** Every parameter, after defaults. */
export type BlockValues<F extends BlockParameters> = { readonly [K in keyof F]: Value<F[K]> }
type Defaulted<F extends BlockParameters> = {
  [K in keyof F]: F[K] extends { default: unknown } ? K : never
}[keyof F]
/** What a caller passes. Parameters with a default are optional. */
export type BlockArguments<F extends BlockParameters> = Omit<BlockValues<F>, Defaulted<F>> &
  Partial<Pick<BlockValues<F>, Defaulted<F>>>

/** Where one tile sits in the sample arrays and in the image. */
export interface BlockTile {
  /** Output columns and rows. `output` holds `width * height` samples, row by row. */
  readonly width: number
  readonly height: number
  /** Samples from one input row to the next. */
  readonly stride: number
  /** Index in `input` of the sample under `output[0]`. */
  readonly start: number
  readonly neighbours: number
  /** Position of `output[0]` in the block's input image, in its own pixels. */
  readonly x: number
  readonly y: number
  /** Zero-based component being processed. */
  readonly component: number
}

/** A custom block from `defineBlock`. Pass it to `use()`, and to `run()` in `blocks`. */
export interface Block<F extends BlockParameters = BlockParameters> {
  readonly name: string
  readonly purpose: string
  readonly neighbours: number
  readonly parameters: F
  /** @internal Checks the values, then calls the author's `run`. */
  readonly apply: (
    input: Float64Array,
    output: Float64Array,
    values: OperationJsonObject,
    tile: BlockTile,
  ) => void
}

export const component = {
  type: 'integer',
  minimum: 0,
  description:
    'Zero-based value within each pixel. In a color image 0 is red, 1 is green and 2 is blue. Without it, colors are measured in gray. An image with several other values per pixel needs it.',
} as const
export { checkKeys }

export function expected(field: BlockParameter) {
  if (field.type === 'boolean') return 'true or false'
  if (field.enum) return `one of ${field.enum.join(', ')}`
  if (field.type === 'string') return 'text'
  const { minimum, exclusiveMinimum, maximum } = field
  const rules = [
    ...(minimum === undefined ? [] : [`at least ${minimum}`]),
    ...(exclusiveMinimum === undefined ? [] : [`greater than ${exclusiveMinimum}`]),
    ...(maximum === undefined ? [] : [`at most ${maximum}`]),
  ]
  const kind = field.type === 'integer' ? 'a whole number' : 'a number'
  return rules.length ? `${kind}, ${rules.join(' and ')}` : kind
}

export function accepts(field: BlockParameter, value: unknown) {
  if (field.type === 'boolean') return typeof value === 'boolean'
  if (field.type === 'string')
    return typeof value === 'string' && (!field.enum || field.enum.includes(value))
  return (
    typeof value === 'number' &&
    Number.isFinite(value) &&
    (field.type !== 'integer' || Number.isSafeInteger(value)) &&
    (field.minimum === undefined || value >= field.minimum) &&
    (field.exclusiveMinimum === undefined || value > field.exclusiveMinimum) &&
    (field.maximum === undefined || value <= field.maximum) &&
    (!field.enum || field.enum.includes(value))
  )
}

function matches<F extends BlockParameters>(
  parameters: F,
  values: OperationJsonObject,
): values is OperationJsonObject & BlockValues<F> {
  for (const [key, field] of Object.entries(parameters))
    if (!accepts(field, values[key]))
      throw invalidInput(
        `${values[key] === undefined ? 'Missing' : 'Invalid'} "${key}". Set it to ${expected(field)}.`,
      )
  return true
}

const fieldKeys = {
  number: ['minimum', 'exclusiveMinimum', 'maximum', 'enum'],
  integer: ['minimum', 'exclusiveMinimum', 'maximum', 'enum'],
  string: ['enum'],
  boolean: [],
} as const

/** Every tile is read with this many more samples on each side, so a larger reach costs too much. */
const maximumNeighbours = 192

/**
 * Make a block from one loop over typed arrays. `run` handles one component of one tile:
 *
 * - `input` holds the tile and `neighbours` more samples on every side. The sample under
 *   `output[row * tile.width + column]` is `input[tile.start + row * tile.stride + column]`.
 * - Past the image border the nearest edge pixel repeats. Missing samples are NaN.
 * - Each result may depend only on those samples and the parameters. Tiles can run in any order.
 *
 * The block runs on every component except alpha, which is copied. It is trusted code.
 */
export function defineBlock<const F extends BlockParameters>(definition: {
  readonly name: string
  /** One line that tells a reader or an AI model when to use the block. */
  readonly purpose?: string
  readonly neighbours: number
  readonly parameters: F
  run(input: Float64Array, output: Float64Array, parameters: BlockValues<F>, tile: BlockTile): void
}): Block<F> {
  checkKeys(definition, ['name', 'purpose', 'neighbours', 'parameters', 'run'])
  const { name, neighbours, purpose = `Run the custom block ${name}.`, run } = definition
  // The dot keeps custom names apart from built-in blocks added later.
  if (
    typeof name !== 'string' ||
    name.length > 64 ||
    !/^[a-z][a-z0-9-]*(?:\.[a-z0-9-]+)+$/u.test(name)
  )
    throw invalidInput(
      'Name a custom block in lowercase with a dot, such as "my.local-contrast", in up to 64 characters.',
    )
  if (typeof purpose !== 'string' || !purpose.trim())
    throw invalidInput('Describe the block in one line with "purpose".')
  if (!Number.isSafeInteger(neighbours) || neighbours < 0 || neighbours > maximumNeighbours)
    throw invalidInput(`Set neighbours to a whole number from 0 to ${maximumNeighbours}.`)
  if (typeof run !== 'function') throw invalidInput('Supply the pixel loop as "run".')
  for (const [key, field] of Object.entries(definition.parameters)) {
    if (!/^[a-zA-Z][a-zA-Z0-9_]*$/u.test(key) || !Object.hasOwn(fieldKeys, field.type))
      throw invalidInput(
        `Give the parameter "${key}" a plain name and one type from ${Object.keys(fieldKeys).join(', ')}.`,
      )
    checkKeys(field, ['type', 'description', 'default', ...fieldKeys[field.type]], 'schema field')
    if (field.default !== undefined) matches({ [key]: field }, { [key]: field.default })
  }
  const parameters = structuredClone(definition.parameters)
  for (const field of Object.values(parameters)) {
    if ('enum' in field) Object.freeze(field.enum)
    Object.freeze(field)
  }
  Object.freeze(parameters)
  return Object.freeze({
    name,
    purpose,
    neighbours,
    parameters,
    apply(input: Float64Array, output: Float64Array, values: OperationJsonObject, tile: BlockTile) {
      if (matches(parameters, values)) run(input, output, values, tile)
    },
  })
}

/** A failed step. `step` counts from 1. Step 0 is opening and reading the input. */
export class StepError extends ImageError {
  readonly step: number
  readonly block: string
  constructor(step: number, block: string, cause: unknown, fix?: string) {
    const text = (cause instanceof Error ? cause.message : String(cause)).trim()
    const reason = /[.!?]$/u.test(text) ? text : `${text}.`
    const where = step ? `Step ${step} (${block}) failed.` : 'Reading the input failed.'
    super(
      cause instanceof ImageError ? cause.code : 'INVALID_INPUT',
      `${where} ${reason}${fix ? ` ${fix}` : ''}`,
      { cause, ...(cause instanceof ImageError && cause.details && { details: cause.details }) },
    )
    this.name = 'StepError'
    this.step = step
    this.block = block
  }
}

/** Where the program of a second image is used: a parameter of a step. */
export interface Inside {
  readonly step: number
  readonly block: string
  readonly parameter: string
  /** When that step belongs to a second image as well. */
  readonly inside?: Inside
}

/** Report a step of a second image under the step that uses the image. */
function outerFailure(failure: StepError, { step, block, parameter, inside }: Inside): StepError {
  const text = new ImageError(failure.code, `In "${parameter}": ${failure.message}`, {
    cause: failure,
  })
  const outer = new StepError(step, block, text)
  return inside ? outerFailure(outer, inside) : outer
}

/** Find the first clear reason behind a failure and name its step. An inner step keeps its number. */
export function stepFailure(
  step: number,
  block: string,
  error: unknown,
  inside?: Inside,
): StepError {
  let cause = error
  try {
    checkHost(error)
  } catch (missing) {
    cause = missing
  }
  // Library errors are clear and safe to show. Only a failed read hides the reason below it.
  while (
    cause instanceof Error &&
    cause.cause !== undefined &&
    (!(cause instanceof ImageError) || cause.message.startsWith('ImageSource read failed'))
  )
    cause = cause.cause
  if (cause instanceof StepError) return cause
  const text = cause instanceof Error ? cause.message : ''
  let fix = `Check the parameters of ${block} and the image it receives.`
  // This message already says what helps.
  if (
    cause instanceof ImageError &&
    (cause.details?.limit ||
      cause.details?.missing ||
      /^(?:EXPECT_FAILED|CHOOSE_\w+)$/u.test(cause.code))
  )
    fix = ''
  else if (text.startsWith('There is no input named ')) fix = ''
  else if (/\bSet "\w+" to\b|\bleave (?:it )?out\b|^There is no component\b/iu.test(text)) fix = ''
  else if (/^(PNG .*chunks\.|Reading the PNG header exceeds)/u.test(text)) fix = ''
  else if (/\bRaise maxBytes\b/u.test(text)) fix = ''
  else if (/^Measurement execution/u.test(text))
    fix = 'Choose a smaller region or raise maxExecutionBytes and maxExecutionReads in "limits".'
  else if (/\bmax(?:Width|Height)\b/u.test(text))
    fix = 'Choose a smaller region, or make the result smaller with resize.'
  else if (cause instanceof ImageError && cause.code === 'LIMIT_EXCEEDED')
    fix = 'Choose a smaller region or raise maxWorkingBytes in "limits".'
  else if (/exceeds max(?:Tile|InFlight|Leased|Operation|Total)/u.test(text)) {
    fix = 'Choose a smaller region or raise maxWorkingBytes in "limits".'
    // The tile runtime reports its limits as plain errors.
    cause = limitExceeded(text)
  } else if (step === 0) fix = 'Check that the file is complete and that inspect can open it.'
  else if (block.includes('.')) fix = `Check the run function of ${block}.`
  const failure = new StepError(step, block, cause, fix)
  return inside ? outerFailure(failure, inside) : failure
}

export const kindNames: Readonly<Record<ImageKind, string>> = {
  color: 'colors',
  values: 'measured values',
  mask: 'a mask',
  labels: 'numbered objects',
}
