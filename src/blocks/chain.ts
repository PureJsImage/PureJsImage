import type { AbortOptions } from '../abort.ts'
import { invalidInput } from '../errors.ts'
import type { SelectionOptions } from '../inspect/selection.ts'
import type { InspectionOptions } from '../inspect/types.ts'
import { normalizeOperationJsonObject, type OperationJsonObject } from '../operations/descriptor.ts'
import type { CropOptions } from '../pipeline.ts'
import type { FileInput } from '../view/open-file.ts'
import type { Opened } from '../view/opened.ts'
import type { StepReport, TraceOptions } from '../view/trace.ts'
import type { ImageView, ViewOptions } from '../view/view.ts'
import { checkProgram } from './check.ts'
import {
  type Block,
  type BlockArguments,
  type BlockOptions,
  type BlockParameters,
  type CheckedStep,
  checkKeys,
  checkSteps,
  type Step,
} from './definitions.ts'
import type { FileOptions, FileResult, Input, PixelsResult } from './engine.ts'
import type { LookOptions, LookResult } from './look.ts'
import type { Want } from './session.ts'
import type { Table } from './table.ts'

/** What to read from the file. The fields and errors are those of `purejsimage/inspect`. */
export interface OpenOptions extends SelectionOptions, KeepOptions {}

export interface KeepOptions {
  /**
   * Keep the file open and up to this many bytes of finished work between calls. A program with
   * another last step then starts at that step. Call `close()` when you are done. Defaults to 0,
   * which opens the file for each result. At most half of `limits.maxWorkingBytes` is used.
   */
  readonly cacheBytes?: number
}

const savedKeys = [
  'reader',
  'dataset',
  'axes',
  'at',
  'channel',
  'frame',
  'level',
  'region',
] as const
/** The part of `open` that a saved program keeps. */
export type OpenSelection = Pick<SelectionOptions, (typeof savedKeys)[number]>

/** A chain as JSON. */
export interface Program {
  readonly version: 1
  readonly open?: OpenSelection
  readonly steps: readonly Step[]
}

export interface RunOptions
  extends Pick<InspectionOptions, 'name' | 'companions' | 'limits'>,
    KeepOptions {
  /** The custom blocks that the program names. */
  readonly blocks?: readonly Block[]
  /** Cancels opening the input and every later result. */
  readonly signal?: AbortSignal
}

const defined = (value: object) =>
  Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined))

/** What all chains of one opening share. */
interface Shared extends FileInput {
  /** Only with `cacheBytes`. */
  readonly opened?: Opened
}

/**
 * An immutable list of steps on one input. Adding a step returns a new chain and reads nothing, so
 * one chain can continue in several ways. The file is opened again for each result and closed
 * before the result is returned, unless `cacheBytes` keeps it open.
 */
export class Chain {
  readonly #input: Shared
  readonly #blocks: ReadonlyMap<string, Block>
  readonly #steps: readonly OperationJsonObject[]
  readonly #checked: readonly CheckedStep[]

  /** @internal Use `open` or `run`. */
  constructor(
    input: Shared,
    blocks: ReadonlyMap<string, Block>,
    steps: readonly OperationJsonObject[],
  ) {
    this.#input = input
    this.#blocks = blocks
    this.#steps = Object.freeze([...steps])
    this.#checked = checkSteps(steps, blocks)
  }

  #add(name: string, parameters: object, blocks = this.#blocks) {
    const step = normalizeOperationJsonObject({ [name]: defined(parameters) })
    return new Chain(this.#input, blocks, [...this.#steps, step])
  }

  /**
   * Keep a rectangle. Positions count from the source image at full resolution, also after an
   * earlier region. A table row can be passed as it is.
   */
  region({ x, y, width, height }: Readonly<CropOptions>): Chain {
    return this.#add('region', { x, y, width, height })
  }

  /** Turn colors into one gray component, with the weights of `grayscale()`. */
  gray(): Chain {
    return this.#add('gray', {})
  }

  /** Smooth one component with a Gaussian. */
  blur(options: BlockOptions<'blur'>): Chain {
    return this.#add('blur', options)
  }

  /** Mark the pixels strictly above or strictly below a value. */
  threshold(options: BlockOptions<'threshold'>): Chain {
    return this.#add('threshold', options)
  }

  /** Find and measure groups of touching nonzero pixels. */
  objects(options: BlockOptions<'objects'> = {}): Chain {
    return this.#add('objects', options)
  }

  /** Measure one component. */
  statistics(options: BlockOptions<'statistics'> = {}): Chain {
    return this.#add('statistics', options)
  }

  /** Draw the edges of the objects on the source picture or on a named image. */
  outline(options: BlockOptions<'outline'> = {}): Chain {
    return this.#add('outline', options)
  }

