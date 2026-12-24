import { throwIfAborted } from '../abort.ts'
import { nextTurn } from '../engine/turn.ts'
import { compareNames } from '../inspect/collection.ts'
import { features, reduce } from '../locate/features.ts'
import { PictureIndex } from '../locate/index.ts'
import { type Location, match } from '../locate/match.ts'
import { hammingDistance } from '../similarity.ts'
import { settle } from './closer.ts'
import { separate } from './detail.ts'
import { whole } from './pack.ts'
import type { Placement } from './page.ts'
import { crop, cropScore, frame, repeat, wholeFrame, wholeScore } from './patch.ts'
import type { CopyLink, CopyOptions, Entry } from './types.ts'

export function equal(a: Entry, b: Entry, foundBy: 'bytes' | 'pixels'): CopyLink {
  const { width, height } = a.facts
  return {
    from: a.facts.name,
    to: b.facts.name,
    foundBy,
    kind: foundBy === 'bytes' ? 'identical' : 'equal-pixels',
    corners: [
      { x: 0, y: 0 },
      { x: width, y: 0 },
      { x: width, y: height },
      { x: 0, y: height },
    ],
    scale: 1,
    turn: 0,
    mirrored: false,
    inverted: false,
    same: 1,
    share: 1,
  }
}

function link(a: Entry, b: Entry, found: Location, hash: boolean): CopyLink {
  const { turn, mirrored, inverted, scale, corners, same, share } = found
  const coverage = (scale ** 2 * a.facts.width * a.facts.height) / (b.facts.width * b.facts.height)
  const reason =
    found.kind === 'copy' && !mirrored && !inverted && Math.abs(turn) < 1 && coverage > 0.9
      ? separate(a, b)
      : undefined
  function change(): CopyLink['kind'] {
    if (found.kind !== 'copy') return found.kind
    if (a.facts.note || b.facts.note) return 'variant'
    // Two pages can have the same frame around different pictures.
    // Require agreement across the frame before joining a partial match.
    if (same < 0.95 && !inverted && !wholeFrame(a, b, found)) return 'shared'
    if (mirrored) return 'mirrored'
    if (Math.abs(turn) > 0.5) return 'turned'
    if (coverage < 0.94) return 'inside'
    if (inverted || same < 0.93) return 'edited'
    if (Math.abs(scale - 1) > 0.005) return 'resized'
    return 'reencoded'
  }
  return {
    from: a.facts.name,
    to: b.facts.name,
    foundBy: hash ? 'hash' : 'locate',
    kind: reason ? 'separate-shot' : change(),
    ...(reason ? { reason } : {}),
    turn,
    mirrored,
    inverted,
    scale,
    corners,
    same,
    share,
  }
}

/** The reason of a link to one of several places. */
export const several = 'Several places in this picture fit equally well. This is one of them.'

function oneOf(a: Entry, b: Entry, found: { place: Location; tied: boolean }, hash = false) {
  const place = link(a, b, found.place, hash)
  return found.tied && !place.reason ? { ...place, reason: several } : place
}

interface Candidate {
  hash: boolean
  mode?: number
  ratio?: number
  page?: Placement
  prior?: Placement
}
export function verify(
  a: Entry,
  b: Entry,
  { hash, mode, ratio, prior, page }: Candidate,
  directed = false,
): CopyLink | undefined {
  if (!directed && a.facts.width * a.facts.height > b.facts.width * b.facts.height) [a, b] = [b, a]
  const picture = (e: Entry) => ({
    ...e.gray,
    originalWidth: e.facts.width,
    originalHeight: e.facts.height,
  })
  const p = picture(a),
    w = picture(b)
  const repeated = prior ? repeat(p, w, prior) : undefined
  if (repeated) return oneOf(a, b, repeated)
  const found = match(p, w)
  if (found.answer === 'yes' && found.kind === 'copy') return link(a, b, found, hash)
  // A large scan of a small cutout can have more pixels than the complete image.
  if (!directed && found.answer === 'yes' && found.kind === 'shared' && found.inside < 0.65) {
    const other = match(w, p)
    if (other.answer === 'yes' && other.kind === 'copy') return link(b, a, other, hash)
  }
  if (found.answer === 'yes') return link(a, b, found, hash)
  if (found.answer === 'unclear')
    return found.tied && oneOf(a, b, { place: found.tied, tied: true }, hash)
  const placed = page && repeat(p, w, page)
  if (placed) return oneOf(a, b, placed)
  const full = mode !== undefined ? frame(p, w, mode) : undefined
  if (full) return link(a, b, full, hash)
  const patch = ratio ? crop(p, w, ratio) : undefined
  if (patch) return oneOf(a, b, patch)
}

