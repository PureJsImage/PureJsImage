import { type Gray, negativeOf } from '../locate/features.ts'
import { inverse, type Matrix } from '../locate/fit.ts'
import { judge, shift, unsettled } from '../locate/shift.ts'
import { rescale, verify } from '../locate/verify.ts'
import { separate } from './detail.ts'
import type { CopyLink, Entry } from './types.ts'

/** Reads a picture again: every row of a large JPEG, or a gray view with this longest side. */
export type Look = (look: 'detail' | number) => Promise<Entry>

const longest = (v: { width: number; height: number }) => Math.max(v.width, v.height)

/** The map from full pixels of one picture to the other that takes its corners to `corners`. */
export function position(
  { width, height }: Pick<Entry['facts'], 'width' | 'height'>,
  corners: CopyLink['corners'],
): Matrix | undefined {
  const [p, q, r, s] = corners
  if (!p || !q || !r || !s) return
  const x1 = q.x - r.x,
    x2 = s.x - r.x,
    x3 = p.x - q.x + r.x - s.x
  const y1 = q.y - r.y,
    y2 = s.y - r.y,
    y3 = p.y - q.y + r.y - s.y
  const det = x1 * y2 - x2 * y1
  const g = (x3 * y2 - x2 * y3) / det,
    h = (x1 * y3 - x3 * y1) / det
  return {
    a: (q.x - p.x + g * q.x) / width,
    b: (s.x - p.x + h * s.x) / height,
    c: (q.y - p.y + g * q.y) / width,
    d: (s.y - p.y + h * s.y) / height,
    tx: p.x,
    ty: p.y,
    g: g / width,
    h: h / height,
  }
}
const between = (p: Entry, w: Entry, m: Matrix) =>
  rescale(
    m,
    p.gray.width / p.facts.width,
    p.gray.height / p.facts.height,
    w.gray.width / w.facts.width,
    w.gray.height / w.facts.height,
  )

/**
 * A reduced view is enough to find a candidate. Before two files count as copies, check that they
 * are not two photos of one subject, with more pixels if the first view does not settle it.
 */
export async function settle(
  a: Entry,
  b: Entry,
  found: CopyLink,
  first: Look,
  second: Look,
): Promise<CopyLink> {
  const { kind } = found
  if (kind === 'identical' || kind === 'equal-pixels' || kind === 'separate-shot') return found
  if (
    a.facts.reduced &&
    b.facts.reduced &&
    a.facts.width === b.facts.width &&
    a.facts.height === b.facts.height &&
    ['edited', 'resized', 'reencoded'].includes(kind)
  ) {
    const reason = separate(await first('detail'), await second('detail'))
    if (reason) return { ...found, kind: 'separate-shot', reason }
  }
  let m = position(a.facts, found.corners)
  if (!m || !(Math.abs(m.a * m.d - m.b * m.c) > 1e-6) || a.facts.note || b.facts.note) return found
  let p = a,
    w = b
  // Measure in the smaller picture, whichever file it is.
  if (found.scale ** 2 * a.facts.width * a.facts.height > b.facts.width * b.facts.height) {
    ;[p, w, first, second] = [b, a, second, first]
    m = inverse(m)
  }
  const view = (e: Entry): Gray => (found.inverted && e === p ? negativeOf(e.gray) : e.gray)
  const partial = kind === 'shared'
  const overview = shift(view(p), w.gray, between(p, w, m))
  let seen = overview
  const zoom = Math.hypot(m.a, m.c),
    full = longest(p.facts)
  const compared = Math.min(longest(p.gray), full * zoom * (longest(w.gray) / longest(w.facts)))
  // The part gets up to 800 pixels. A view of the other picture stays below 2048.
  const best = Math.min(800, full, full * zoom, (2048 * full * zoom) / longest(w.facts))
  if (!partial && kind !== 'variant' && unsettled(seen, best / compared)) {
    p = await first(Math.min(800, full))
    w = await second(Math.ceil((best * longest(w.facts)) / (full * zoom)))
    const fit = verify(view(p), w.gray, between(p, w, m))
    seen = shift(view(p), w.gray, fit.m)
    // What moves in the larger view also moves in the smaller one. Otherwise the place is wrong.
    if (overview.blocks >= 9)
      seen.moved = Math.min(seen.moved, (1.1 * overview.moved * best) / compared)
  }
  const said = judge(seen, found.same, !partial)
  if (said === 'apart')
    return {
      ...found,
      kind: 'separate-shot',
      reason: 'Parts of the subject are moved by different amounts, as in another photo.',
    }
  if (partial || kind === 'variant' || said === 'copy') return found
  const doubt =
    said === 'little'
      ? 'There is too little detail to tell a copy from another photo.'
      : 'Some parts are moved a little. This can be a copy or another photo.'
  return { ...found, reason: found.reason ? `${found.reason} ${doubt}` : doubt }
}
