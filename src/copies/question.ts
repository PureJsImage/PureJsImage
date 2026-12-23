import { throwIfAborted } from '../abort.ts'
import { invalidInput } from '../errors.ts'
import { compareNames } from '../inspect/collection.ts'
import type { FormatPlatform } from '../inspect/formats.ts'
import { features } from '../locate/features.ts'
import { label } from '../picture-label.ts'
import { hammingDistance } from '../similarity.ts'
import type { ImageInput, ImageSource } from '../source.ts'
import { withSourceSession } from '../source.ts'
import { hashSourceWith, IncrementalSha256 } from '../source-identity.ts'
import { type Question, split } from './address.ts'
import { type Catalog, selected } from './catalog.ts'
import { type Look, settle } from './closer.ts'
import { candidates, type Store, signatures } from './lists.ts'
import { rankPages } from './page.ts'
import { describe } from './picture.ts'
import { equal, joins, verify } from './search.ts'
import type { CopyLink, CopyOptions, CopyReport, Entry, Place } from './types.ts'

export async function question<T extends ImageInput | string>(
  input: Question<T>,
  open: (file: T) => Promise<ImageSource>,
  options: CopyOptions,
  platform: FormatPlatform,
) {
  const { file, choice: selection } = split<T>(input)
  const source = await open(file)
  const abort = options.signal ? { signal: options.signal } : {}
  const sha256 = platform.sha256?.() ?? new IncrementalSha256()
  const { digest } = await withSourceSession(source, () => hashSourceWith(sha256, source, abort))
  const name = typeof file === 'string' ? file : file instanceof File ? file.name : 'question'
  const [e] = await describe(source, name, abort, platform, 1, [], { file: name, ...selection })
  if (!e) throw invalidInput('Choose a picture with a page or dataset.')
  const original = {
    ...e,
    stamp: '',
    digest: digest + e.facts.name.slice(name.length),
    members: [],
  }
  // The question meets many pictures. Keep the last view of each kind.
  let every: Entry | undefined, closer: Entry | undefined, edge: number
  const detail: Look = async (look) => {
    const known = look === 'detail' ? every : look === edge ? closer : undefined
    if (known) return known
    const only = { file: name, ...selection }
    const [item] = await describe(source, name, abort, platform, 1, [], only, look)
    if (!item) throw invalidInput('Cannot read full resolution. Check the question picture.')
    const read = { ...original, gray: item.gray }
    if (look === 'detail') every = read
    else {
      closer = read
      edge = look
    }
    return read
  }
  return { ...original, input: file, asked: input, detail }
}

// A question can be the larger picture. Then its corners lie around the whole file, and a match of
// the part that the file has must not look like a region that both happen to share.
function kindOf(a: Entry, b: Entry, { kind, corners, same, turn, mirrored }: CopyLink) {
  if (
    !['shared', 'edited', 'resized', 'reencoded'].includes(kind) ||
    same < 0.65 ||
    a.facts.note ||
    b.facts.note
  )
    return kind
  const { width, height } = b.facts
  const slack = 0.03 * Math.max(width, height)
  const sign = mirrored ? -1 : 1
  let area = 0
  for (let i = 0; i < 4; i++) {
    const p = corners[i],
      q = corners[(i + 1) % 4]
    if (!p || !q) return kind
    const dx = q.x - p.x,
      dy = q.y - p.y
    area += (sign * (p.x * q.y - q.x * p.y)) / 2
    // Of the four corners of the file, the one that lies farthest outside this edge.
    const farthest =
      sign * (dy * p.x - dx * p.y) +
      Math.min(0, -sign * dy * width) +
      Math.min(0, sign * dx * height)
    if (farthest < -slack * Math.hypot(dx, dy)) return kind
  }
  if (area * 0.94 < width * height) return kind
  return mirrored ? 'mirrored' : Math.abs(turn) > 0.5 ? 'turned' : 'contains'
}

export function place(a: Entry, b: Entry, found: CopyLink): Place {
  const { from: _, to: __, ...link } = found
  const xs = link.corners.map((p) => p.x)
  const ys = link.corners.map((p) => p.y)
  const x = Math.max(0, Math.floor(Math.min(...xs)))
  const y = Math.max(0, Math.floor(Math.min(...ys)))
  const width = Math.min(b.facts.width, Math.ceil(Math.max(...xs))) - x
  const height = Math.min(b.facts.height, Math.ceil(Math.max(...ys))) - y
  const kind = kindOf(a, b, found)
  const { picture, page } = b.facts
  return { ...link, kind, picture, ...(page ? { page } : {}), box: { x, y, width, height } }
}

