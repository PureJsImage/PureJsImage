import { throwIfAborted } from '../abort.ts'
import { invalidInput } from '../errors.ts'
import { collectionInput } from '../inspect/collection.ts'
import type { PreviewPlatform } from '../inspect/preview.ts'
import { openCatalog } from './catalog.ts'
import { DamagedIndex, type Store } from './lists.ts'
import { describe } from './picture.ts'
import { lookup, shortlist } from './question.ts'
import type { Input } from './run.ts'
import type { CopyOptions, CopyReport, Entry } from './types.ts'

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
  platform: PreviewPlatform,
) {
  return async (e: Entry) => {
    const { picture } = e.facts
    if (
      Math.max(e.gray.width, e.gray.height) >=
      Math.min(512, Math.max(e.facts.width, e.facts.height))
    )
      return e
    const { input, name, companions } = collectionInput(picture.file, sources)
    const [item] = await describe(
      input,
      picture.file,
      { ...(options.signal ? { signal: options.signal } : {}), name, companions },
      platform,
      1,
      [],
      picture,
      true,
    )
    if (!item || item.hash !== e.hash)
      throw invalidInput('The selected picture changed. Run the search again.')
    return { ...e, gray: item.gray }
  }
}

export async function ask(
  store: Store,
  options: CopyOptions,
  query: Entry,
  snapshot: Snapshot,
  platform: PreviewPlatform,
) {
  const catalog = await openCatalog(store).catch(() => undefined)
  if (!catalog?.inventory || catalog.limit !== (options.maxEntriesPerFile ?? 64)) return
  const list = await shortlist(store, catalog, query, options).catch((error) => {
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
  options.onProgress?.({ phase: 'search', file: query.facts.file, completed: 1, total: 1 })
  throwIfAborted(options.signal)
  const result = await lookup(query, options, loader(sources, options, platform), list)
  throwIfAborted(options.signal)
  const report: CopyReport = {
    ...result,
    links: [],
    groups: [],
    failed: catalog.failed.map(({ file, message }) => ({ file, message })),
    notes: catalog.notes.map((n) => n.message),
    reused: count,
  }
  return { report, cache: { entries: [] } }
}
