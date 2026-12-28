import { replaced } from '../cli/arguments.ts'
import type { CommandHost } from '../cli/host.ts'
import { inputConflict } from '../cli/picture.ts'
import { ImageError, invalidInput } from '../errors.ts'
import { storeRoots } from '../inspect/collection.ts'
import { isHttpInput } from '../inspect/flags.ts'
import type { InspectionOptions } from '../inspect/types.ts'
import { isDrawnPage } from '../picture.ts'
import { Uint8ArraySink } from '../sink.ts'
import { browserInput } from '../view/browser-input.ts'
import { companionsIn } from './companions.ts'
import type { CommandFiles, CommandOptions } from './types.ts'

/** Resolve . and .. for a shell that gives no file identities. */
function normalized(path: string) {
  const parts: string[] = []
  for (const part of path.split('/')) {
    if (!part || part === '.') continue
    if (part !== '..') parts.push(part)
    else if (parts.length && parts.at(-1) !== '..') parts.pop()
    else if (!path.startsWith('/')) parts.push(part)
  }
  return (path.startsWith('/') ? '/' : '') + parts.join('/')
}

/** A file of the shell, in memory. */
interface Opened extends Required<Pick<InspectionOptions, 'name'>> {
  readonly bytes: Uint8Array
  readonly companions?: InspectionOptions['companions']
}

const mib = 2 ** 20
export const defaultOutputBytes = 64 * mib
/** `-` is what was piped in, or what goes to the next command. */
const pipe = '-'
const shown = (value: number) => value.toLocaleString('en-US')

