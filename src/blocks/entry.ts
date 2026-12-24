import { invalidInput } from '../errors.ts'
import type { SelectionOptions } from '../inspect/selection.ts'
import type { InspectionLimits, InspectionOptions } from '../inspect/types.ts'
import { normalizeOperationJsonObject } from '../json-value.ts'
import {
  chosenPicture,
  type DrawnPage,
  isDrawnPage,
  type PictureInput,
  splitPicture,
} from '../picture.ts'
import type { Program } from '../programs/types.ts'
import type { ImageInput } from '../source.ts'
import type { OpenInput } from '../view/open-file.ts'
import { createOpening, defined, isChain, type Opening } from './chain.ts'
import { type Block, checkKeys } from './definitions.ts'
import type { Host } from './host.ts'
import type { OpenSelection } from './options.ts'
import { checkOpen, selection } from './other.ts'
import type { FileInput, Input } from './sources.ts'

/** What stays open between the results of one opening. */
export interface KeepOptions {
  /**
   * Bytes of finished work that stay in memory for the next result, such as decoded tiles and the
   * images between the steps. Then a program with another last step runs only that step. The file
   * stays open too, so call `close()` at the end. At most half of `maxWorkingBytes` is used. It is 0
   * without this option: nothing stays, and each result opens the file again.
   */
  readonly cacheBytes?: number
}

/** What to read from the file. */
export interface OpenOptions
  extends Omit<InspectionOptions, 'dataset' | 'page'>,
    OpenSelection,
    KeepOptions {}

export interface RunOptions<Source>
  extends Omit<InspectionOptions, 'dataset' | 'page'>,
    KeepOptions {
  /** The other files that the program names in "open.file". */
  readonly inputs?: Readonly<Record<string, Source>>
  /** The custom blocks that the program names. */
  readonly blocks?: readonly Block[]
}

const limitNames = [
  'maxWorkingBytes',
  'maxInputBytes',
  'maxPixels',
  'maxDecodedBytes',
  'maxMetadataBytes',
  'maxMetadataReads',
  'maxIdentityBytes',
  'maxExecutionBytes',
  'maxExecutionReads',
] as const satisfies readonly (keyof InspectionLimits)[]
const inputOptions = ['name', 'companions', 'limits', 'signal', 'cacheBytes'] as const

const isObject = (value: unknown): value is object => typeof value === 'object' && value !== null

/**
 * The options that belong to a call and not to a program. A result can be asked for much later, so
 * changes to the objects of the caller must not reach it. Image data is shared, not copied.
 */
export function inputOf(options: InspectionOptions & KeepOptions) {
  const { name, companions, limits, signal, cacheBytes: keep } = options
  if (name !== undefined && (typeof name !== 'string' || !name))
    throw invalidInput('Set "name" to the file name, such as "scan.tif".')
  if (signal !== undefined && !(signal instanceof AbortSignal))
    throw invalidInput('Set "signal" to the signal of an AbortController.')
  if (keep !== undefined && (!Number.isSafeInteger(keep) || keep < 0))
    throw invalidInput('Set "cacheBytes" to a whole number of bytes, or to 0 to keep nothing.')
  if (companions !== undefined && !isObject(companions))
    throw invalidInput('Set "companions" to a list of files, or to { resolve }.')
  if (limits !== undefined) {
    if (!isObject(limits)) throw invalidInput('Set "limits" to an object.')
    checkKeys(limits, limitNames, 'limit')
    for (const [name, limit] of Object.entries(limits))
      if (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 1))
        throw invalidInput(`Set "${name}" in "limits" to a whole number above 0.`)
  }
  return {
    file: {
      ...(name === undefined ? {} : { name }),
      ...(companions && {
        companions:
          'resolve' in companions
            ? companions
            : companions.map((file) =>
                'input' in file ? { name: file.name, input: file.input } : file,
              ),
      }),
    },
    run: { ...(limits && { limits: { ...limits } }), ...(signal && { signal }) },
    keep,
  }
}

export function checkedOpen(value: object) {
  if ('file' in value)
    throw invalidInput('"file" belongs to a second image. Pass the first image as the input.')
  checkKeys(value, selection, 'open field')
  const { file: _file, ...open } = checkOpen(normalizeOperationJsonObject(defined(value)))
  return open
}

/**
 * Build `openImage` and `run` for one platform. `disk` makes temporary storage for `view()`. Tests
 * also choose the tile size.
 */
