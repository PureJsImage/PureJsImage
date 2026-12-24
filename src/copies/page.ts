import { throwIfAborted } from '../abort.ts'
import { nextTurn } from '../engine/turn.ts'
import { type Gray, reduce } from '../locate/features.ts'
import { type Catalog, readBlock } from './catalog.ts'
import type { candidates, Store } from './lists.ts'
import { cropScore } from './patch.ts'
import type { CopyLink } from './types.ts'

export type Placement = Pick<CopyLink, 'corners'> & { width: number; height: number }

// A photo can have only a few corners left on a busy page. Look for its light
// and dark areas at several sizes. Leave out the rim where the paper mixes in.
function templates(part: Gray) {
  const small = reduce(part, 64)
  const list: (Gray & { turn: number })[] = []
  for (const size of [7, 8, 9, 10, 11, 13, 16, 19, 23, 28, 34]) {
    const p = reduce(small, size)
    const w = p.width - 2,
      h = p.height - 2
    if (Math.min(w, h) < 3 || w * h < 20) continue
    const a = new Uint8Array(w * h),
      b = new Uint8Array(w * h),
      c = new Uint8Array(w * h)
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++)
        a[y * w + x] =
          b[x * h + h - 1 - y] =
          c[(w - 1 - x) * h + y] =
            Number(p.data[(y + 1) * p.width + x + 1])
    list.push(
      { width: w, height: h, data: a, turn: 0 },
      { width: h, height: w, data: b, turn: 1 },
      { width: h, height: w, data: c, turn: 3 },
    )
  }
  return list
}

function onPage(list: ReturnType<typeof templates>, gray: Gray) {
  const at = { x: 0, y: 0, step: 0 }
  let score = 0
  let prior: Placement | undefined
  for (const p of list) {
    // With fewer samples, chance alone gives closer matches.
    const raw = cropScore(p, gray, at)
    const s = raw - 1 / Math.sqrt(Math.ceil(p.width / at.step) * Math.ceil(p.height / at.step))
    if (!(s > score)) continue
    score = s
    const x = at.x - 1,
      y = at.y - 1,
      r = x + p.width + 2,
      b = y + p.height + 2
    const corners = [
      { x, y },
      { x: r, y },
      { x: r, y: b },
      { x, y: b },
    ]
    corners.push(...corners.splice(0, p.turn))
    prior = { width: gray.width, height: gray.height, corners }
  }
  return { score, prior }
}

// Only a small collection can afford a sweep of every thumbnail. Include
// pages with no corner votes. The pixel check still decides the answer.
export async function rankPages(
  store: Store,
  catalog: Catalog,
  part: Gray,
  choices: Awaited<ReturnType<typeof candidates>>,
  signal?: AbortSignal,
) {
  const hints = new Map<number, Placement>()
  const list = templates(part)
  if (!list.length) return hints
  const { ranked, scores } = choices
  const removed = new Set(catalog.removed)
  const scans: { id: number; score: number }[] = []
  let scanned = 0
  for (const block of catalog.blocks) {
    const views = await readBlock(store, block)
    for (const [i, b] of views.entries()) {
      const id = block.start + i
      if (
        removed.has(id) ||
        Number(scores[id]) >= 1e4 ||
        Math.max(b.gray.width, b.gray.height) !== 64 ||
        Math.max(b.facts.width, b.facts.height) <= 512
      )
        continue
      if (++scanned % 8 === 0) await nextTurn()
      throwIfAborted(signal)
      const { score, prior } = onPage(list, b.gray)
      if (!prior || score < 0.6) continue
      if (!scores[id]) {
        ranked.push({ id, score: 0 })
        choices.count++
      }
      hints.set(id, prior)
      if (b.facts.reduced && b.facts.format === 'PDF') scans.push({ id, score })
      else scores[id] = Math.max(Number(scores[id]), 1000 + score * 1000)
    }
  }
  // Similar margins and columns can fill all twenty checks on a shelf
  // of scans. Leave room for pages that agree on individual corners.
  scans.sort((a, b) => b.score - a.score)
  for (const [i, { id, score }] of scans.entries())
    scores[id] = Math.max(Number(scores[id]), i < 8 ? 1000 + score * 1000 : score)
  for (const r of ranked) r.score = Number(scores[r.id])
  ranked.sort((a, b) => b.score - a.score)
  return hints
}