  /** Add a block made with `defineBlock`. */
  use<F extends BlockParameters>(
    block: Block<F>,
    ...[parameters]: Partial<BlockArguments<F>> extends BlockArguments<F>
      ? [parameters?: BlockArguments<F>]
      : [parameters: BlockArguments<F>]
  ): Chain {
    const { name } = block
    const known = this.#blocks.get(name)
    if (known && known !== block)
      throw invalidInput(`This chain already uses another block named "${name}".`)
    return this.#add(name, parameters ?? {}, new Map(this.#blocks).set(name, block))
  }

  /** Name the latest step, so that a later step can refer to its image. */
  as(name: string): Chain {
    const last = this.#steps.at(-1)
    if (!last) throw invalidInput('Add a step before naming it. The first image is "source".')
    const step = normalizeOperationJsonObject({ ...last, name })
    return new Chain(this.#input, this.#blocks, [...this.#steps.slice(0, -1), step])
  }

  #end(result: string, wanted: 'image' | 'table') {
    const last = this.#checked.at(-1)?.block ?? 'open'
    const ends = last === 'objects' || last === 'statistics' ? 'table' : 'image'
    if (ends !== wanted)
      throw invalidInput(
        wanted === 'table'
          ? `${result} needs a table, but ${last} gives an image. Add objects or statistics.`
          : `${result} needs an image, but ${last} gives a table. Add outline after objects, or use a chain that ends before ${last}.`,
      )
  }

  /** One result from the file that `cacheBytes` keeps open. */
  async #ask(opened: Opened, want: Want, signal: AbortSignal | undefined) {
    const steps = checkProgram(this.#steps)
    const { value } = await opened.answer({ steps, want, ...(signal ? { signal } : {}) })
    return value
  }

