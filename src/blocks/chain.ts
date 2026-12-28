import { measurementBuild } from '../analysis/measurements/build-id.generated.ts'
import { invalidInput } from '../errors.ts'
import { isUrl } from '../host-globals.ts'
import { normalizeOperationJsonObject, type OperationJsonObject } from '../json-value.ts'
import { type DrawnPage, isDrawnPage, type PictureInput } from '../picture.ts'
import type {
  FileFacts,
  FileResult,
  OutputOptions,
  Outputs,
  Program,
  ResultFacts,
  ResultOptions,
  SinkOptions,
} from '../programs/types.ts'
import type { ImageInput } from '../source.ts'
import type { StepReport, TraceOptions } from '../view/trace.ts'
import type { ImageView, ViewOptions } from '../view/view.ts'
import { blocks, builtIn, type CustomBlocks, checkProgram, type ProgramStep } from './check.ts'

import { customDefinition } from './custom/block.ts'
import { type Block, type BlockArguments, type BlockParameters, checkKeys } from './definitions.ts'
import type { Host } from './host.ts'
import { callMeantBy, otherNames } from './names.ts'
import { type ChainValue, nestedProgram } from './nested.ts'
import type { BlockMethods } from './options.ts'
import { checkFileOptions, checkOutputs, isTableOutput, stepsFor } from './outputs.ts'
import type { ProgramPlan } from './plan.ts'
import type { LookOptions, LookPanel } from './results/look-options.ts'
import type { ModelNumbers } from './results/model.ts'
import { type ModelOptions, modelKeys } from './results/model-options.ts'
import type { PixelsResult as Pixels } from './results/pixels.ts'
import type { Answer, Want } from './session.ts'
import type { Request } from './sources.ts'
import type { Table } from './table.ts'

/** Exact samples, with the facts that give them a meaning. */
export interface PixelsResult extends Pixels, ResultFacts {}
/** The numbers that a model takes. `shape` has the length of each axis. */
export interface ModelInput<Type extends ModelOptions['type'] = ModelOptions['type']>
  extends ModelNumbers,
    ResultFacts {
  readonly type: Type
  readonly data: { readonly float32: Float32Array; readonly uint8: Uint8Array }[Type]
}

export interface LookResult extends FileResult {
  readonly mimeType: 'image/png'
  readonly panels: readonly LookPanel[]
}

/**
 * A list of steps on one image. A step returns a new chain and reads nothing, so one chain can
 * continue in several ways. Results that are asked for in the same turn share their reads.
 */
export interface Chain extends BlockMethods<Chain> {
  /** Name the latest step, so that a later step or an output can refer to it. */
  as(name: string): Chain
  /** Add a block made with `defineBlock`. */
  use<F extends BlockParameters>(
    block: Block<F>,
    ...parameters: Partial<BlockArguments<F>> extends BlockArguments<F>
      ? [parameters?: BlockArguments<F>]
      : [parameters: BlockArguments<F>]
  ): Chain
  /** The numbers of the last step that measures, such as `objects`. */
  table(options?: ResultOptions): Promise<Table>
  /** Encode the image of the last step. PNG unless `format` or `accept` says otherwise. */
  file(options?: OutputOptions & ResultOptions): Promise<FileResult>
  file(options: OutputOptions & SinkOptions): Promise<FileFacts>
  /** With a `type`, the samples in the type, order and scale that a model takes. */
  pixels<Type extends ModelOptions['type']>(
    options: ModelOptions & ResultOptions & { readonly type: Type },
  ): Promise<ModelInput<Type>>
  /** The exact samples of the last step in one typed array. */
  pixels(options?: ResultOptions): Promise<PixelsResult>
  /**
   * One PNG with a small picture of every step, or one step at full size. With `sheet` after
   * `compare`, one row for each place that changed. It carries the program as text.
   */
  look(options?: LookOptions & ResultOptions): Promise<LookResult>
  /** The outputs of the program, or the ones given here, all from one read. */
  results(outputs?: Outputs, options?: ResultOptions): Promise<Readonly<Record<string, FileResult>>>
  /**
   * The image at any zoom, in tiles for a viewer. Smaller levels that the file does not store are
   * made. The steps run on each level, so a small level is a preview. Close it at the end.
   */
  view(options?: ViewOptions): Promise<ImageView>
  /**
   * A small picture of the image and of what each step makes, with its numbers, as soon as it is
   * finished. The steps run on a small copy, so counts are estimates unless `exact` is true.
   */
  trace(options?: TraceOptions): AsyncIterableIterator<StepReport>
  /** What will be read, how often and with how much memory. Reads the headers only. */
  explain(outputs?: Outputs): Promise<ProgramPlan>
  /** The chain as a program for `run`. The result is a separate copy. */
  toJSON(): Program
  /**
   * Stop everything that belongs to this opening, and close its file. Other chains and views of it
   * stop too.
   */
  close(): Promise<void>
}

