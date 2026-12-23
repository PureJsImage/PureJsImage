import { featuresOf } from '../../locate/features.ts'
import { placements } from '../../locate/fit.ts'
import { type Picture, result } from '../../locate/match.ts'
import { verify } from '../../locate/verify.ts'

/** Scattered marks on paper can agree across a page without touching each other.
 * Only try a small turn of the full page. Require one clear fit across both axes. */
export function sparsePage(p: Picture, q: Picture) {
  if (Math.min(p.width, p.height, q.width, q.height) < 100) return
  const scale = q.width / p.width
  if (Math.abs(q.height / p.height / scale - 1) > 0.05) return
  const { first, second } = placements(featuresOf(p, 1250), featuresOf(q, 1250), false)
  const { count, span, scales, affine: m } = first
  if (
    count < 10 ||
    scales < count * 0.75 ||
    span < p.width * p.height * 0.3 ||
    (second && second.count * 2 >= count) ||
    Math.abs(m.a / scale - 1) > 0.05 ||
    Math.abs(m.b / scale) > 0.08 ||
    Math.abs(m.a - m.d) > scale * 0.02 ||
    Math.abs(m.b + m.c) > scale * 0.02
  )
    return
  const raw = verify(p, q, m, false)
  const fine = verify(p, q, m, true)
  const fit = fine.quality > raw.quality ? fine : raw
  if (fit.inside < 0.9 || fit.same < 0.65 || fit.matched < 16 || fit.share > 0.2) return
  // A repeated header or one long edge cannot locate the rest of the page.
  let corners = 0
  for (const { x, y } of fit.regions) {
    if (Math.abs(x / p.width - 0.5) < 0.1 || Math.abs(y / p.height - 0.5) < 0.1) continue
    corners |= 1 << (Number(x > p.width / 2) + 2 * Number(y > p.height / 2))
  }
  if (corners !== 15) return
  const found = result(p, q, fit, false)
  found.reason = 'Scattered marks agree across the page. Check the alignment near small changes.'
  return found
}