export async function search(
  entries: Entry[],
  previous: CopyLink[],
  unchanged: Set<string>,
  options: CopyOptions,
  load: (entry: Entry, look?: 'detail' | number) => Promise<Entry>,
  prepared: Map<Entry, ReturnType<typeof features>>,
  alike: (file: string) => void,
  find?: (entry: Entry) => Promise<{ file: string; score: number }[]>,
) {
  const links: CopyLink[] = []
  const bytes = new Map<string, Entry>(),
    pixels = new Map<string, Entry>()
  const distinct: Entry[] = []
  for (const entry of entries) {
    const { width, height } = entry.facts
    const key = `${width}/${height}/${entry.pixels}`
    const twin = bytes.get(entry.digest)
    if (twin) {
      links.push(equal(entry, twin, 'bytes'))
      continue
    }
    bytes.set(entry.digest, entry)
    const same = entry.pixels && pixels.get(key)
    if (same) {
      links.push(equal(entry, same, 'pixels'))
      continue
    }
    if (entry.pixels) pixels.set(key, entry)
    distinct.push(entry)
  }
  const names = new Set(distinct.map((e) => e.facts.name))
  const keep = (file: string) => unchanged.has(file) && names.has(file)
  for (const l of previous)
    if ((l.foundBy === 'hash' || l.foundBy === 'locate') && keep(l.from) && keep(l.to))
      links.push(l)
  if (distinct.length > 1 && distinct.some((e) => !keep(e.facts.name))) {
    const pairs = new Map<number, Candidate>()
    const small = find ? [] : distinct.map((e) => reduce(whole(e.gray), 48))
    const positions = new Map(distinct.map((e, i) => [e.facts.name, i]))
    const n = distinct.length
    const index = new PictureIndex()
    // The DCT hash ranks whole pictures. A tiny preview also checks right
    // angles and searches crops that keep the original aspect ratio.
    const queries = new Map<number, ReturnType<typeof features>>()
    for (const [i, e] of distinct.entries()) {
      // Let a browser paint the progress, and let a timer or a click cancel.
      if (i % 8 === 7) await nextTurn()
      options.onProgress?.({ phase: 'index', file: e.facts.name, completed: i, total: n })
      throwIfAborted(options.signal)
      if (find) {
        if (keep(e.facts.name)) continue
        const matches = await find(await load(e))
        let count = 0
        for (const { file, score } of matches) {
          const j = positions.get(file)
          const other = j === undefined ? undefined : distinct[j]
          if (j === undefined || i === j || !other) continue
          if (n > 12 && (score < 120 || count++ >= 4)) break
          const hash = hammingDistance(e.hash, other.hash) <= 10
          const key = Math.min(i, j) * n + Math.max(i, j)
          pairs.set(key, { hash, ...(hash ? { mode: 0 } : {}) })
        }
        continue
      }
      let full: ReturnType<typeof whole> | undefined
      let f = prepared.get(e)
      if (!f) {
        full = whole(e.gray)
        f = features(full)
      }
      if (f.count >= 3) index.addFeatures(i, f)
      if (keep(e.facts.name)) continue
      if (f.count >= 3) queries.set(i, f)
      const p = small[i]
      if (!p || Math.min(p.width, p.height) < 12) continue
      const sizes = new Map<number, ReturnType<typeof reduce>>()
      let bestScore = 0.88,
        bestKey = -1,
        bestRatio = 0
      let similar = 0
      for (const [j, other] of distinct.entries()) {
        const w = small[j]
        if (i === j || !w) continue
        const key = Math.min(i, j) * n + Math.max(i, j)
        const hash = hammingDistance(e.hash, other.hash) <= 10
        const a = e.facts,
          b = other.facts
        if (a.width * a.height <= b.width * b.height) {
          for (let mode = 0; mode < 4; mode++)
            if (wholeScore(p, w, mode)) {
              if (similar++ < 12) pairs.set(key, { hash, mode })
              break
            }
          const r = Math.max(a.width, a.height) / Math.max(b.width, b.height)
          if (
            r >= 0.16 &&
            r < 0.92 &&
            Math.abs(a.width * b.height - a.height * b.width) <= 2 * Math.max(b.width, b.height)
          ) {
            for (let ratio = r; ratio < 0.92; ratio *= 2) {
              const size = Math.round(48 * ratio)
              let part = sizes.get(size)
              if (!part) {
                full ??= whole(e.gray)
                part = reduce(full, size)
                sizes.set(size, part)
              }
              const score = cropScore(part, w)
              if (score > bestScore) {
                bestScore = score
                bestKey = key
                bestRatio = ratio
              }
            }
          }
        }
        if (hash && !pairs.has(key) && similar++ < 12) pairs.set(key, { hash })
      }
      if (bestKey >= 0) pairs.set(bestKey, { hash: false, ...pairs.get(bestKey), ratio: bestRatio })
    }
    options.onProgress?.({
      phase: 'index',
      file: distinct.at(-1)?.facts.name ?? '',
      completed: n,
      total: n,
    })
    // Release each set of corners after its last vote, before opening the pairs.
    prepared.clear()
    let completed = 0
    const total = queries.size
    for (const [i, f] of queries) {
      queries.delete(i)
      if (completed % 16 === 15) await nextTurn()
      throwIfAborted(options.signal)
      const entry = distinct[i]
      if (!entry) continue
      // Common corners swamp weak votes. Keep a weaker first choice
      // when it has twice the support of the next file.
      const ranked = index.ranked(f, 12, 48).filter((v) => v.id !== i)
      for (const { id, score } of ranked) {
        if (n > 12 && score < 3 && (score < 1 || score < 2 * (ranked[1]?.score ?? 0))) continue
        const key = Math.min(i, id) * n + Math.max(i, id)
        if (!pairs.has(key)) pairs.set(key, { hash: false })
      }
      options.onProgress?.({
        phase: 'search',
        file: entry.facts.name,
        completed: ++completed,
        total,
      })
    }
    completed = 0
    // Corners belong to unpacked samples. Compare all pairs of a picture in a row, and keep the last
    // few pictures for the next ones.
    const recent = new Map<Entry, Entry>()
    async function open(entry: Entry) {
      const known = recent.get(entry) ?? (await load(entry))
      recent.delete(entry)
      recent.set(entry, known)
      for (const old of recent.keys()) {
        if (recent.size <= 16) break
        recent.delete(old)
      }
      return known
    }
    // A shared part of two pages says nothing about the other pages of a stack.
    // Moving frames can share most of the picture without qualifying as copies.
    const shots = new Map<string, number>()
    const chain = new Map<number, number>()
    const end = (i: number) => {
      for (let next = chain.get(i); next !== undefined; next = chain.get(i)) i = next
      return i
    }
    function verified(file: string) {
      completed++
      options.onProgress?.({ phase: 'verify', file, completed, total: pairs.size })
    }
    for (const [key, candidate] of [...pairs].sort(([a], [b]) => a - b)) {
      if (completed % 4 === 3) await nextTurn()
      throwIfAborted(options.signal)
      const i = Math.floor(key / n),
        j = key % n
      const a = distinct[i],
        b = distinct[j]
      if (!a || !b) continue
      const { file, frame } = a.facts.picture
      const stack = frame !== undefined && file === b.facts.picture.file
      const separate = stack ? (shots.get(file) ?? 0) : 0
      if (stack && (separate >= 12 || end(i) === end(j))) {
        verified(a.facts.name)
        continue
      }
      const p = await open(a),
        w = await open(b)
      const found = verify(p, w, candidate)
      if (found) {
        const [from, to] = found.from === p.facts.name ? [p, w] : [w, p]
        const settled = await settle(
          from,
          to,
          found,
          (look) => load(from, look),
          (look) => load(to, look),
        )
        links.push(settled)
        if (stack && joins(settled.kind)) chain.set(end(i), end(j))
        else if (stack && (settled.kind === 'separate-shot' || settled.share >= 0.65)) {
          shots.set(file, separate + 1)
          if (separate === 11) alike(file)
        }
      }
      verified(a.facts.name)
    }
  }
  return links.sort((a, b) => compareNames(a.from, b.from) || compareNames(a.to, b.to))
}

