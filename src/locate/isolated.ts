import { blur, type Gray, reduce } from './features.ts'
import { type Location, type Picture, result } from './match.ts'
import { verify } from './verify.ts'

// Measure the whole cutout as one object. On the page, smoothing joins
// nearby strokes. Only the original brightness contributes to the moments.
function marks(image: Gray, paper: number, part = false) {
  const g = reduce(image, part ? 100 : 280),
    factor = image.width / g.width
  const { width, data } = g
  // The normalized page often has a slightly raised black level after JPEG compression.
  const ink = blur(g)
  if (part) ink.fill(1)
  else {
    // The blur has no complete window at the edge.
    for (let i = 0; i < ink.length; i++)
      ink[i] = Number(
        i >= 2 * width &&
          i < ink.length - 2 * width &&
          i % width >= 2 &&
          i % width < width - 2 &&
          Math.abs(paper - Number(ink[i])) > (paper ? 6 : 14),
      )
  }
  const queue = new Uint32Array(data.length)
  // The page has an empty border. In the cutout every pixel belongs to one group.
  const offsets = [-1, 1, -width, width]
  const items = []
  for (let i = 0; i < ink.length; i++) {
    if (!ink[i]) continue
    ink[i] = 0
    queue[0] = i
    let x = 0,
      y = 0,
      xx = 0,
      xy = 0,
      yy = 0,
      n = 1,
      z = 0
    for (let j = 0; j < n; j++) {
      const k = Number(queue[j]),
        u = ((k % width) + 0.5) * factor,
        v = ((Math.floor(k / width) + 0.5) * image.height) / g.height
      const t = Math.max(0, Math.abs(paper - Number(data[k])) - (paper ? 3 : 10))
      z += t
      x += u * t
      y += v * t
      xx += u * u * t
      yy += v * v * t
      xy += u * v * t
      for (const d of offsets) {
        if (!ink[k + d]) continue
        ink[k + d] = 0
        queue[n++] = k + d
      }
    }
    if (n < 60 || !z) continue
    x /= z
    y /= z
    xx = xx / z - x * x
    xy = xy / z - x * y
    yy = yy / z - y * y
    // The trace gives squared radius. The difference of the two
    // eigenvalues divided by the trace measures elongation at any size.
    if (xx + yy < 1) continue
    items.push({
      x,
      y,
      angle: Math.atan2(2 * xy, xx - yy) / 2,
      size: xx + yy,
      elongation: Math.hypot(2 * xy, xx - yy) / (xx + yy),
      n,
    })
  }
  return items.sort((a, b) => b.n - a.n)
}
export function isolated(p: Picture, w: Picture, paper: number) {
  const q = marks(p, paper, true)[0]
  if (!q) return
  let best: Location | undefined
  // Bound the number of pixel checks even on a page full of small marks.
  for (const r of marks(w, paper).slice(0, 32)) {
    const scale = Math.sqrt(r.size / q.size)
    if (scale > 1.2 || Math.abs(r.elongation - q.elongation) > 0.075) continue
    // A principal axis has two possible directions. Check both and
    // require a single position with a patch of agreeing pixels.
    for (const sign of [scale, -scale]) {
      const turn = r.angle - q.angle
      const a = sign * Math.cos(turn),
        c = sign * Math.sin(turn)
      const m = { a, b: -c, c, d: a, tx: r.x - a * q.x + c * q.y, ty: r.y - c * q.x - a * q.y }
      const fit = verify(p, w, m, false)
      if (fit.same < 0.38) continue
      const fine = verify(p, w, m)
      const f = fine.quality > fit.quality ? fine : fit
      if (
        f.inside > 0.94 &&
        f.same > 0.86 &&
        f.strong >= 14 &&
        f.connected >= 12 &&
        f.strong >= f.matched * 0.45
      ) {
        if (best) return
        best = result(p, w, f, false)
      }
    }
  }
  return best
}
