import { ImageError, invalidInput, limitExceeded } from '../errors.ts'
import {
  normalizeOperationJsonObject,
  type OperationJsonObject,
  type OperationJsonValue,
} from '../operations/descriptor.ts'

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

/** A custom block from `defineBlock`. Pass it to `use()` and to `run()`. */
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
/** Leaving out `component` has a meaning of its own, so it has no default value. */
const optional = ['component'] as const

interface Definition {
  readonly purpose: string
  readonly inputs: readonly ('image' | 'table')[]
  readonly outputs: readonly ('image' | 'table')[]
  readonly parameters: BlockParameters
  /** Exactly one of these parameters is required. */
  readonly choose?: readonly string[]
  /** These parameters may be left out, although they have no default. */
  readonly optional?: readonly string[]
  readonly example: readonly OperationJsonObject[]
}

/** The only description of the built-in blocks. Types, checks, docs and tool definitions use it. */
export const definitions = {
  region: {
    purpose:
      'Keep a rectangle. Positions count from the top left of the source image at full resolution, also after an earlier region.',
    inputs: ['image'],
    outputs: ['image'],
    parameters: {
      x: { type: 'integer', minimum: 0, description: 'Left edge in full-resolution pixels.' },
      y: { type: 'integer', minimum: 0, description: 'Top edge in full-resolution pixels.' },
      width: { type: 'integer', minimum: 1, description: 'Width in full-resolution pixels.' },
      height: { type: 'integer', minimum: 1, description: 'Height in full-resolution pixels.' },
    },
    example: [{ region: { x: 0, y: 0, width: 64, height: 64 } }],
  },
  gray: {
    purpose:
      'Turn colors into one gray component with Rec. 709 weights, as grayscale() does. Alpha is left out. A gray image stays as it is.',
    inputs: ['image'],
    outputs: ['image'],
    parameters: {},
    example: [{ gray: {} }],
  },
  blur: {
    purpose:
      'Smooth one component with a Gaussian. The result has that one component. Pixels near missing samples become missing.',
    inputs: ['image'],
    outputs: ['image'],
    parameters: {
      sigma: {
        type: 'number',
        exclusiveMinimum: 0,
        maximum: 64,
        description: 'Standard deviation in pixels of the selected level.',
      },
      component,
    },
    optional,
    example: [{ blur: { sigma: 1 } }],
  },
  threshold: {
    purpose:
      'Mark pixels strictly above or strictly below a value. The result is 1 where the test passes and 0 elsewhere, including missing samples.',
    inputs: ['image'],
    outputs: ['image'],
    parameters: {
      above: { type: 'number', description: 'Mark values greater than this.' },
      below: { type: 'number', description: 'Mark values less than this.' },
      component,
    },
    optional,
    choose: ['above', 'below'],
    example: [{ threshold: { above: 100 } }],
  },
  objects: {
    purpose:
      'Find groups of touching nonzero pixels and measure each one. Use threshold first. The table has one row per object.',
    inputs: ['image'],
    outputs: ['table'],
    parameters: {
      connectivity: {
        type: 'integer',
        enum: [4, 8],
        default: 8,
        description: 'Neighbours that touch: 4 for sides only, 8 to include corners.',
      },
      component,
    },
    optional,
    example: [{ threshold: { above: 100 } }, { objects: {} }],
  },
  statistics: {
    purpose:
      'Measure one component: sample counts, minimum, maximum, mean and population standard deviation. The table has one row.',
    inputs: ['image'],
    outputs: ['table'],
    parameters: { component },
    optional,
    example: [{ statistics: {} }],
  },
  outline: {
    purpose:
      'Draw the edges of the found objects in green on the source picture or on a named earlier image. Use it after objects.',
    inputs: ['table', 'image'],
    outputs: ['image'],
    parameters: {
      on: {
        type: 'string',
        default: 'source',
        description: 'Picture to draw on: source, or the name of an earlier step.',
      },
      width: {
        type: 'integer',
        minimum: 1,
        maximum: 16,
        default: 1,
        description: 'Line width in pixels, drawn inside each object.',
      },
    },
    example: [{ threshold: { above: 100 } }, { objects: {} }, { outline: {} }],
  },
} as const satisfies Record<string, Definition>

