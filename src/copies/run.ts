import { throwIfAborted } from '../abort.ts'
import { invalidInput, limitExceeded } from '../errors.ts'
import { checkKeys } from '../input-keys.ts'
import {
  type CollectionSource,
  collectionInput,
  compareNames,
  maximumFiles,
} from '../inspect/collection.ts'
import { InspectionError } from '../inspect/error.ts'
import type { PreviewPlatform } from '../inspect/preview.ts'
import { namedInput, sourceFor } from '../inspect/source.ts'
import type { NamedInput } from '../inspect/types.ts'
import { withSourceSession } from '../source.ts'
import { hashImageSource } from '../source-identity.ts'
import { type Cache, load, maxViews } from './cache.ts'
import { describe } from './picture.ts'
import { groups, search } from './search.ts'
import type { CopyOptions, CopyReport, Entry } from './types.ts'

export interface Input extends CollectionSource {
  file: string
  stamp: string
}
export function checkOptions(options: CopyOptions) {
  if (!options || typeof options !== 'object')
    throw invalidInput('Pass an options object to findCopies.')
  checkKeys(options, ['index', 'signal', 'onProgress'], 'copies option')
  if (options.signal !== undefined && !(options.signal instanceof AbortSignal))
    throw invalidInput('Pass an AbortSignal in "signal".')
  if (options.onProgress !== undefined && typeof options.onProgress !== 'function')
    throw invalidInput('Pass a function in "onProgress".')
  throwIfAborted(options.signal)
}

export async function browserInput(item: File | NamedInput) {
  if (!item || typeof item !== 'object' || typeof item.name !== 'string')
    throw invalidInput('Pass a File or a named input with a relative name.')
  const { name, input } = namedInput(item)
  const stamp = input instanceof File ? `file/${input.size}/${input.lastModified}` : ''
  return { file: name, source: await sourceFor(input), stamp }
}
export async function run(
  inputs: Input[],
  index: Uint8Array | undefined,
  options: CopyOptions,
  platform: PreviewPlatform,
) {
  const notes: string[] = []
  const abort = options.signal ? { signal: options.signal } : {}
  throwIfAborted(options.signal)
  if (inputs.length > maximumFiles) throw limitExceeded('Select at most 8192 files.')
  inputs.sort((a, b) => compareNames(a.file, b.file))
  const sources = new Map(inputs.map((i) => [i.file, i]))
  if (sources.size !== inputs.length) throw invalidInput('Use a different name for each file.')
  let prior: Cache = { entries: [], links: [], failed: [] }
  if (index !== undefined)
    try {
      prior = load(index)
    } catch {
      notes.push('The index is damaged or out of date. Rebuilt it from the selected files.')
    }
  const saved = new Map(prior.entries.map((e) => [e.facts.file, e]))
  const failures = new Map(prior.failed.map((e) => [e.file, e]))
  const entries: Entry[] = [],
    failed: Cache['failed'] = []
  const unchanged = new Set<string>()
  const oldDistinct = new Set<string>()
  const keys = new Set<string>()
  for (const e of prior.entries) {
    const key = e.pixels ? `${e.facts.width}/${e.facts.height}/${e.pixels}` : e.digest
    if (!keys.has(key)) oldDistinct.add(e.facts.file)
    keys.add(key)
  }
  let views = 0,
    reused = 0
  const byBytes = new Map<string, Entry>()
  for (const [i, { file, stamp, source }] of inputs.entries()) {
    throwIfAborted(options.signal)
    const hit = saved.get(file),
      bad = failures.get(file)
    let entry: Entry | undefined
    if (
      stamp &&
      hit?.stamp === stamp &&
      hit.members.every(([path, id]) => id && sources.get(path)?.stamp === id)
    ) {
      entry = hit
      reused++
      if (oldDistinct.has(file)) unchanged.add(file)
    } else if (stamp && bad?.stamp === stamp) {
      failed.push(bad)
      reused++
    } else
      try {
        const digest = (await withSourceSession(source, () => hashImageSource(source, abort)))
          .digest
        const twin = byBytes.get(digest)
        if (twin) entry = { ...twin, stamp, facts: { ...twin.facts, file } }
        else {
          const used = new Set<string>()
          const { name, companions } = collectionInput(file, sources, used)
          const result = await describe(source, file, { ...abort, name, companions }, platform)
          // A header by itself cannot identify the samples in companion files.
          entry = {
            ...result,
            stamp,
            members: Array.from(used, (path) => [path, sources.get(path)?.stamp ?? ''] as const),
            digest: used.size ? `set/${file}` : digest,
          }
        }
      } catch (error) {
        throwIfAborted(options.signal)
        failed.push({
          file,
          stamp:
            error instanceof InspectionError && error.inspection.status === 'missing-companion'
              ? ''
              : stamp,
          message:
            error instanceof Error
              ? error.message
              : 'Cannot read this file. Check its format and permissions.',
        })
      }
    if (entry) {
      entries.push(entry)
      byBytes.set(entry.digest, entry)
      views += entry.gray.data.length
      if (views > maxViews) throw limitExceeded('Split this folder. Its previews exceed 320 MiB.')
    }
    options.onProgress?.({ phase: 'read', file, completed: i + 1, total: inputs.length })
  }
  throwIfAborted(options.signal)
  const links = await search(entries, prior.links, unchanged, options)
  throwIfAborted(options.signal)
  const report: CopyReport = {
    files: entries.map((e) => e.facts),
    groups: groups(entries, links),
    links,
    failed: failed.map(({ file, message }) => ({ file, message })),
    notes,
    reused,
  }
  return {
    report,
    cache: { entries, links, failed },
    changed:
      !index?.length ||
      reused !== inputs.length ||
      inputs.length !== saved.size + failures.size ||
      notes.length > 0,
  }
}
