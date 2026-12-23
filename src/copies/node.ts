import { open, stat } from 'node:fs/promises'
import { resolve } from 'node:path'
import { throwIfAborted } from '../abort.ts'
import { invalidInput } from '../errors.ts'
import { enumerate } from '../inspect/directory.ts'
import { nodeFormats } from '../inspect/node-formats.ts'
import { fileInfo, localInput, namedPath } from '../inspect/node-input.ts'
import { relativeName, sourceFor } from '../inspect/source.ts'
import { FileSource, type ImageInput } from '../node-source.ts'
import { type Question, refuseUrl, reopen, split } from './address.ts'
import { folderSnapshot } from './folder.ts'
import { capacity, type Store } from './lists.ts'
import { MemoryStore } from './memory.ts'
import { nodeStore } from './node-store.ts'
import { finishQuestion, question } from './question.ts'
import { browserInput, checkInput, type Input, type Listed, run, select } from './run.ts'
import { ask } from './snapshot.ts'
import type { CopyOptions } from './types.ts'

async function local(file: string, source: FileSource, index?: string) {
  const info = index ? await stat(source.path, { bigint: true }) : undefined
  return {
    file,
    source,
    listed: source.path,
    stamp: info ? [info.dev, info.ino, info.mtimeNs, info.ctimeNs, source.size].join('/') : '',
  }
}

type NamedPath = { readonly name: string; readonly input: string }
type Item = string | NamedPath | Listed
export type Files = string | Iterable<Question<Item>>

function namedFile(item: Item): item is NamedPath {
  return !!item && typeof item === 'object' && 'input' in item && typeof item.input === 'string'
}
export type Options = CopyOptions & { index?: string; of?: Question<ImageInput> }
export async function scan(files: Files, options: Options) {
  checkInput(files, options)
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
          async (file) =>
            typeof file === 'string' ? FileSource.open(await namedPath(file)) : sourceFor(file),
          options,
          nodeFormats,
        )
  const originals = new Map<string, ImageInput>()
  let self: string | undefined
  async function resultOf(result: Awaited<ReturnType<typeof run>>) {
    if (query) finishQuestion(result.report, query, self, result.nothing)
    const report = reopen(result.report, (name) => {
      const input = originals.get(name)
      if (input === undefined)
        throw invalidInput('The index names a file outside the selection. Use a fresh index.')
      return input
    })
    if (!query || !options.sheet) return { ...result, report }
    const { withSheet } = await import('./sheet.ts')
    return {
      ...result,
      report: await withSheet(report, query, localInput, nodeFormats, signal),
    }
  }
  const snapshot =
    typeof files === 'string' && index ? folderSnapshot(files, index, originals, signal) : undefined
  if (snapshot && query && store.size) {
    const result = await ask(store, options, query, snapshot, nodeFormats)
    if (result) return resultOf(result)
    originals.clear()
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
      ) {
        originals.set(item.name, item.input.path)
        inputs.push(await local(item.name, item.input, index))
      }
    }
    for (const { path: file, reason } of folder.skipped) {
      if (reason === 'unreadable') failed.push({ file, message: 'Check the file permissions.' })
      if (reason === 'depth')
        failed.push({ file, message: 'This folder is too deep. Search it separately.' })
      if (reason === 'invalid-name')
        failed.push({ file, message: 'Choose a short, portable name for this file or folder.' })
    }
  } else
    for (const item of files) {
      throwIfAborted(signal)
      const { file: given, choice } = split<Item>(item)
      const file = namedFile(given) ? given.input : given
      if (typeof file !== 'string') {
        const input = await browserInput(file, inputs.length)
        originals.set(input.file, input.input)
        if (input.input === query?.input && !Object.keys(choice).length) self = input.file
        inputs.push(select(input, choice))
      } else {
        refuseUrl(file)
        const name = namedFile(given) ? relativeName(given.name) : file
        if (index && resolve(file) === resolve(index))
          throw invalidInput('Choose an index path outside the input list.')
        try {
          if (file === query?.input && !Object.keys(choice).length) self = name
          inputs.push(select(await local(name, await FileSource.open(file), index), choice))
          originals.set(name, file)
        } catch {
          failed.push({
            file: name,
            message: 'Cannot open the file. Check the path and permissions.',
          })
        }
      }
    }
  const result = await run(
    inputs,
    store,
    options,
    nodeFormats,
    query,
    folder?.verify,
    !!index,
    snapshot,
  )
  result.report.failed.push(...failed)
  return resultOf(result)
}
export async function findCopies(files: Files, options: Options = {}) {
  return (await scan(files, options)).report
}