export async function shortlist(
  store: Store,
  catalog: Catalog,
  a: Entry,
  options: CopyOptions,
  asking = false,
) {
  const take = asking ? (options.maxChecks ?? 128) : 20
  const pages = asking && catalog.count <= 512
  const choices = await candidates(
    store,
    catalog.parts,
    features(a.gray),
    options.signal,
    signatures(a),
    new Set(catalog.removed),
    pages ? 512 : take,
  )
  const hints = pages ? await rankPages(store, catalog, a.gray, choices, options.signal) : undefined
  const { ranked, count, scores } = choices
  if (ranked.length > take) ranked.length = take
  const entries = await selected(
    store,
    catalog,
    ranked.slice(0, 20).map((r) => r.id),
  )
  return { ranked, entries, count, scores, store, catalog, hints }
}
export async function lookup(
  a: Entry & { detail: Look },
  options: CopyOptions,
  load: (e: Entry, look?: 'detail' | number) => Promise<Entry>,
  { ranked, entries, count, scores, store, catalog, hints }: Awaited<ReturnType<typeof shortlist>>,
  notes: string[],
  more?: (entries: Entry[]) => Promise<void>,
) {
  const places: Place[] = []
  const files = []
  const fits: { hash: string; width: number; height: number; corners: CopyLink['corners'] }[] = []
  const verified = new Map<string, CopyLink | undefined>()
  const limit = options.maxChecks ?? 128
  const queue = ranked.map((r) => r.id)
  const queued = new Set(queue)
  const done = new Set<number>()
  const removed = new Set(catalog.removed)
  const ids = new Map(catalog.linked)
  const visited = new Set<string>()
  const neighbors = new Map<string, { other: string; copy: boolean }[]>()
  for (const { from, to, kind } of catalog.links) {
    for (const [name, other] of [
      [from, to],
      [to, from],
    ] as const) {
      const list = neighbors.get(name) ?? []
      list.push({ other, copy: joins(kind) })
      neighbors.set(name, list)
    }
  }
  const priority = new Set<number>()
  function promote(id: number) {
    if (removed.has(id) || done.has(id)) return
    if (!queued.has(id)) {
      queued.add(id)
      if (!scores[id]) count++
    }
    priority.add(id)
  }
  let checked = 0,
    misses = 0
  const expanded: string[] = []
  let uncertain = 0
  // A collection too large for thumbnail matching can have many
  // scans with the same layout, and the right page can rank below 60 others.
  // The index has saved page views, so a check is cheap. Before the answer is
  // "found nowhere", check every candidate up to the limit. After a find,
  // check strong leads through the first 32.
  const scans = !hints && catalog.blocks.some((block) => block.views)
  let settled = false
  while (done.size < limit) {
    throwIfAborted(options.signal)
    const preferred = priority.values().next().value
    const id = preferred ?? queue.shift()
    if (id === undefined) break
    priority.delete(id)
    if (done.has(id)) continue
    if (
      preferred === undefined &&
      options.maxChecks === undefined &&
      ((count > 32 &&
        misses >= (places.length >= 5 ? 10 : places.length ? 2 : 20) &&
        !(scans && (!places.length || (done.size < 32 && Number(scores[id]) >= 100)))) ||
        // In a larger collection, a few chance corner matches give little evidence.
        (!places.length &&
          catalog.count - removed.size >= 128 &&
          misses >= 8 &&
          hints &&
          !hints.size &&
          Number(scores[id]) < 100))
    ) {
      settled = true
      break
    }
    if (!entries.has(id)) {
      const batch = [id, ...priority, ...queue].filter((n) => !entries.has(n)).slice(0, 20)
      const added = await selected(store, catalog, batch)
      await more?.([...added.values()])
      for (const [key, entry] of added) entries.set(key, entry)
    }
    const b = entries.get(id)
    if (!b) continue
    done.add(id)
    let full = b
    let found: CopyLink | undefined
    if (a.digest === b.digest) found = equal(a, b, 'bytes')
    else if (
      a.pixels &&
      a.pixels === b.pixels &&
      a.facts.width === b.facts.width &&
      a.facts.height === b.facts.height
    )
      found = equal(a, b, 'pixels')
    else if (verified.has(b.digest)) {
      found = verified.get(b.digest)
      // Another name for the same file adds no evidence against a match.
      if (!found) continue
    } else {
      const hash = hammingDistance(a.hash, b.hash) <= 10
      options.onProgress?.({
        phase: 'verify',
        file: b.facts.name,
        completed: ++checked,
        total: Math.min(limit, count),
      })
      throwIfAborted(options.signal)
      full = await load(b)
      let prior: (typeof fits)[number] | undefined
      let distance = 15
      for (const fit of fits) {
        const d = hammingDistance(fit.hash, b.hash)
        if (d < distance) {
          distance = d
          prior = fit
        }
      }
      const page = hints?.get(id)
      found = verify(
        a,
        full,
        {
          hash,
          ...(prior ? { prior } : {}),
          ...(page ? { page } : {}),
          ...(hash ? { mode: 0 } : {}),
        },
        true,
      )
      if (found) found = await settle(a, full, found, a.detail, (look) => load(b, look))
      verified.set(b.digest, found)
    }
    if (!found) {
      if (preferred !== undefined || Number(scores[id]) >= 1000) uncertain++
      misses++
      continue
    }
    misses = 0
    // A group may be a chain. A weak middle link must not hide
    // the far end. Follow other kinds of links just one step.
    const pending = [b.facts.name]
    for (const name of pending) {
      if (visited.has(name)) continue
      visited.add(name)
      for (const { other, copy } of neighbors.get(name) ?? []) {
        const next = ids.get(other)
        if (next !== undefined) promote(next)
        if (copy) pending.push(other)
      }
    }
    // The whole photo can have far more detail than a cutout.
    // Try different views, then verify every lead against the question.
    if (
      expanded.length < 8 &&
      full !== b &&
      done.size < limit &&
      found.kind !== 'variant' &&
      found.kind !== 'separate-shot' &&
      !expanded.some((hash) => hammingDistance(hash, b.hash) <= 6)
    ) {
      expanded.push(b.hash)
      const related = await candidates(
        store,
        catalog.parts,
        features(full.gray),
        options.signal,
        signatures(full),
        removed,
        limit,
      )
      for (const r of related.ranked) if (r.score >= 1000) promote(r.id)
    }
    if (
      fits.length < 16 &&
      !fits.some((f) => hammingDistance(f.hash, b.hash) <= 5) &&
      !found.inverted &&
      found.same > 0.8 &&
      (found.kind === 'inside' || found.kind === 'mirrored' || found.kind === 'turned')
    )
      fits.push({
        hash: b.hash,
        width: b.facts.width,
        height: b.facts.height,
        corners: found.corners,
      })
    files.push(b.facts)
    places.push(place(a, b, found))
  }
  if (uncertain)
    notes.push(
      `${uncertain} other ${uncertain === 1 ? 'picture has' : 'pictures have'} similar details, but the pixels do not agree. If you expected one of them, try a larger crop.`,
    )
  const unchecked = Math.max(0, count - done.size)
  if (unchecked) {
    const left = `${unchecked} ${settled ? 'weaker ' : ''}${unchecked === 1 ? 'candidate was' : 'candidates were'} not checked.`
    notes.push(
      settled
        ? `The search stopped after ${misses} candidates in a row did not match. ${left} Set maxChecks to ${Math.min(1024, count)} to check more.`
        : `The search reached its limit of ${limit} checks. ${left} ${limit < 1024 ? `Set maxChecks to ${Math.min(1024, count)} to check more.` : 'Search a smaller collection.'}`,
    )
  }
  places.sort(
    (a, b) => b.same - a.same || b.share - a.share || compareNames(a.picture.file, b.picture.file),
  )
  return { places, files, unchecked }
}

// A channel or a sensor plane is not necessarily a default entry. When
// its own file was supplied, we already opened and verified this choice.
export function finishQuestion(
  report: CopyReport,
  query: Entry,
  name: string | undefined,
  nothing: string,
) {
  if (!name) {
    if (!report.places.length && !report.unchecked) report.notes.push(nothing)
    return
  }

  const picture = { ...query.facts.picture, file: name }
  const file = label(picture)
  if (report.places.some((p) => label(p.picture) === file)) return
  const self = { ...query, facts: { ...query.facts, picture, name: file } }
  report.places.unshift(place(query, self, equal(query, self, 'bytes')))
  report.files.unshift(self.facts)
}
