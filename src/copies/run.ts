import { throwIfAborted } from '../abort.ts'
import { nextTurn } from '../engine/turn.ts'
import { invalidInput, limitExceeded } from '../errors.ts'
import { checkKeys } from '../input-keys.ts'
import { type CollectionSource, collectionInput, compareNames } from '../inspect/collection.ts'
import { InspectionError } from '../inspect/error.ts'
import type { FormatPlatform } from '../inspect/formats.ts'
import { namedInput, sourceFor } from '../inspect/source.ts'
import type { NamedInput } from '../inspect/types.ts'
import { features, reduce } from '../locate/features.ts'
import { type ImageInput, withSourceSession } from '../source.ts'
import { hashSourceWith, IncrementalSha256 } from '../source-identity.ts'
import { refuseUrl } from './address.ts'
import {
  append,
  type Catalog,
  commit,
  cutShort,
  empty,
  nothingFound,
  openCatalog,
  outcome,
  readBlock,
  saveProgress,
} from './catalog.ts'
import type { Look } from './closer.ts'
import { capacity, DamagedIndex, type Store, signatures } from './lists.ts'
import { packedView, shelve } from './pack.ts'
import { describe } from './picture.ts'
import { lookup, shortlist } from './question.ts'
import { groups, search } from './search.ts'
import { loader, type Snapshot } from './snapshot.ts'
import { type Address, type CopyOptions, type CopyReport, type Entry, entryLimit } from './types.ts'

export interface Input extends CollectionSource {
  file: string
  stamp: string
  listed?: Listed | string
  only?: Address[]
}
export function checkInput(files: unknown, options: CopyOptions & { of?: unknown }) {
  refuseUrl(files)
  if (typeof files !== 'string' && !Object(files)[Symbol.iterator])
    throw invalidInput(
      'Pass a list of files, or in Node.js the path of a folder. Put one file in an array.',
    )
  if (!options || typeof options !== 'object')
    throw invalidInput('Pass an options object to findCopies.')
  checkKeys(
    options,
    ['index', 'signal', 'onProgress', 'of', 'maxChecks', 'maxEntriesPerFile', 'sheet'],
    'copies option',
  )
  const limit = entryLimit(options)
  const checks = options.maxChecks ?? 128
  if (!Number.isSafeInteger(checks) || checks < 1 || checks > 1024)
    throw invalidInput('Set maxChecks to an integer from 1 to 1024.')
  if (options.maxChecks !== undefined && options.of === undefined)
    throw invalidInput(
      'Use maxChecks together with "of". It limits the checks for that one picture.',
    )
  if (options.sheet !== undefined && typeof options.sheet !== 'boolean')
    throw invalidInput('Set "sheet" to true or false.')
  if (options.sheet && options.of === undefined)
    throw invalidInput('Use sheet together with "of". It shows each place of that one picture.')
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 65_536)
    throw invalidInput('Set maxEntriesPerFile to an integer from 1 to 65536.')
  if (options.signal !== undefined && !(options.signal instanceof AbortSignal))
    throw invalidInput('Pass an AbortSignal in "signal".')
  if (options.onProgress !== undefined && typeof options.onProgress !== 'function')
    throw invalidInput('Pass a function in "onProgress".')
  throwIfAborted(options.signal)
}

export const fileReuseNote =
  'Reused results based on file name, size and modification time. Use a fresh index if a replacement or edit could keep all three.'

export type Listed = ImageInput | NamedInput
export async function browserInput(item: Listed, i = 0) {
  if (!item || typeof item !== 'object')
    throw invalidInput('Pass picture bytes, a File or a named input.')
  const { name, input } =
    item instanceof File || 'input' in item
      ? namedInput(item)
      : { name: `input-${i + 1}`, input: item }
  const stamp = input instanceof File ? `file/${input.size}/${input.lastModified}` : ''
  return { file: name, source: await sourceFor(input), stamp, input, listed: input }
}

export function select(input: Input, choice: Omit<Address, 'file'>): Input {
  if (!Object.keys(choice).length) return input
  return {
    ...input,
    only: [{ file: input.file, ...choice }],
    stamp: input.stamp ? input.stamp + JSON.stringify(choice) : '',
  }
}

