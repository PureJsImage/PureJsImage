import { browserPlatform } from '../browser-platform.ts'
import { invalidInput } from '../errors.ts'
import { namedInput, sourceFor } from '../inspect/source.ts'
import type { NamedInput } from '../inspect/types.ts'
import { IncrementalSha256 } from '../source-identity.ts'
import type { Store } from './lists.ts'
import { MemoryStore } from './memory.ts'
import { type Question, question } from './question.ts'
import { browserInput, checkOptions, type Input, run } from './run.ts'
import { ask, type Snapshot } from './snapshot.ts'
import type { CopyOptions } from './types.ts'

type Index = Uint8Array | File | FileSystemFileHandle
type Options = CopyOptions & { index?: Index; of?: Question }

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

export async function findCopies(files: Iterable<File | NamedInput>, options: Options = {}) {
  checkOptions(options)
  if (typeof files === 'string')
    throw invalidInput('Select files in the browser and pass the File objects.')

  const query =
    options.of === undefined
      ? undefined
      : await question(options.of, sourceFor, options, browserPlatform)
  const { index } = options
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
              const { name, input } = namedInput(item)
              if (!(input instanceof File)) return { sources, count, inventory: '' }
              digest.update(encoder.encode(JSON.stringify([name, input.size, input.lastModified])))
              if (wanted.has(name)) sources.set(name, await browserInput(item))
              count++
            }
            return { sources, count, inventory: digest.digest() }
          }
        : undefined
    if (snapshot && query && store.size) {
      const cached = await ask(store, options, query, snapshot, browserPlatform)
      if (cached) return cached
    }
    const inputs = []
    for (const item of files) inputs.push(await browserInput(item))
    return run(inputs, store, options, browserPlatform, query, undefined, true, snapshot)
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
      const { report } = await collect(store)
      return { ...report, index: new Uint8Array(), indexFile: await index.getFile() }
    } finally {
      await store.abort()
    }
  }
  const store = new MemoryStore(index)
  const { report } = await collect(store)
  return index instanceof File
    ? { ...report, index: new Uint8Array(), indexFile: store.file() }
    : { ...report, index: store.bytes() }
}