/** The words of a system error, without the paths in it: `EROFS: read-only file system, open '/a'`. */
function reasonOf(error: unknown) {
  const [, reason] =
    (error instanceof Error && /^E[A-Z0-9]+: ([^,'"/]+)/u.exec(error.message)) || []
  return reason ? `: ${reason.trim()}` : ''
}

/** Name the file when the shell refuses it. An error of the library or a cancelled call stays. */
async function named<T>(work: Promise<T>, what: string, signal: AbortSignal): Promise<T> {
  try {
    return await work
  } catch (error) {
    signal.throwIfAborted()
    throw error instanceof ImageError ? error : invalidInput(`${what}${reasonOf(error)}.`)
  }
}

const isPdf = (bytes: Uint8Array) =>
  String.fromCharCode(...bytes.subarray(0, 1024)).includes('%PDF-')

/**
 * Commands on the files of a shell. `piped` gives what a command wrote to `-`, and `toPipe` tells
 * if it was asked to.
 */
export function filesHost(
  files: CommandFiles,
  { stdin, limits = {}, fonts, words }: CommandOptions,
  signal: AbortSignal,
): { readonly host: CommandHost<Opened>; piped(): Uint8Array | undefined; toPipe(): boolean } {
  const { maxOutputBytes = defaultOutputBytes, ...reading } = limits
  const { maxInputBytes = 256 * mib } = reading
  let piped: Uint8Array | undefined
  let toPipe = false
  const checkSize = (path: string, bytes: number) => {
    if (bytes > maxInputBytes)
      throw new ImageError(
        'LIMIT_EXCEEDED',
        `"${path}" has ${shown(bytes)} bytes, and this shell opens files up to ${shown(maxInputBytes)} bytes.`,
        {
          details: {
            stage: 'open',
            limit: 'maxInputBytes',
            unit: 'bytes',
            allowed: maxInputBytes,
            ...(Number.isSafeInteger(bytes) && { required: bytes }),
          },
        },
      )
  }
  const checkOutput = (bytes: number, complete = true) => {
    if (bytes > maxOutputBytes)
      throw new ImageError(
        'LIMIT_EXCEEDED',
        `The output is larger than ${shown(maxOutputBytes)} bytes, the most that this shell writes. Check the shell limit before retrying.`,
        {
          details: {
            stage: 'write',
            limit: 'maxOutputBytes',
            unit: 'bytes',
            allowed: maxOutputBytes,
            // A buffered prefix cannot tell us the size of the finished file.
            ...(complete && { required: bytes }),
            bytesWritten: 0,
          },
        },
      )
  }
  /** The files of the shell, with a size check and errors that name the path. */
  const safe: CommandFiles = {
    stat: (path) => named(files.stat(path), `"${path}" cannot be opened`, signal),
    list: (path) => named(files.list(path), `"${path}" cannot be listed`, signal),
    write: (path, data, options) =>
      named(files.write(path, data, options), `"${path}" cannot be written`, signal),
    async read(path) {
      const info = await safe.stat(path)
      if (info) checkSize(path, info.bytes)
      signal.throwIfAborted()
      const bytes = await named(files.read(path), `"${path}" cannot be read`, signal)
      // The size can be unknown before, as for a file that is made on the first read.
      checkSize(path, bytes.length)
      return bytes
    },
  }
  const nameOf = (path: string) => (path === pipe ? 'stdin' : path.slice(path.lastIndexOf('/') + 1))
  const about = ({ name, companions }: Opened) => ({ name, ...(companions && { companions }) })

  const paths = new Map<string, string>()
  const ids = new Map<string, string>()
  let conflict: string | undefined
  const protect = async (path: string) => {
    conflict ??= paths.get(normalized(path))
    if (ids.size) {
      const id = (await safe.stat(path))?.id
      if (id !== undefined) conflict ??= ids.get(id)
    }
    if (conflict) throw inputConflict(conflict)
  }
  const host: CommandHost<Opened> = {
    program: 'purejsimage',
    nameOf,
    async open(path) {
      if (path === pipe) {
        if (!stdin?.length)
          throw invalidInput('Nothing was piped in. Use cat FILE | purejsimage COMMAND -.')
        checkSize('-', stdin.length)
        return { name: 'stdin', bytes: stdin }
      }
      if (isHttpInput(path))
        throw invalidInput(
          'This command does not use the network. Save the file first, and give its path.',
        )
      const info = await safe.stat(path)
      if (!info) throw invalidInput(`There is no file at "${path}"`)
      let main = path
      if (info.folder) {
        const base = path.endsWith('/') ? path : `${path}/`
        const names = await safe.list(path)
        const root = storeRoots.find((name) => names.includes(name))
        if (!root)
          throw invalidInput(`"${path}" is a folder, but not a Zarr store. Select one file.`)
        main = base + root
      }
      const name = nameOf(main)
      if (paths.size) await protect(main)
      return {
        name,
        bytes: await safe.read(main),
        companions: companionsIn(main.slice(0, main.length - name.length), name, {
          ...safe,
          async read(path) {
            if (paths.size) await protect(path)
            return safe.read(path)
          },
        }),
      }
    },
    async limits(path) {
      if (path !== undefined)
        throw invalidInput('There is no --limits here. The person who runs this shell sets them.')
      return { ...reading, maxInputBytes }
    },
    isPdf: ({ name, bytes }) => /\.pdf$/iu.test(name) || isPdf(bytes),
    inspect: async (file, options) =>
      (await import('../inspect/index.ts')).inspect(file.bytes, { ...options, ...about(file) }),
    async fonts(choice) {
      if (choice !== undefined && choice !== 'none')
        throw invalidInput(
          'There are no font folders here. Leave out --fonts, or use --fonts none for the built-in letters.',
        )
      return fonts && choice === undefined ? { fonts } : {}
    },
    scanHint: 'This shell has no program that reads scans.',
    async words(choice, hidden) {
      if (choice !== undefined)
        throw invalidInput(
          `There is no --words here. ${words ? 'Pages without stored words are read without it' : 'The person who runs this shell can add a function that reads scans'}.`,
        )
      return { words, ...replaced(words !== undefined, hidden) }
    },
    async pages({ bytes }, { limits, signal }, choice, reading) {
      return (await import('../pdf-pages/index.ts')).openPdfPages(bytes, {
        ...(limits && { limits }),
        ...(signal && { signal }),
        ...(await host.fonts(choice)),
        ...reading,
      })
    },
    viewed(file) {
      // Without the temporary files of a browser, because a command writes only to its shell.
      const { resolve, platform } = browserInput(isDrawnPage(file) ? file : file.bytes)
      const companions = isDrawnPage(file) ? undefined : file.companions
      return {
        platform,
        resolve: (options) => resolve({ ...options, ...(companions && { companions }) }),
      }
    },
    async convert(file, recipe, options) {
      const { convert } = await import('../convert/index.ts')
      return isDrawnPage(file)
        ? convert(file, recipe, options)
        : convert(file.bytes, recipe, { ...options, ...about(file) })
    },
    async convertTo(output, file, recipe, options) {
      if (recipe.format === 'ome-zarr' && !/\.(?:zip|ozx)$/iu.test(output) && output !== pipe)
        throw invalidInput('This shell writes one file. End the output name in .zarr.zip.')
      const memory = new Uint8ArraySink()
      let written = 0
      const sink = {
        async write(chunk: Uint8Array) {
          written += chunk.length
          checkOutput(written, false)
          await memory.write(chunk)
        },
        patch: memory.patch.bind(memory),
        close: memory.close.bind(memory),
        abort: memory.abort.bind(memory),
      }
      const { convert } = await import('../convert/index.ts')
      const writing = isDrawnPage(file)
        ? convert(file, recipe, { ...options, sink })
        : convert(file.bytes, recipe, { ...options, ...about(file), sink })
      const facts = await writing.catch((error: unknown) => {
        // A step can wrap a shell refusal and suggest raising the wrong limit.
        signal.throwIfAborted()
        if (
          written > maxOutputBytes &&
          error instanceof ImageError &&
          error.cause instanceof ImageError &&
          error.cause.details?.limit === 'maxOutputBytes'
        )
          throw error.cause
        throw error
      })
      await host.write(output, memory.toUint8Array(), false, signal)
      return facts
    },
    async protect(outputs, inputs) {
      for (const path of outputs) {
        paths.set(normalized(path), path)
        const id = (await safe.stat(path))?.id
        if (id !== undefined) ids.set(id, path)
      }
      for (const path of inputs) if (path && path !== pipe) await protect(path)
      return host
    },
    async present(path, data) {
      if (conflict) throw inputConflict(conflict)
      if (data) checkOutput(data.length)
      if (path === pipe) {
        toPipe = true
        return 'nothing'
      }
      const info = await safe.stat(path)
      if (!info) return 'nothing'
      if (info.folder) throw invalidInput(`"${path}" is a folder. Choose a name for a new file.`)
      if (info.bytes !== data?.length) return 'other'
      const known = await safe.read(path)
      return known.every((byte, at) => byte === data[at]) ? 'same' : 'other'
    },
    async write(path, data, replace) {
      checkOutput(data.length)
      signal.throwIfAborted()
      if (path === pipe) piped = data
      else await safe.write(path, data, { exclusive: !replace })
    },
  }
  return { host, piped: () => piped, toPipe: () => toPipe }
}
