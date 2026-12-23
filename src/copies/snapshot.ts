import { throwIfAborted } from '../abort.ts'
import { invalidInput } from '../errors.ts'
import { collectionInput } from '../inspect/collection.ts'
import type { FormatPlatform } from '../inspect/formats.ts'
import { cutShort, nothingFound, openCatalog, outcome } from './catalog.ts'
import type { Look } from './closer.ts'
import { DamagedIndex, damaged, type Store } from './lists.ts'
import { whole } from './pack.ts'
import { describe, hash } from './picture.ts'
import { lookup, shortlist } from './question.ts'
import type { Input } from './run.ts'
import { type CopyOptions, type CopyReport, type Entry, entryLimit } from './types.ts'

// Check the inventory without retaining a source or a file name for
// every picture. Only caller-selected files may be opened for a match.
export type Snapshot = (
  wanted: Set<string>,
  expected?: Map<string, Input>,
) => Promise<{
  inventory: string
  count: number
  sources: Map<string, Input>
}>

export function loader(
  sources: Map<string, Input>,
  options: CopyOptions,
  platform: FormatPlatform,
) {
  return async (entry: Entry, detail?: 'detail' | number) => {
    const e = detail ? entry : { ...entry, gray: whole(entry.gray) }
    const { picture } = e.facts
    if (
      !detail &&
      Math.max(e.gray.width, e.gray.height) >=
        Math.min(512, Math.max(e.facts.width, e.facts.height))
    )
      return e
    if (!detail && e.view) {
      const gray = await e.view()
      if (hash(gray) !== e.hash) damaged()
      return { ...e, gray }
    }
    const { input, name, companions } = collectionInput(picture.file, sources)
    const [item] = await describe(
      input,
      picture.file,
      { ...(options.signal ? { signal: options.signal } : {}), name, companions },
      platform,
      1,
      [],
      picture,
      detail ?? true,
    )
    if (!item || (!detail && item.hash !== e.hash))
      throw invalidInput('The selected picture changed. Run the search again.')
    return { ...e, gray: item.gray }
  }
}

export async function ask(
  store: Store,
  options: CopyOptions,
  query: Entry & { detail: Look },
  snapshot: Snapshot,
  platform: FormatPlatform,
) {
  const catalog = await openCatalog(store).catch(() => undefined)
  if (!catalog?.inventory || cutShort(catalog, entryLimit(options)).size) return
  const list = await shortlist(store, catalog, query, options, true).catch((error) => {
    if (!(error instanceof DamagedIndex)) throw error
  })
  if (!list) return
  const wanted = new Set<string>()
  for (const entry of list.entries.values()) {
    wanted.add(entry.facts.picture.file)
    for (const [file] of entry.members) wanted.add(file)
  }
  const { inventory, count, sources } = await snapshot(wanted)
  if (inventory !== catalog.inventory) return
  throwIfAborted(options.signal)
  options.onProgress?.({ phase: 'search', file: query.facts.name, completed: 1, total: 1 })
  throwIfAborted(options.signal)
  const told = outcome(catalog)
  const notes = [...catalog.notes.map((n) => n.message), ...told.notes]
  const load = loader(sources, options, platform)
  async function more(entries: Entry[]) {
    const names = new Set<string>()
    for (const e of entries) {
      names.add(e.facts.picture.file)
      for (const [name] of e.members) names.add(name)
    }
    const next = await snapshot(names)
    if (next.inventory !== inventory) throw invalidInput('The collection changed. Ask again.')
    for (const [name, input] of next.sources) sources.set(name, input)
  }
  const result = await lookup(query, options, load, list, notes, more).catch((error) => {
    if (!(error instanceof DamagedIndex)) throw error
  })
  if (!result) return
  throwIfAborted(options.signal)
  const report: CopyReport = {
    ...result,
    links: [],
    groups: [],
    failed: told.failed,
    notes,
    reused: count,
  }
  return { report, cache: { entries: [] }, nothing: nothingFound(catalog) }
}