async function prior(store: Store, notes: string[], rebuild: boolean) {
  // A run that stopped before it saved anything leaves just the header.
  const unused = store.size === 64 && (await store.read(4, 60)).every((byte) => !byte)
  if (store.size && !unused) {
    try {
      const saved = await openCatalog(store)
      if (!rebuild) return saved
      notes.push('The index is damaged. Rebuilt it from the selected files.')
      return { ...empty(), generation: saved.generation }
    } catch {
      notes.push('The index is damaged or out of date. Rebuilt it from the selected files.')
    }
  }
  await store.write(0, Uint8Array.of(67, 80, 89, 54, ...new Uint8Array(60)))
  return empty()
}

async function reuse(
  store: Store,
  catalog: Catalog,
  sources: Map<string, Input>,
  entries: Entry[],
  question: boolean,
  ids: Map<string, number>,
) {
  const removed = new Set(catalog.removed)
  const reused = new Set<string>()
  const changed = new Set<string>()
  const known: { id: number; file: string; entry: Entry | undefined }[] = []
  for (const block of catalog.blocks) {
    const batch = await readBlock(store, block)
    for (const [i, e] of batch.entries()) {
      const id = block.start + i
      if (removed.has(id)) continue
      const file = e.facts.picture.file
      if (
        !e.stamp ||
        sources.get(file)?.stamp !== e.stamp ||
        !e.members.every(([path, stamp]) => stamp && sources.get(path)?.stamp === stamp)
      )
        changed.add(file)
      known.push({ id, file, entry: question ? undefined : e })
    }
  }
  // One changed companion makes all pictures of a file new.
  for (const { id, file, entry } of known) {
    if (changed.has(file)) {
      catalog.removed.push(id)
      continue
    }
    reused.add(file)
    if (!entry) continue
    entries.push(entry)
    ids.set(entry.facts.name, id)
  }
  catalog.failed = catalog.failed.filter((e) => {
    if (!e.stamp || sources.get(e.file)?.stamp !== e.stamp) return false
    reused.add(e.file)
    return true
  })
  return reused
}

export async function run(...args: Parameters<typeof scanInputs>) {
  try {
    return await scanInputs(...args)
  } catch (error) {
    if (!(error instanceof DamagedIndex)) throw error
    const [inputs, store, options, platform, question, verify, persist, snapshot] = args
    return scanInputs(inputs, store, options, platform, question, verify, persist, snapshot, true)
  }
}