/** Usable at once. Awaiting it opens the file and reports a bad file or selection early. */
export interface Opening extends Chain, Promise<Chain> {}

/** Everything that a chain knows. */
export interface ChainState extends ChainValue {
  readonly other?: (value: PictureInput<DrawnPage | ImageInput | string | URL>) => ChainValue
  /** Runs the results. It loads with the first one. */
  readonly host: () => Promise<Host>
  readonly blocks: ReadonlyMap<string, Block>
  readonly outputs?: Outputs
}

export const customBlocks = (blocks: ReadonlyMap<string, Block>): CustomBlocks =>
  new Map(Array.from(blocks, ([name, block]) => [name, customDefinition(block)]))

export const defined = (value: object) =>
  Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined))

const isProgram = (value: object): value is Program => 'version' in value && value.version === 1

/** A program as it is saved. */
export function programOf(
  open: OperationJsonObject,
  steps: readonly OperationJsonObject[],
  outputs?: Outputs,
): Program {
  const source = {
    version: 1,
    library: measurementBuild.packageVersion,
    ...(Object.keys(open).length ? { open } : {}),
    steps,
    ...(outputs ? { outputs } : {}),
  }
  const program =
    typeof structuredClone === 'function'
      ? structuredClone(source)
      : normalizeOperationJsonObject(source)
  if (!isProgram(program)) throw invalidInput('This program cannot be saved')
  return program
}

/** One request, before it is asked. */
interface Asked {
  readonly steps: readonly ProgramStep[]
  readonly want: Want
}

function picture(value: unknown): value is PictureInput<DrawnPage | ImageInput | string | URL> {
  if (typeof value === 'string') return true
  return (
    typeof value === 'object' &&
    value !== null &&
    (isDrawnPage(value) ||
      'file' in value ||
      'read' in value ||
      (typeof Blob === 'function' && value instanceof Blob) ||
      value instanceof Uint8Array ||
      value instanceof ArrayBuffer ||
      isUrl(value))
  )
}

class Steps implements Omit<Chain, keyof BlockMethods<Chain>> {
  readonly #state: ChainState
  readonly #checked: readonly ProgramStep[]

  constructor(state: ChainState) {
    if (!methodsReady) installMethods()
    this.#state = state
    this.#checked = checkProgram(state.steps, customBlocks(state.blocks))
    if (state.outputs) checkOutputs(state.outputs, this.#checked)
  }

  static stateOf(value: unknown): ChainState | undefined {
    return typeof value === 'object' && value !== null && #state in value ? value.#state : undefined
  }

  static printed(chain: Steps): string {
    const steps = chain.#checked
    const names = ['source', ...steps.map(({ block }) => block)].join(' > ')
    const calls = steps.some(({ definition }) => definition.table)
      ? 'table()'
      : 'file(), look() or pixels()'
    return `Chain: ${names}. It has no result yet. Await ${calls} to get one.`
  }

  #next(change: Partial<ChainState>): Chain {
    // Outputs belong to a finished program. A chain that goes on has other ones.
    const { outputs: _outputs, ...state } = this.#state
    return createChain({ ...state, ...change })
  }

