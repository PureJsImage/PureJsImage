import { invalidInput } from '../errors.ts'
import { browserFormats } from '../inspect/browser-formats.ts'
import type { FormatPlatform } from '../inspect/formats.ts'
import { namedInput, sourceFor } from '../inspect/source.ts'
import type { ImageInput } from '../source.ts'
import { IncrementalSha256 } from '../source-identity.ts'
import { type Question, reopen, split } from './address.ts'
import type { Store } from './lists.ts'
import { MemoryStore } from './memory.ts'
import { finishQuestion, question } from './question.ts'
import {
  browserInput,
  checkInput,
  fileReuseNote,
  type Input,
  type Listed,
  run,
  select,
} from './run.ts'
import type { Open } from './sheet.ts'
import { ask, type Snapshot } from './snapshot.ts'
import type { CopyOptions } from './types.ts'

export type Index = Uint8Array | File | FileSystemFileHandle
export type Options = CopyOptions & { index?: Index; of?: Question<ImageInput> }

async function handleStore(handle: FileSystemFileHandle) {
  let file = await handle.getFile()
  if (file.size) {
    const head = new Uint8Array(await file.slice(0, 64).arrayBuffer())
    if (![0, 32].some((i) => head[i] === 67 && head[i + 1] === 80 && head[i + 2] === 89))
      throw invalidInput('Choose an empty file or an existing copies index.')
  }
  let writer: FileSystemWritableFileStream | undefined
  async function sync() {
    if (!writer) return
    await writer.close()
    writer = undefined
    file = await handle.getFile()
  }
  return {
    size: file.size,
    async read(offset: number, size: number) {
      if (offset + size > file.size) await sync()
      return new Uint8Array(await file.slice(offset, offset + size).arrayBuffer())
    },
    async write(offset: number, bytes: Uint8Array) {
      writer ??= await handle.createWritable({ keepExistingData: true })
      await writer.write({ type: 'write', position: offset, data: Uint8Array.from(bytes) })
      this.size = Math.max(this.size, offset + bytes.length)
    },
    sync,
    abort: () => writer?.abort(),
  }
}

export const findCopies = (files: Iterable<Question<Listed>>, options?: Options) =>
  findCopiesWith(browserFormats, files, options)

export async function findCopiesWith(
  platform: FormatPlatform,
  files: Iterable<Question<Listed>>,
  options: Options = {},
) {
  checkInput(files, options)
  if (typeof files === 'string')
    throw invalidInput('Select files in the browser and pass the File objects.')

  const query =
    options.of === undefined ? undefined : await question(options.of, sourceFor, options, platform)
  const { index } = options
  const originals = new Map<string, ImageInput>()
  let self: string | undefined
  async function opened({ report, nothing }: Awaited<ReturnType<typeof run>>) {
    if (query) finishQuestion(report, query, self, nothing)
    const made = reopen(report, (name) => {
      const input = originals.get(name)
      if (!input) throw invalidInput('A selected file is missing. Choose the files again.')
      return input
    })
    if (!options.sheet) return made
    const { withGroupSheet, withSheet } = await import('./sheet.ts')
    // The files were checked before, so none of them is a web address.
    const open: Open<ImageInput> = async (input, options) => ({ input, options })
    return query
      ? withSheet(made, query, open, platform, options.signal)
      : withGroupSheet(made, open, platform, options.signal)
  }
  async function collect(store: Store) {
    // Arrays and FileLists can be walked again if their stamps changed.
    const snapshot: Snapshot | undefined =
      Array.isArray(files) || (typeof FileList !== 'undefined' && files instanceof FileList)
        ? async (wanted) => {
            const digest = new IncrementalSha256()
            const encoder = new TextEncoder()
            const sources = new Map<string, Input>()
            let count = 0
            for (const item of files) {
              if (
                !item ||
                typeof item !== 'object' ||
                (!(item instanceof File) && !('input' in item))
              )
                return { sources, count, inventory: '' }
              const { name, input } = namedInput(item)
              if (input === query?.input) self = name
              if (wanted.has(name)) originals.set(name, input)
              if (!(input instanceof File)) return { sources, count, inventory: '' }
              digest.update(encoder.encode(JSON.stringify([name, input.size, input.lastModified])))
              if (wanted.has(name)) sources.set(name, await browserInput(item))
              count++
            }
            return { sources, count, inventory: digest.digest() }
          }
        : undefined
    if (snapshot && query && store.size) {
      const cached = await ask(store, options, query, snapshot, platform)
      if (cached?.report.reused) cached.report.notes.push(fileReuseNote)
      if (cached) return cached
    }
    const inputs = []
    for (const item of files) {
      const { file, choice } = split<Listed>(item)
      const input = await browserInput(file, inputs.length)
      if (input.input === query?.input && !Object.keys(choice).length) self = input.file
      originals.set(input.file, input.input)
      inputs.push(select(input, choice))
    }
    return run(inputs, store, options, platform, query, undefined, true, snapshot)
  }
  if (index !== undefined && !(index instanceof Uint8Array) && !(index instanceof File)) {
    if (
      index?.kind !== 'file' ||
      typeof index.getFile !== 'function' ||
      typeof index.createWritable !== 'function'
    )
      throw invalidInput('Pass index bytes, a File or a writable file handle.')
    const store = await handleStore(index)
    try {
      const report = await opened(await collect(store))
      return { ...report, index }
    } finally {
      await store.abort()
    }
  }
  const store = new MemoryStore(index)
  const report = await opened(await collect(store))
  return { ...report, index: index instanceof File ? store.file() : store.bytes() }
}