export function createEntry<Source>(
  resolve: (
    input: Source | URL | ImageInput,
    options: SelectionOptions,
  ) => ReturnType<Input['resolve']>,
  platform: Input['platform'],
  loadHost: () => Promise<typeof import('./host.ts')>,
  disk?: OpenInput['disk'],
  tileSize?: number,
  pathInput?: (path: string) => Source,
) {
  /** One `resolve` stands for one file, however often a program names it. */
  function fileOf(source: DrawnPage | Source | URL | ImageInput, what: string): FileInput {
    if (isChain(source))
      throw invalidInput(
        `This is an image that is open already. Use its methods, or pass the file as ${what}.`,
      )
    if (source === undefined || source === null) throw invalidInput(`Pass a file as ${what}.`)
    const input = source instanceof URL ? new URL(source.href) : source
    return {
      resolve: async (options) =>
        isDrawnPage(input)
          ? { input: (await import('../inspect/drawn-page.ts')).pageInput(input), options }
          : resolve(input, options),
    }
  }

  function start(
    source: DrawnPage | Source | URL,
    options: InspectionOptions & KeepOptions,
    open: ReturnType<typeof checkedOpen>,
    program: Pick<Parameters<typeof createOpening>[0], 'steps' | 'blocks' | 'inputs' | 'outputs'>,
  ): Opening {
    const { file, run, keep } = inputOf(options)
    const { resolve } = fileOf(source, 'the first argument')
    const input = { resolve, platform, select: { ...open, ...file, ...run } }
    let loading: Promise<Host> | undefined
    // Results of one turn wait for the same promise, so that they still share their reads.
    const host = () => {
      loading ??= loadHost().then(
        ({ Host }) => new Host({ ...input, ...(disk ? { disk } : {}) }, { size: tileSize, keep }),
      )
      // After a lost connection the next result tries again.
      loading.catch(() => {
        loading = undefined
      })
      return loading
    }
    return createOpening({
      host,
      file: { resolve, select: file },
      other(value) {
        const { file, options } = splitPicture<DrawnPage | ImageInput | string | URL, OpenOptions>(
          value,
          {},
        )
        const source = typeof file === 'string' ? pathInput?.(file) : file
        if (source === undefined) throw invalidInput('Pass bytes, a File or a URL in the browser.')
        return {
          file: fileOf(source, 'with'),
          open: normalizeOperationJsonObject(checkedOpen(options)),
          steps: [],
        }
      },
      open: normalizeOperationJsonObject(open),
      ...program,
    })
  }

  return {
    openImage(input: PictureInput<DrawnPage | Source | URL>, given: OpenOptions = {}): Opening {
      const { file: source, options } = splitPicture<DrawnPage | Source | URL, OpenOptions>(
        input,
        given,
      )
      if (!isObject(options)) throw invalidInput('Pass the options as an object.')
      const { name: _name, companions, limits, signal, cacheBytes, ...open } = options
      return start(source, options, checkedOpen(open), { steps: [], blocks: new Map() })
    },

    run(
      input: PictureInput<DrawnPage | Source | URL>,
      program: Program,
      options: RunOptions<Source | URL> = {},
    ): Opening {
      const { file: source, options: choice } = splitPicture<DrawnPage | Source | URL, OpenOptions>(
        input,
        {},
      )
      if (!isObject(options)) throw invalidInput('Pass the options as an object.')
      checkKeys(options, [...inputOptions, 'reader', 'inputs', 'blocks'], 'run option')
      if (!isObject(program)) throw invalidInput('Pass a program object. Parse JSON text first.')
      checkKeys(program, ['version', 'library', 'open', 'steps', 'outputs'], 'program field')
      const { version, open = {}, steps, outputs } = program
      if (version !== 1)
        throw invalidInput(`Program version ${String(version)} is not supported. Use version 1.`)
      if (!isObject(open)) throw invalidInput('Set "open" to an object.')
      if (!Array.isArray(steps))
        throw invalidInput('Set "steps" to a list, such as [{ "gray": {} }].')
      const { blocks: supplied = [], inputs = {}, reader } = options
      const blocks = new Map(supplied.map((block) => [block.name, block]))
      if (blocks.size !== supplied.length) throw invalidInput('Supply each custom block once.')
      const files = Object.entries(inputs).map(([name, input]): [string, FileInput] => {
        if (name === 'source') throw invalidInput('"source" is the first image. Use another name.')
        return [name, fileOf(input, `"${name}" of "inputs"`)]
      })
      return start(
        source,
        options,
        checkedOpen({ ...open, ...(reader ? { reader } : {}), ...chosenPicture(choice) }),
        {
          blocks,
          steps: steps.map((step) => normalizeOperationJsonObject(step)),
          ...(files.length ? { inputs: new Map(files) } : {}),
          ...(outputs === undefined ? {} : { outputs }),
        },
      )
    },
  }
}