  /** Measure the objects or statistics of the last step. */
  async table(options: AbortOptions = {}): Promise<Table> {
    checkKeys(options, ['signal'], 'option')
    this.#end('table()', 'table')
    const { opened } = this.#input
    if (opened) {
      const value = await this.#ask(opened, { kind: 'table' }, options.signal)
      if ('rowCount' in value) return value
    }
    const { readTable } = await import('./engine.ts')
    return readTable(this.#input, this.#checked, options.signal)
  }

  /**
   * Encode the image of the last step. Colors keep their channels, and any other image shows its
   * first component in gray. Use `pixels()` for exact values.
   */
  async file(options: FileOptions & AbortOptions = {}): Promise<FileResult> {
    checkKeys(options, ['format', 'quality', 'maxBytes', 'signal'], 'option')
    this.#end('file()', 'image')
    const { format = 'png', quality, maxBytes } = options
    if (!['png', 'jpeg', 'webp'].includes(format))
      throw invalidInput(`Unknown format "${format}". Choose png, jpeg or webp.`)
    if (quality !== undefined) {
      if (format === 'png') throw invalidInput('PNG has no quality. Use jpeg or webp.')
      if (!Number.isInteger(quality) || quality < 1 || quality > 100)
        throw invalidInput('Set quality to a whole number from 1 to 100.')
    }
    if (maxBytes !== undefined && (!Number.isSafeInteger(maxBytes) || maxBytes < 1))
      throw invalidInput('Set maxBytes to a positive whole number.')
    const { opened } = this.#input
    if (opened) {
      const { signal, ...rest } = options
      const value = await this.#ask(opened, { kind: 'file', ...rest }, signal)
      if ('bytes' in value) return value
    }
    const { readFile } = await import('./engine.ts')
    return readFile(this.#input, this.#checked, options, options.signal)
  }

  /** Read the exact samples of the last step into one typed array. */
  async pixels(options: AbortOptions = {}): Promise<PixelsResult> {
    checkKeys(options, ['signal'], 'option')
    this.#end('pixels()', 'image')
    const { opened } = this.#input
    if (opened) {
      const value = await this.#ask(opened, { kind: 'pixels' }, options.signal)
      if ('data' in value) return value
    }
    const { readPixels } = await import('./engine.ts')
    return readPixels(this.#input, this.#checked, options.signal)
  }

  /** Draw a small labelled picture of every step in one PNG. */
  async look(options: LookOptions & AbortOptions = {}): Promise<LookResult> {
    checkKeys(options, ['panelSize', 'signal'], 'option')
    const { panelSize = 320 } = options
    if (!Number.isSafeInteger(panelSize) || panelSize < 64 || panelSize > 1024)
      throw invalidInput('Set panelSize to a whole number from 64 to 1024.')
    const { look } = await import('./look.ts')
    return look(this.#input, this.#checked, panelSize, options.signal)
  }

  /**
   * Tiles of the last step at any zoom, for a viewer. The file stays open until the view closes. A
   * program runs on smaller samples when you zoom out, so read numbers from `table()` and not from
   * a view.
   */
  async view(options: ViewOptions = {}): Promise<ImageView> {
    checkKeys(options, ['tileSize', 'store', 'signal'], 'option')
    this.#end('view()', 'image')
    const steps = checkProgram(this.#steps)
    const { opened } = this.#input
    if (opened) return opened.view(steps, options)
    const { openView } = await import('../view/view.ts')
    return openView(this.#input, steps, options)
  }

  /**
   * What each step makes of a small copy of the image, one report after the other. A step that
   * fails gives its message, and it is the last report.
   */
  async *trace(options: TraceOptions = {}): AsyncGenerator<StepReport, void, undefined> {
    checkKeys(options, ['size', 'signal'], 'option')
    const steps = checkProgram(this.#steps)
    const { opened } = this.#input
    if (opened) return yield* opened.trace(steps, options)
    const { openTrace } = await import('../view/trace.ts')
    yield* openTrace(this.#input, steps, options)
  }

  /**
   * Close the file that `cacheBytes` keeps open, for all chains of this opening. Their views and
   * unfinished results stop.
   */
  async close(): Promise<void> {
    await this.#input.opened?.close()
  }

  /**
   * The chain as a program for `run`. Names, companions, limits and signals are not saved. The
   * result is a separate copy. You can edit it and run it, and this chain stays the same.
   */
  toJSON(): { version: 1; open: OperationJsonObject; steps: readonly OperationJsonObject[] } {
    const { select } = this.#input
    const open = Object.fromEntries(savedKeys.map((key) => [key, select[key]]))
    return structuredClone({
      version: 1,
      open: normalizeOperationJsonObject(defined(open)),
      steps: this.#steps,
    })
  }
}

/** Build `open` and `run` for one platform. Tests also choose the tile size. */
export function createEntry<Source>(
  resolve: (input: Source | URL, options: SelectionOptions) => ReturnType<Input['resolve']>,
  platform: Input['platform'],
  tileSize?: number,
  disk?: FileInput['disk'],
) {
  async function start(
    input: Source | URL,
    { cacheBytes = 0, ...options }: OpenOptions,
    blocks: ReadonlyMap<string, Block>,
    steps: readonly OperationJsonObject[],
  ) {
    if (!Number.isSafeInteger(cacheBytes) || cacheBytes < 0)
      throw invalidInput('Set cacheBytes to a whole number of bytes, or to 0.')
    // Later results open the input again, so changes to the caller's objects must not reach them.
    // The image data itself is shared, not copied.
    const source = input instanceof URL ? new URL(input.href) : input
    const { axes, at, region, companions, limits } = options
    const select: SelectionOptions = {
      ...options,
      ...(axes && { axes: [...axes] }),
      ...(at && { at: { ...at } }),
      ...(region && { region: { ...region } }),
      ...(companions && {
        companions:
          'resolve' in companions
            ? companions
            : companions.map((file) =>
                'input' in file ? { name: file.name, input: file.input } : file,
              ),
      }),
      ...(limits && { limits: { ...limits } }),
    }
    const file: FileInput = {
      select,
      platform,
      resolve: (options) => resolve(source, options),
      ...(tileSize === undefined ? {} : { tileSize }),
      ...(disk ? { disk } : {}),
    }
    const opener: Shared = cacheBytes
      ? { ...file, opened: new (await import('../view/opened.ts')).Opened(file, cacheBytes) }
      : file
    // Build the chain first, so a wrong program fails before the input is opened.
    const chain = new Chain(opener, blocks, steps)
    const { checkInput } = await import('./engine.ts')
    await checkInput(opener)
    return chain
  }

  return {
    async open(source: Source | URL, options: OpenOptions = {}): Promise<Chain> {
      const known = [...savedKeys, 'name', 'companions', 'limits', 'signal', 'cacheBytes']
      checkKeys(options, known, 'open field')
      return start(source, options, new Map(), [])
    },

    async run(source: Source | URL, program: Program, options: RunOptions = {}): Promise<Chain> {
      const known = ['blocks', 'name', 'companions', 'limits', 'signal', 'cacheBytes']
      checkKeys(options, known, 'run option')
      if (typeof program !== 'object' || program === null)
        throw invalidInput('Pass a program object. Parse JSON text first.')
      checkKeys(program, ['version', 'open', 'steps'], 'program field')
      const { version, open = {}, steps } = program
      if (version !== 1)
        throw invalidInput(`Program version ${String(version)} is not supported. Use version 1.`)
      if (typeof open !== 'object' || open === null) throw invalidInput('Set "open" to an object.')
      checkKeys(open, savedKeys, 'open field')
      const { blocks: supplied = [], ...rest } = options
      const blocks = new Map(supplied.map((block) => [block.name, block]))
      if (blocks.size !== supplied.length) throw invalidInput('Supply each custom block once.')
      checkSteps(steps, blocks)
      const saved = steps.map((step) => normalizeOperationJsonObject(step))
      return start(source, { ...open, ...rest }, blocks, saved)
    },
  }
}