export function joins(kind: CopyLink['kind']) {
  return kind !== 'shared' && kind !== 'variant' && kind !== 'separate-shot'
}

// A contact sheet can contain several pictures that have nothing in common.
// If their boxes have no common area, keep the placements only in links.
function separatePlaces(entries: Entry[], links: CopyLink[]) {
  const pictures = new Map(entries.map(({ facts }) => [facts.name, facts]))
  const overlap = new Map<string, { left: number; top: number; right: number; bottom: number }>()
  const parts = new Set<CopyLink>()
  for (const link of links) {
    const { to, corners, kind } = link
    if (kind !== 'inside' && kind !== 'turned' && kind !== 'mirrored') continue
    const target = pictures.get(to)
    if (!target) continue
    const xs = corners.map((p) => p.x),
      ys = corners.map((p) => p.y)
    const left = Math.min(...xs),
      right = Math.max(...xs)
    const top = Math.min(...ys),
      bottom = Math.max(...ys)
    if ((right - left) * (bottom - top) >= 0.94 * target.width * target.height) continue
    parts.add(link)
    const box = overlap.get(to) ?? { left: 0, top: 0, right: target.width, bottom: target.height }
    box.left = Math.max(box.left, left)
    box.top = Math.max(box.top, top)
    box.right = Math.min(box.right, right)
    box.bottom = Math.min(box.bottom, bottom)
    overlap.set(to, box)
  }
  return links.filter((link) => {
    const box = overlap.get(link.to)
    return !parts.has(link) || !box || (box.left < box.right && box.top < box.bottom)
  })
}

