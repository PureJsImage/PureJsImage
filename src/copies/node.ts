import { open } from 'node:fs/promises'
import { resolve } from 'node:path'
import { throwIfAborted } from '../abort.ts'
import { invalidInput } from '../errors.ts'
import { enumerate } from '../inspect/directory.ts'
import { fileInfo } from '../inspect/node-input.ts'
import { sourceFor } from '../inspect/source.ts'
import type { NamedInput } from '../inspect/types.ts'
import { nodePlatform } from '../node-platform.ts'
import { FileSource, type ImageInput, localFiles } from '../node-source.ts'
import { folderSnapshot } from './folder.ts'
import { capacity, type Store } from './lists.ts'
import { MemoryStore } from './memory.ts'
import { nodeStore } from './node-store.ts'
import { type Question, question } from './question.ts'
import { browserInput, checkOptions, type Input, run } from './run.ts'
import { ask } from './snapshot.ts'
import type { CopyOptions } from './types.ts'

function local(file: string, source: FileSource) {
  const info = localFiles.get(source)
  return {
    file,
    source,
    stamp: info ? [info.dev, info.ino, info.mtimeNs, source.size].join('/') : '',
  }
}

export type Files = string | Iterable<string | File | NamedInput>
type Options = CopyOptions & { index?: string; of?: Question<ImageInput> }
export async function scan(files: Files, options: Options) {
  checkOptions(options)
  const { index, signal } = options
  throwIfAborted(signal)
  if (index !== undefined && (!index || typeof index !== 'string'))
    throw invalidInput('Choose a path for the copies index.')
  const before = index ? await fileInfo(index) : undefined
  if (before && !before.isFile()) throw invalidInput('Choose a regular index file.')
  if (!index) return collect(files, options, new MemoryStore())
  const handle = await open(index, before ? 'r+' : 'wx+', 0o600)
  try {
    const stat = await handle.stat({ bigint: true })
    if (before && (stat.dev !== before.dev || stat.ino !== before.ino || stat.nlink !== 1n))
      throw invalidInput('Choose an index path with no links.')
    const store = nodeStore(handle, Number(stat.size))
    if (store.size) {
      const head = await store.read(0, Math.min(64, store.size))
      if (![0, 32].some((i) => head[i] === 67 && head[i + 1] === 80 && head[i + 2] === 89))
        throw invalidInput(
          'The index path may point to a picture. Choose a new file for the index.',
        )
    }
    return await collect(files, options, store)
  } finally {
    await handle.close()
  }
}

async function collect(files: Files, options: Options, store: Store) {
  const { index, signal } = options
  const query =
    options.of === undefined
      ? undefined
      : await question<ImageInput>(
          options.of,
          (file) => (typeof file === 'string' ? FileSource.open(file) : sourceFor(file)),
          options,
          nodePlatform,
        )
  const snapshot =
    typeof files === 'string' && index ? folderSnapshot(files, index, signal) : undefined
  if (snapshot && query && store.size) {
    const result = await ask(store, options, query, snapshot, nodePlatform)
    if (result) return result
  }
  const inputs: Input[] = []
  const failed = []
  const folder =
    typeof files === 'string'
      ? await enumerate(files, signal ? { signal } : {}, capacity, index)
      : undefined
  if (folder) {
    for (const item of folder.files) {
      if (
        item.input instanceof FileSource &&
        (!index || resolve(item.input.path) !== resolve(index))
      )
        inputs.push(local(item.name, item.input))
    }
    for (const s of folder.skipped)
      if (s.reason === 'unreadable')
        failed.push({ file: s.path, message: 'Check the file permissions.' })
  } else
    for (const item of files) {
      throwIfAborted(signal)
      if (typeof item !== 'string') inputs.push(await browserInput(item))
      else {
        if (index && resolve(item) === resolve(index))
          throw invalidInput('Choose an index path outside the input list.')
        try {
          inputs.push(local(item, await FileSource.open(item)))
        } catch {
          failed.push({
            file: item,
            message: 'Cannot open the file. Check the path and permissions.',
          })
        }
      }
    }
  const result = await run(
    inputs,
    store,
    options,
    nodePlatform,
    query,
    folder?.verify,
    !!index,
    snapshot,
  )
  result.report.failed.push(...failed)
  return result
}
export async function findCopies(files: Files, options: Options = {}) {
  return (await scan(files, options)).report
}