  /** Write chains among the parameters as programs of their own. */
  add(block: string, parameters: object): Chain {
    if (typeof parameters !== 'object' || parameters === null)
      throw invalidInput(`Pass the parameters of ${block} as an object.`)
    let state: ChainState = this.#state
    const program = (id: string, value: unknown): unknown => {
      const chain = Steps.stateOf(value)
      const named =
        typeof value === 'string' &&
        (value === 'source' || this.#checked.some((step) => step.name === value))
      const inner = chain ?? (!named && picture(value) ? state.other?.(value) : undefined)
      if (!inner) return value
      const { value: nested, inputs } = nestedProgram(state, id, inner)
      state = {
        ...state,
        inputs,
        blocks: chain ? joined(state.blocks, chain.blocks) : state.blocks,
      }
      return nested
    }
    const fields = customBlocks(state.blocks).get(block)?.parameters ?? fieldsOf(block)
    const values = Object.entries(defined(parameters)).map(([key, value]) => {
      const field = fields?.[key]
      if (field?.type === 'image') return [key, program(key, value)]
      if (field?.type === 'array' && field.items === 'image' && Array.isArray(value))
        return [key, value.map((item: unknown, index) => program(`panel${index + 1}`, item))]
      if (field?.type !== 'images' || typeof value !== 'object' || value === null)
        return [key, value]
      return [
        key,
        Object.fromEntries(Object.entries(value).map(([id, item]) => [id, program(id, item)])),
      ]
    })
    const step = normalizeOperationJsonObject({ [block]: Object.fromEntries(values) })
    const { inputs, blocks, steps } = state
    return this.#next({ ...(inputs ? { inputs } : {}), blocks, steps: [...steps, step] })
  }

  use<F extends BlockParameters>(block: Block<F>, parameters: object = {}): Chain {
    const blocks = joined(this.#state.blocks, new Map([[block.name, block]]))
    return new Steps({ ...this.#state, blocks }).add(block.name, parameters)
  }

  as(name: string): Chain {
    const last = this.#state.steps.at(-1)
    if (!last) throw invalidInput('Add a step before naming it. The first image is "source".')
    const step = normalizeOperationJsonObject({ ...last, name })
    return this.#next({ steps: [...this.#state.steps.slice(0, -1), step] })
  }

  async #ask({ steps, want }: Asked, signal: AbortSignal | undefined): Promise<Answer> {
    const { host, inputs } = this.#state
    const wanted = { steps, want, ...(inputs ? { inputs } : {}), ...(signal ? { signal } : {}) }
    return this.#suggest(host().then((host) => host.ask(wanted)))
  }

  /** A choice that the file leaves open is suggested as this program with that choice. */
  async #suggest<T>(work: Promise<T>): Promise<T> {
    try {
      return await work
    } catch (error) {
      throw await this.#suggested(error)
    }
  }
  async #suggested(error: unknown) {
    const { OpenChoiceError } = await import('./choice.ts')
    return error instanceof OpenChoiceError ? error.within(this.toJSON()) : error
  }

  #facts({ steps, exact, report, changes }: Answer, outputs?: Outputs): ResultFacts {
    return { program: programOf(this.#state.open, steps, outputs), exact, report, changes }
  }

  async table(options: ResultOptions = {}): Promise<Table> {
    checkKeys(options, ['signal'], 'option')
    const answer = await this.#ask(this.#table(this.#checked), options.signal)
    const { value } = answer
    if (!('rowCount' in value)) throw invalidInput('This program gave no table')
    const { Table } = await import('./table.ts')
    return new Table(value.rowCount, value.columns, value.axes, this.#facts(answer))
  }

  #table(steps: readonly ProgramStep[]): Asked {
    if (!steps.some(({ definition }) => definition.table))
      throw invalidInput('table() needs a step that measures. Add objects or statistics.')
    return { steps, want: { kind: 'table' } }
  }

  pixels<Type extends ModelOptions['type']>(
    options: ModelOptions & ResultOptions & { readonly type: Type },
  ): Promise<ModelInput<Type>>
  pixels(options?: ResultOptions): Promise<PixelsResult>
  async pixels(
    options: Partial<ModelOptions> & ResultOptions = {},
  ): Promise<PixelsResult | ModelInput> {
    const { signal, type, ...rest } = options
    checkKeys(options, ['signal', ...modelKeys], 'option')
    if (type !== undefined) {
      const want = { kind: 'model', ...rest, type } as const
      const answer = await this.#ask({ steps: this.#checked, want }, signal)
      const { value } = answer
      if (!('shape' in value)) throw invalidInput('This program gave no pixels')
      return { ...value, ...this.#facts(answer) }
    }
    const [first] = Object.keys(rest)
    if (first) throw invalidInput(`"${first}" needs a type. Set "type" to float32 or uint8.`)
    const answer = await this.#ask({ steps: this.#checked, want: { kind: 'pixels' } }, signal)
    const { value } = answer
    if (!('sampleType' in value)) throw invalidInput('This program gave no pixels')
    return { ...value, ...this.#facts(answer) }
  }

  file(options?: OutputOptions & ResultOptions): Promise<FileResult>
  file(options: OutputOptions & SinkOptions): Promise<FileFacts>
  async file(
    options: OutputOptions & Partial<SinkOptions> = {},
  ): Promise<FileFacts & Partial<FileResult>> {
    checkFileOptions(options, ['signal', 'sink'])
    const { signal, ...want } = options
    return this.#write({ steps: this.#checked, want: { kind: 'file', ...want } }, 'picture', signal)
  }

  async #write(asked: Asked, name: string, signal: AbortSignal | undefined) {
    const answer = await this.#ask(asked, signal)
    const { value } = answer
    if (!('output' in value)) throw invalidInput('This program gave no file')
    const { bytes, mimeType, size, width, height, output } = value
    const facts = this.#facts(answer, { [name]: output })
    return { ...(bytes ? { bytes } : {}), mimeType, size, width, height, ...facts }
  }

  async look(options: LookOptions & ResultOptions = {}): Promise<LookResult> {
    checkKeys(options, ['panelSize', 'step', 'region', 'sheet', 'signal'], 'option')
    const { signal, step, ...want } = options
    const { checkLook, stepsUpTo } = await import('./results/look-options.ts')
    checkLook(options)
    const steps = stepsUpTo(this.#checked, step)
    const single = step !== undefined || want.region !== undefined
    const answer = await this.#ask({ steps, want: { kind: 'look', ...want, single } }, signal)
    const { value } = answer
    if (!('panels' in value)) throw invalidInput('This program gave no picture')
    const { withProgram } = await import('./results/look-program.ts')
    const facts = this.#facts(answer)
    const bytes = withProgram(value.bytes, facts.program)
    return { ...value, bytes, size: bytes.length, ...facts }
  }

  #outputs(outputs: unknown = this.#state.outputs): Outputs {
    if (outputs === undefined)
      throw invalidInput(
        'This chain has no outputs. Name them, such as results({ table: { format: "csv" }, picture: { format: "webp" } }).',
      )
    return checkOutputs(outputs, this.#checked)
  }

  async results(
    outputs?: Outputs,
    options: ResultOptions = {},
  ): Promise<Readonly<Record<string, FileResult>>> {
    checkKeys(options, ['signal'], 'option')
    const { signal } = options
    const wanted = Object.entries(this.#outputs(outputs))
    const files = await Promise.all(
      wanted.map(async ([name, output]): Promise<[string, FileResult]> => {
        const steps = stepsFor(this.#checked, output, name)
        if (!isTableOutput(output)) {
          const { from: _from, ...rest } = output
          const file = await this.#write({ steps, want: { kind: 'file', ...rest } }, name, signal)
          const { bytes } = file
          if (!bytes) throw invalidInput('This program gave no file')
          return [name, { ...file, bytes }]
        }
        const { format } = output
        const answer = await this.#ask(this.#table(steps), signal)
        const { value } = answer
        if (!('rowCount' in value)) throw invalidInput('This program gave no table')
        const { tableFile } = await import('./results/table-file.ts')
        return [
          name,
          {
            ...tableFile(value, format, answer.exact),
            ...this.#facts(answer, { [name]: { format } }),
          },
        ]
      }),
    )
    return Object.fromEntries(files)
  }

  async explain(outputs?: Outputs): Promise<ProgramPlan> {
    const { host, inputs } = this.#state
    const wanted = Object.entries(
      outputs === undefined && !this.#state.outputs
        ? { result: this.#checked.some((step) => step.definition.table) ? { format: 'csv' } : {} }
        : this.#outputs(outputs),
    )
    const { planOf } = await import('./plan.ts')
    const requests = wanted.map(([name, output]) => {
      const steps = stepsFor(this.#checked, output, name)
      const files = inputs ? { inputs } : {}
      if (isTableOutput(output)) return { ...this.#table(steps), ...files }
      const { from: _from, ...rest } = output
      return { steps, want: { kind: 'file', ...rest } as const, ...files }
    })
    return planOf(
      wanted.map(([name]) => name),
      await this.#suggest(host().then((host) => host.plan(requests))),
    )
  }

  #request(): Request {
    const { inputs } = this.#state
    return { steps: this.#checked, ...(inputs ? { inputs } : {}) }
  }

  async view(options: ViewOptions = {}): Promise<ImageView> {
    checkKeys(options, ['tileSize', 'store', 'signal'], 'option')
    const { host } = this.#state
    return this.#suggest(host().then((host) => host.view(this.#request(), options)))
  }

  async *trace(options: TraceOptions = {}): AsyncGenerator<StepReport, void> {
    checkKeys(options, ['size', 'signal'], 'option')
    try {
      const host = await this.#state.host()
      yield* host.trace(this.#request(), options)
    } catch (error) {
      throw await this.#suggested(error)
    }
  }

  toJSON(): Program {
    const { open, steps, outputs } = this.#state
    return programOf(open, steps, outputs)
  }

  async close(): Promise<void> {
    await (await this.#state.host()).close()
  }

  /** Open the file, and return the chain without `then`, so that awaiting it ends here. */
  protected async ready(): Promise<Chain> {
    await this.#suggest(this.#state.host().then((host) => host.open()))
    return createChain(this.#state)
  }
}

/** What a chain opens and does, or nothing for any other value. */
export const chainState = (value: unknown): ChainState | undefined => Steps.stateOf(value)
export const isChain = (value: unknown): value is Chain => chainState(value) !== undefined

const fieldsOf = (block: string) => blocks.get(block)?.parameters

function joined(a: ReadonlyMap<string, Block>, b: ReadonlyMap<string, Block>) {
  const blocks = new Map(a)
  for (const [name, block] of b) {
    const known = blocks.get(name)
    if (known && known !== block)
      throw invalidInput(`This chain already uses another block named "${name}".`)
    blocks.set(name, block)
  }
  return blocks
}

const sides: readonly string[] = ['x', 'y', 'width', 'height']
const rectangle = (value: object) =>
  Object.fromEntries(Object.entries(value).filter(([key]) => sides.includes(key)))

// One method for each block, from the same list that checks a program.
const method = (run: (this: Steps, ...values: never[]) => unknown, enumerable = false) => ({
  value: run,
  enumerable,
  configurable: true,
  writable: true,
})
// Most imports never open a chain. Install the methods once, on the first one.
let methodsReady = false
function installMethods() {
  for (const block of Object.keys(builtIn))
    Object.defineProperty(
      Steps.prototype,
      block,
      method(function (this: Steps, parameters: object = {}) {
        // A row of a table has more columns than a region needs.
        return this.add(block, block === 'region' ? rectangle(parameters) : parameters)
      }),
    )
  for (const name of otherNames())
    if (!(name in Steps.prototype))
      Object.defineProperty(
        Steps.prototype,
        name,
        method(() => {
          throw invalidInput(`There is no method ${name}(). Use ${callMeantBy(name)}.`)
        }),
      )
  // console.log in Node.js asks for this. Without it a chain prints as "Steps {}".
  Object.defineProperty(
    Steps.prototype,
    Symbol.for('nodejs.util.inspect.custom'),
    method(function (this: Steps) {
      return Steps.printed(this)
    }),
  )
  methodsReady = true
}

export const createChain = (state: ChainState): Chain => ready(new Steps(state))
function ready(steps: object): Chain {
  if (!isChain(steps)) throw invalidInput('This is no chain')
  return steps
}

class Opened extends Steps implements Promise<Chain> {
  readonly [Symbol.toStringTag] = 'Opening'
  #opened: Promise<Chain> | undefined

  #open() {
    this.#opened ??= this.ready()
    return this.#opened
  }
  // biome-ignore lint/suspicious/noThenProperty: an opening can be awaited.
  then<A = Chain, B = never>(
    done?: ((chain: Chain) => A | PromiseLike<A>) | null,
    failed?: ((reason: unknown) => B | PromiseLike<B>) | null,
  ): Promise<A | B> {
    return this.#open().then(done, failed)
  }
  catch<B = never>(failed?: ((reason: unknown) => B | PromiseLike<B>) | null): Promise<Chain | B> {
    return this.#open().catch(failed)
  }
  finally(done?: (() => void) | null): Promise<Chain> {
    return this.#open().finally(done)
  }
}

const isOpening = (value: object): value is Opening => isChain(value) && 'then' in value

/** A chain that can also be awaited. Nothing is read until then, or until a result is asked for. */
export function createOpening(state: ChainState): Opening {
  const opening: object = new Opened(state)
  if (!isOpening(opening)) throw invalidInput('This is no opening')
  return opening
}
