import { lstat, opendir } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { throwIfAborted } from '../abort.ts'
import { invalidInput } from '../errors.ts'
import { FileSource, type ImageInput } from '../node-source.ts'
import {
  type ScientificCompanionResolver,
  type ScientificStoreContent,
  storeContentOf,
} from '../scientific/reader.ts'
import { storeRoots } from './collection.ts'
import { inspectionInput, relativeName } from './source.ts'
import type { InspectionOptions } from './types.ts'

export function missing(error: unknown) {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT'
}

export async function fileInfo(path: string) {
  try {
    return await lstat(path, { bigint: true })
  } catch (error) {
    if (missing(error)) return
    throw error
  }
}

export async function checkDirectory(path: string) {
  const full = resolve(path)
  const parents: string[] = []
  for (let p = full; dirname(p) !== p; p = dirname(p)) parents.push(p)
  for (const parent of parents.reverse()) {
    const info = await fileInfo(parent)
    if (!info?.isDirectory()) throw invalidInput('Select a real directory with no symbolic links')
  }
}

// Only a reader's exact, normalized relative requests reach the filesystem.
// Never enumerate a directory to locate a companion. storeContent only learns whether the folder
// holds anything besides metadata.
export function pathResolver(directory: string, primary: string): ScientificCompanionResolver {
  let content: ScientificStoreContent | undefined
  return {
    async storeContent() {
      if (content) return content
      for await (const { name } of await opendir(directory)) {
        content = storeContentOf([name], 'metadata-only')
        if (content === 'data') break
      }
      return content ?? 'metadata-only'
    },
    async resolve(request, options) {
      const requested = request.kind === 'relative-name' ? request.name : request.relativeName
      if (!requested) return
      const name = relativeName(requested)
      if (name === primary) return
      const segments = name.split('/')
      let path = directory
      let id = name
      for (const [index, part] of segments.entries()) {
        throwIfAborted(options?.signal)
        path = join(path, part)
        const info = await fileInfo(path)
        if (!info) return
        if (info.isSymbolicLink())
          throw invalidInput('Symbolic links cannot supply companion files')
        // A case-insensitive filesystem can resolve two spellings to one file.
        if (index === segments.length - 1) id = `${info.dev}:${info.ino}`
        if (index < segments.length - 1 ? !info.isDirectory() : !info.isFile()) return
      }
      return { id: `member:${id}`, name, source: await FileSource.open(path, options) }
    },
  }
}

export async function localInput<T extends InspectionOptions>(input: ImageInput | URL, options: T) {
  if (typeof input !== 'string') return inspectionInput(input, options)
  throwIfAborted(options.signal)
  if (/^https?:\/\//iu.test(input))
    throw invalidInput('Strings are file paths. Pass new URL(...) to inspect an HTTP or HTTPS URL.')
  if (!input) throw invalidInput('Select an input file')
  let path = resolve(input)
  await checkDirectory(dirname(path))
  const info = await fileInfo(path)
  if (info?.isDirectory()) {
    const matches: string[] = []
    for (const root of storeRoots) {
      const candidate = join(path, root)
      if ((await fileInfo(candidate))?.isFile()) matches.push(candidate)
    }
    if (matches.length !== 1 || !matches[0])
      throw invalidInput('Select one Zarr root or use scan for a directory')
    path = matches[0]
  } else if (!info?.isFile())
    throw invalidInput('Select an existing regular file without symbolic links')
  const name = basename(path)
  return {
    input: await FileSource.open(path, options),
    options: {
      ...options,
      name: options.name ?? name,
      companions: options.companions ?? pathResolver(dirname(path), name),
    },
  }
}