export function groups(entries: Entry[], links: CopyLink[]) {
  const parent = new Map<string, string>()
  function root(file: string) {
    let name = file
    while (parent.has(name)) name = parent.get(name) ?? name
    if (file !== name) parent.set(file, name)
    return name
  }
  const pictures = new Map(entries.map(({ facts }) => [facts.name, facts]))
  const wholes = new Map<string, Set<string>>()
  for (const { from, to, kind, corners } of links) {
    const whole = pictures.get(to)
    if (!whole || !joins(kind)) continue
    const x = whole.width * 0.02,
      y = whole.height * 0.02
    if (
      corners.some((p) => p.x < -x || p.y < -y || p.x > whole.width + x || p.y > whole.height + y)
    )
      continue
    wholes.set(from, (wholes.get(from) ?? new Set()).add(to))
  }
  // A common crop must not join two pages already known to differ. Two crops of one photo that
  // overlap also share only a part, but both lie inside that photo.
  const apart = new Map<string, Set<string>>()
  for (const { from, to, kind } of links) {
    if (joins(kind)) continue
    const around = wholes.get(to)
    if (kind === 'shared' && around && [...(wholes.get(from) ?? [])].some((w) => around.has(w)))
      continue
    for (const [a, b] of [
      [from, to],
      [to, from],
    ] as const) {
      const others = apart.get(a) ?? new Set<string>()
      others.add(b)
      apart.set(a, others)
    }
  }
  const copies = separatePlaces(
    entries,
    links.filter((l) => joins(l.kind)),
  )
  // The best agreement goes first. A small copy of one shot also looks like the shot before it. A
  // sheet that shows a picture several times must not take it away from its other copies.
  const loose = ({ reason }: CopyLink) => Number(reason?.startsWith(several) ?? false)
  const best = copies.toSorted(
    (a, b) => loose(a) - loose(b) || b.same - a.same || b.share - a.share,
  )
  merge: for (const l of best) {
    let a = root(l.from),
      b = root(l.to)
    if (a === b) continue
    if ((apart.get(a)?.size ?? 0) > (apart.get(b)?.size ?? 0)) [a, b] = [b, a]
    const blocked = apart.get(a)
    if (blocked) {
      for (const file of blocked) if (root(file) === b) continue merge
      const others = apart.get(b)
      if (others) for (const file of blocked) others.add(file)
      apart.delete(a)
    }
    parent.set(a, b)
  }
  const byRoot = Map.groupBy(
    copies.filter((l) => root(l.from) === root(l.to)),
    (l) => root(l.from),
  )
  const result = []
  for (const [id, items] of Map.groupBy(entries, (e) => root(e.facts.name))) {
    const names = items.map((e) => e.facts.name)
    const name = names[0]
    if (name && names.length > 1)
      result.push({
        name,
        names,
        pictures: items.map((e) => e.facts.picture),
        links: byRoot.get(id) ?? [],
      })
  }
  return result
}