export type BuiltIn = keyof typeof definitions
type Parameters<K extends BuiltIn> = (typeof definitions)[K]['parameters']
/** Parameters of one built-in block. */
export type BlockOptions<K extends BuiltIn> = K extends 'threshold'
  ? { readonly component?: number } & (
      | { readonly above: number; readonly below?: never }
      | { readonly below: number; readonly above?: never }
    )
  : 'component' extends keyof Parameters<K>
    ? Omit<BlockArguments<Parameters<K>>, 'component'> & { readonly component?: number }
    : BlockArguments<Parameters<K>>

const isBuiltIn = (name: string): name is BuiltIn => Object.hasOwn(definitions, name)

export function checkKeys(value: object, allowed: readonly string[], what = 'field') {
  for (const key of Object.keys(value))
    if (!allowed.includes(key))
      throw invalidInput(
        `Unknown ${what} "${key}". Valid ${what}s: ${allowed.join(', ') || 'none'}.`,
      )
}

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

/** Check names, fill in defaults, then check every value. */
function resolve(
  {
    parameters,
    choose = [],
    optional = [],
  }: Pick<Definition, 'parameters' | 'choose' | 'optional'>,
  raw: OperationJsonObject,
) {
  checkKeys(raw, Object.keys(parameters), 'parameter')
  const chosen = choose.filter((key) => Object.hasOwn(raw, key))
  if (choose.length && chosen.length !== 1)
    throw invalidInput(`Set exactly one of ${choose.join(' or ')}.`)
  const used = Object.fromEntries(
    Object.entries(parameters).filter(
      ([key]) => Object.hasOwn(raw, key) || ![...choose, ...optional].includes(key),
    ),
  )
  const values: Record<string, OperationJsonValue> = { ...raw }
  for (const [key, field] of Object.entries(used))
    if (!Object.hasOwn(raw, key) && field.default !== undefined) values[key] = field.default
  matches(used, values)
  return Object.freeze(values)
}

const fieldKeys = {
  number: ['minimum', 'exclusiveMinimum', 'maximum', 'enum'],
  integer: ['minimum', 'exclusiveMinimum', 'maximum', 'enum'],
  string: ['enum'],
  boolean: [],
} as const

/** The widest built-in blur reads this many neighbours. */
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

/** Plain JSON for docs and for the tool definitions an AI model receives. */
export interface BlockDescription {
  readonly name: string
  readonly purpose: string
  readonly inputs: readonly ('image' | 'table')[]
  readonly outputs: readonly ('image' | 'table')[]
  /** Standard JSON Schema for the parameters of the step. */
  readonly parameters: {
    readonly type: 'object'
    readonly properties: BlockParameters
    readonly required: readonly string[]
    readonly additionalProperties: false
    readonly oneOf?: readonly { readonly required: readonly string[] }[]
  }
  /** Complete `steps` for a program that uses the block. */
  readonly example: readonly OperationJsonObject[]
}

function exampleValue(field: BlockParameter) {
  if (field.default !== undefined) return field.default
  if (field.type === 'boolean') return false
  if (field.type === 'string') return field.enum?.[0] ?? 'text'
  const { minimum, exclusiveMinimum, maximum = Number.MAX_SAFE_INTEGER } = field
  if (field.enum?.[0] !== undefined) return field.enum[0]
  if (minimum !== undefined) return minimum
  if (exclusiveMinimum === undefined) return Math.min(1, maximum)
  const next = Math.floor(exclusiveMinimum) + 1
  return next <= maximum ? next : (exclusiveMinimum + maximum) / 2
}

function customDefinition({ name, purpose, parameters }: Block): Definition {
  const values = Object.entries(parameters).map(([key, field]) => [key, exampleValue(field)])
  return {
    purpose,
    inputs: ['image'],
    outputs: ['image'],
    parameters,
    example: [{ [name]: Object.fromEntries(values) }],
  }
}