async function scanInputs(
  inputs: Input[],
  store: Store,
  options: CopyOptions,
  platform: FormatPlatform,
  question?: Entry & { detail: Look },
  verify?: () => Promise<void>,
  persist = true,
  snapshot?: Snapshot,
  rebuild = false,
) {
  const notes: string[] = []
  const abort = options.signal ? { signal: options.signal } : {}
  const limit = entryLimit(options)
  throwIfAborted(options.signal)
  if (inputs.length > capacity) throw limitExceeded('Choose fewer than 1048576 files.')
  inputs.sort((a, b) => compareNames(a.file, b.file))
  const sources = new Map<string, Input>()
  for (const input of inputs) {
    const prior = sources.get(input.file)
    if (!prior) sources.set(input.file, input.only ? { ...input, only: [...input.only] } : input)
    else {
      if (!input.only || !prior.only || input.listed !== prior.listed)
        throw invalidInput('Use a different name for each file.')
      prior.only.push(...input.only)
      if (prior.stamp) prior.stamp += JSON.stringify(input.only)
    }
  }
  if (sources.size !== inputs.length) inputs = [...sources.values()]
  function inputDigest() {
    if (inputs.some((i) => !i.stamp)) return ''
    const digest = new IncrementalSha256()
    const encoder = new TextEncoder()
    for (const { file, stamp } of inputs)
      digest.update(encoder.encode(JSON.stringify([file, stamp])))
    return digest.digest()
  }
  const inventory = snapshot ? (await snapshot(new Set(), sources)).inventory : inputDigest()
  const catalog = await prior(store, notes, rebuild)
  const unfinished = cutShort(catalog, limit)
  const same = !!inventory && catalog.inventory === inventory && !unfinished.size
  const entries: Entry[] = []
  const ids = new Map<string, number>()
  const reused =
    same && question
      ? new Set(sources.keys())
      : await reuse(store, catalog, sources, entries, !!question, ids)
  for (const file of unfinished.keys()) if (!reused.delete(file)) unfinished.delete(file)
  if (reused.size && inputs.some((i) => i.listed instanceof File && reused.has(i.file)))
    notes.push(fileReuseNote)
  const changed = !same || reused.size !== inputs.length
  if (changed)
    catalog.notes = catalog.notes.filter(
      ({ file, limit }) => reused.has(file) || (unfinished.has(file) && !limit),
    )
  const unchanged = new Set<string>()
  const keys = new Set<string>()
  const byBytes = new Map<string, Entry>()
  for (const e of entries) {
    const key = e.pixels ? `${e.facts.width}/${e.facts.height}/${e.pixels}` : e.digest
    if (!keys.has(key) && catalog.grouped) unchanged.add(e.facts.name)
    keys.add(key)
    byBytes.set(e.digest, e)
  }
  const batch: Entry[] = []
  const points = new Map<number, Uint32Array>()
  async function flush() {
    if (!batch.length) return
    await append(store, catalog, batch, points)
    points.clear()
    batch.length = 0
    if (question) byBytes.clear()
  }
  const prepared = new Map<Entry, ReturnType<typeof features>>()
  const large = inputs.length > 1280 || catalog.count - catalog.removed.length > 1280
  async function add(e: Entry) {
    if (persist || question || large) {
      const id = catalog.count + batch.length
      if (!question) ids.set(e.facts.name, id)
      const f = features(e.gray)
      if (!question && !large && entries.length < 1280) prepared.set(e, f)
      points.set(id, f.bits.subarray(0, f.count * 4))
      points.set(id + capacity, signatures(e))
      // Keep a compressed page until the block is written, even when
      // a large group keeps only thumbnails in memory.
      if (e.facts.format === 'PDF' && packedView(e.gray)) {
        const gray = shelve(e.gray)
        batch.push({ ...e, gray })
        if (question) e.gray = gray
      } else batch.push(e)
    }
    byBytes.set(e.digest, e)
    if (!question) {
      entries.push(e)
      e.gray = large || entries.length > 1280 ? reduce(e.gray, 64) : shelve(e.gray)
    }
    if (batch.length >= 512) await flush()
  }
  const cut = (file: string, limit: number) => ({
    file,
    message:
      limit < 65_536
        ? `${file} has more pictures. Set maxEntriesPerFile above ${limit}, up to 65536, to read them.`
        : `${file} has more pictures than the 65536 that were read. Save the rest in another file to check them.`,
    limit,
  })
  // A stopped run loses little more than this many milliseconds of work.
  const pause = 10_000
  let saved = performance.now()
  async function keep(unfinished: () => Parameters<typeof saveProgress>[2] = () => []) {
    if (
      !persist ||
      !store.truncate ||
      (!options.signal?.aborted && performance.now() - saved < pause)
    )
      return
    await flush()
    await saveProgress(store, catalog, unfinished())
    saved = performance.now()
  }
  for (const [i, { file, stamp, source, only }] of inputs.entries()) {
    await nextTurn()
    throwIfAborted(options.signal)
    if (!reused.has(file)) {
      options.onProgress?.({
        phase: 'read',
        file,
        entries: unfinished.get(file) ?? 0,
        completed: i,
        total: inputs.length,
      })
      throwIfAborted(options.signal)
      const messages: string[] = []
      let visited = 0
      const partial = () => [...messages.map((message) => ({ file, message })), cut(file, visited)]
      try {
        const sha256 = platform.sha256?.() ?? new IncrementalSha256()
        const { digest } = await withSourceSession(source, () =>
          hashSourceWith(sha256, source, abort),
        )
        const twin = !only && byBytes.get(digest)
        if (twin)
          await add({ ...twin, stamp, facts: { ...twin.facts, name: file, picture: { file } } })
        else {
          const used = new Set<string>()
          const { name, companions } = collectionInput(file, sources, used)
          const complete = (result: Pick<Entry, 'facts' | 'gray' | 'pixels' | 'hash'>): Entry => ({
            ...result,
            stamp,
            members: Array.from(used, (path) => [path, sources.get(path)?.stamp ?? ''] as const),
            digest: (used.size ? `set/${file}` : digest) + result.facts.name.slice(file.length),
          })
          const results = await describe(
            source,
            file,
            { ...abort, name, companions },
            platform,
            limit,
            messages,
            only?.slice(unfinished.get(file) ?? 0, limit),
            false,
            only
              ? undefined
              : {
                  skip: unfinished.get(file) ?? 0,
                  async take(result, read) {
                    await add(complete(result))
                    visited = read
                    options.onProgress?.({
                      phase: 'read',
                      entries: read,
                      ...(result.facts.page ? { page: result.facts.page } : {}),
                      file,
                      completed: i,
                      total: inputs.length,
                    })
                    if (!options.signal?.aborted) await keep(partial)
                    throwIfAborted(options.signal)
                  },
                  more: () => catalog.notes.push(cut(file, limit)),
                },
          )
          for (const result of results) await add(complete(result))
          if (only && only.length > limit) catalog.notes.push(cut(file, limit))
        }
      } catch (error) {
        if (options.signal?.aborted && visited) await keep(partial)
        throwIfAborted(options.signal)
        catalog.failed.push({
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
      for (const message of messages) catalog.notes.push({ file, message })
      await keep()
    }
    options.onProgress?.({ phase: 'read', file, completed: i + 1, total: inputs.length })
  }
  throwIfAborted(options.signal)
  // A new question already has the last batch of views. Reuse them for the
  // first comparison. Closer looks still read the original pixels.
  const recent = question ? batch.slice() : []
  const start = catalog.count
  await flush()
  const load = loader(sources, options, platform)
  entries.sort((a, b) => compareNames(a.facts.name, b.facts.name))
  if (new Set(entries.map((e) => e.facts.name)).size !== entries.length)
    throw invalidInput(
      'File names overlap with page or dataset names. Rename the conflicting file.',
    )
  const told = outcome(catalog)
  const report: CopyReport = {
    places: [],
    files: [],
    groups: [],
    links: [],
    notes: [...notes, ...catalog.notes.map((n) => n.message), ...told.notes],
    failed: told.failed,
    unchecked: 0,
    reused: reused.size,
  }
  const publish = changed || (!question && !catalog.grouped)
  if (question) {
    options.onProgress?.({ phase: 'search', file: question.facts.name, completed: 0, total: 1 })
    throwIfAborted(options.signal)
    const list = await shortlist(store, catalog, question, options, true)
    for (const [i, entry] of recent.entries()) list.entries.set(start + i, entry)
    Object.assign(report, await lookup(question, options, load, list, report.notes))
    if (changed) catalog.grouped = false
  } else {
    if (publish) {
      async function find(entry: Entry) {
        const list = await shortlist(store, catalog, entry, options)
        return list.ranked.map(({ id, score }) => ({
          file: list.entries.get(id)?.facts.name ?? '',
          score,
        }))
      }
      // A thumbnail has too few corners to stand in for a cached photo.
      const disk = large || (persist && (reused.size > 0 || entries.length > 1280))
      catalog.links = await search(
        entries,
        catalog.links,
        unchanged,
        options,
        load,
        prepared,
        (file) => {
          const message = `In ${file}, 12 pairs looked similar but did not qualify as copies. The search stopped comparing frames within this file. Equal frames are linked.`
          if (catalog.notes.some((note) => note.message === message)) return
          catalog.notes.push({ file, message })
          report.notes.push(message)
        },
        disk ? find : undefined,
      )
      const names = new Set(catalog.links.flatMap((l) => [l.from, l.to]))
      catalog.linked = Array.from(ids).filter(([name]) => names.has(name))
      catalog.grouped = true
    }
    report.files = entries.map((e) => e.facts)
    report.links = catalog.links
    report.groups = groups(entries, catalog.links)
  }
  await verify?.()
  throwIfAborted(options.signal)
  if (publish && persist) {
    catalog.inventory = inventory
    await commit(store, catalog, options.signal)
  }
  return { report, cache: { entries }, nothing: nothingFound(catalog) }
}