/** Describe every built-in block, then the custom blocks you pass. The result is yours to change. */
export function describeBlocks(blocks: readonly Block[] = []): readonly BlockDescription[] {
  const all: [string, Definition][] = [
    ...Object.entries(definitions),
    ...blocks.map((block): [string, Definition] => [block.name, customDefinition(block)]),
  ]
  const described: BlockDescription[] = all.map(
    ([name, { choose, optional = [], parameters, ...definition }]) => ({
      name,
      ...definition,
      parameters: {
        type: 'object',
        properties: parameters,
        required: Object.entries(parameters)
          .filter(
            ([key, field]) =>
              field.default === undefined && ![...(choose ?? []), ...optional].includes(key),
          )
          .map(([key]) => key),
        additionalProperties: false,
        ...(choose ? { oneOf: choose.map((key) => ({ required: [key] })) } : {}),
      },
    }),
  )
  // These are the rules that check every step, so hand out a copy.
  return structuredClone(described)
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
      { cause },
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
  if (cause instanceof ImageError && cause.code === 'EXPECT_FAILED') fix = ''
  else if (/\bRaise maxBytes\b/u.test(text)) fix = ''
  else if (/^Measurement execution/u.test(text))
    fix = 'Choose a smaller region or raise maxExecutionBytes and maxExecutionReads in "limits".'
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

/** Name the step that owns lazy pixels when a later step reads them. */
export async function* namedReads<T>(
  step: number,
  block: string,
  blocks: AsyncIterable<T>,
): AsyncGenerator<T> {
  try {
    yield* blocks
  } catch (error) {
    throw stepFailure(step, block, error)
  }
}

/** One step: a block name with its parameters, and an optional name for later steps to use. */
export type Step =
  | {
      readonly [K in BuiltIn]: { readonly [P in K]: BlockOptions<P> } & { readonly name?: string }
    }[BuiltIn]
  | { readonly [block: `${string}.${string}`]: OperationJsonObject; readonly name?: string }

/** A checked step with its defaults filled in. */
export interface CheckedStep {
  readonly block: string
  readonly values: OperationJsonObject
  readonly name?: string
  readonly custom?: Block
}

const maximumSteps = 64
const tables: readonly string[] = ['objects', 'statistics']

/** Check a whole program from its text alone. Nothing is opened or read. */
export function checkSteps(steps: unknown, blocks: ReadonlyMap<string, Block>): CheckedStep[] {
  if (!Array.isArray(steps)) throw invalidInput('Set "steps" to an array of steps.')
  if (steps.length > maximumSteps) throw invalidInput(`Use at most ${maximumSteps} steps.`)
  const available = `Available blocks: ${[...Object.keys(definitions), ...blocks.keys()].join(', ')}.`
  const images = ['source']
  const names = new Set(images)
  let previous = 'open'

  function check(raw: unknown, found: (block: string) => void): CheckedStep {
    const { name, ...rest } = normalizeOperationJsonObject(raw)
    const [block, extra] = Object.keys(rest)
    if (block === undefined) throw invalidInput(`Name one block in the step. ${available}`)
    found(block)
    if (extra !== undefined)
      throw invalidInput(`Use one block in each step. This step also has "${extra}".`)
    const custom = blocks.get(block)
    const definition: Pick<Definition, 'parameters' | 'choose' | 'optional'> | undefined =
      isBuiltIn(block) ? definitions[block] : custom
    if (!definition)
      throw invalidInput(
        block.includes('.')
          ? `The custom block "${block}" was not supplied. Pass it in "blocks". ${available}`
          : `There is no block "${block}". ${available}`,
      )
    const values = resolve(definition, normalizeOperationJsonObject(rest[block]))
    if (block === 'outline') {
      if (previous !== 'objects')
        throw invalidInput('outline draws found objects. Use it directly after objects.')
      if (typeof values.on !== 'string' || !images.includes(values.on))
        throw invalidInput(
          `There is no earlier image named "${String(values.on)}". Available images: ${images.join(', ')}.`,
        )
    } else if (tables.includes(previous))
      throw invalidInput(
        `${block} needs an image, but ${previous} gives a table. Continue from a chain that ends before ${previous}${previous === 'objects' ? ', or use outline' : ''}.`,
      )
    if (name !== undefined) {
      if (typeof name !== 'string' || !/^[\p{L}\p{N}][\p{L}\p{N} ._-]{0,63}$/u.test(name))
        throw invalidInput('Name a step with up to 64 letters, digits, spaces, dots or dashes.')
      if (names.has(name))
        throw invalidInput(`"${name}" is already used. Used names: ${[...names].join(', ')}.`)
      names.add(name)
      if (!tables.includes(block)) images.push(name)
    }
    previous = block
    return {
      block,
      values,
      ...(name === undefined ? {} : { name }),
      ...(custom ? { custom } : {}),
    }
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
