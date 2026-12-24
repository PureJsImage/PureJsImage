import { decide } from './elsewhere.ts'
import { blur, features, type Gray, reduce } from './features.ts'
import { ambiguous, match, type Result, result, tooLittle } from './match.ts'
import { verify } from './verify.ts'

export function uncertain(): Result {
  return {
    answer: 'unclear',
    reason:
      'The picture may be shown too small in "in" to tell. Cut the object that could be it out of "in", and search for that crop in the original.',
  }
}

// Measure the original as one mark and the page as separate marks.
function marks(image: Gray, paper: number, part = false) {
  const g = reduce(image, part ? 150 : 425),
    { width, data } = g,
    scale = image.width / width
  const ink = blur(g)
  for (let i = 0; i < ink.length; i++)
    ink[i] = Number(
      part ||
        (i >= 2 * width &&
          i < ink.length - 2 * width &&
          i % width !== 0 &&
          Math.abs(Number(ink[i]) - paper) > 11),
    )
  const queue = new Uint32Array(data.length)
  const offsets = [-1, 1, -width, width]
  const items = []
  for (let i = 0; i < ink.length; i++) {
    if (!ink[i]) continue
    ink[i] = 0
    queue[0] = i
    let x = 0,
      y = 0,
      xx = 0,
      yy = 0,
      xy = 0,
      z = 0,
      n = 1
    for (let j = 0; j < n; j++) {
      const k = Number(queue[j]),
        u = k % width,
        v = Math.floor(k / width)
      const t = Math.max(0, Math.abs(Number(data[k]) - paper) - 8)
      z += t
      x += u * t
      y += v * t
      xx += u * u * t
      xy += u * v * t
      yy += v * v * t
      for (const d of offsets) {
        if (!ink[k + d]) continue
        ink[k + d] = 0
        queue[n++] = k + d
      }
    }
    if (n < 30 || !z) continue
    x /= z
    y /= z
    xx = xx / z - x * x
    xy = xy / z - x * y
    yy = yy / z - y * y
    const size = xx + yy
    if (size < 1) continue
    // The trace gives squared radius. Contrast divided by the trace and
    // the relative difference of the eigenvalues are independent of scale.
    items.push({
      x: (x + 0.5) * scale,
      y: (y + 0.5) * scale,
      size: Math.sqrt(size) * scale,
      mass: z / size,
      angle: Math.atan2(2 * xy, xx - yy) / 2,
      shape: Math.hypot(2 * xy, xx - yy) / size,
    })
  }
  return items
}

/** Whether something in the part goes on past its edge, so that the part is no complete object. */
function cutOff({ width, height, data }: Gray, paper: number) {
  let count = 0
  for (let i = 0; i < data.length; i++) {
    const x = i % width
    if (x && x < width - 1 && i >= width && i < data.length - width) continue
    if (Math.abs((data[i] ?? 0) - paper) > 24) count++
  }
  return count > 0.02 * 2 * (width + height)
}

type Page = Gray & { originalWidth: number; originalHeight: number }
export async function isolated(
  p: Page,
  w: Page,
  paper: number,
  crop?: (x: number, y: number, width: number, height: number) => Promise<Page>,
): Promise<Result> {
  const q = marks(p, paper, true)[0],
    all = marks(w, paper)
  if (!q || !all.length || all.length > 32) return uncertain()
  // A drawing can split into several marks when printed small. A plausible
  // piece keeps the answer open even if the complete outline is missing.
  const parts = marks(reduce(p, 90), paper)
  let best: ReturnType<typeof verify> | undefined,
    likely: typeof best,
    doubt = !parts.length
  const zoom = w.originalWidth / w.width
  for (const r of all) {
    const scale = r.size / q.size
    const delta = Math.abs(r.shape - q.shape)
    const diff = Math.abs(Math.log(r.mass / q.mass))
    if (
      parts.length > 1 &&
      parts.some(
        (t) => 3 * Math.abs(t.shape - r.shape) + Math.abs(Math.log(t.mass / r.mass)) < 0.33,
      )
    )
      doubt = true
    if (delta > 0.15 || diff > 0.65 || scale > 1.2) continue
    const round = q.shape < 0.1 && diff < 0.1
    if ((delta * 3 + diff < 0.16 && (r.size < 14 || q.shape < 0.35)) || round) doubt = true
    let turn = r.angle - q.angle
    // A round mark has no stable axis. Ask the corner matcher for the turn
    // of one native crop in the original. Check that turn against the page.
    if (crop && doubt && q.shape < 0.15 && diff < 0.22) {
      const h = Math.ceil(1.7 * r.size * zoom),
        x = Math.round(r.x * zoom) - h,
        y = Math.round(r.y * zoom) - h
      if (
        h <= 240 &&
        x >= 0 &&
        y >= 0 &&
        x + 2 * h <= w.originalWidth &&
        y + 2 * h <= w.originalHeight
      ) {
        const back = match(await crop(x, y, h * 2, h * 2), p)
        if (back.answer === 'yes') turn = (-back.turn * Math.PI) / 180
      }
      crop = undefined
    }
    // Each principal axis has two directions.
    for (const sign of [scale, -scale]) {
      const a = sign * Math.cos(turn),
        c = sign * Math.sin(turn)
      const m = { a, b: -c, c, d: a, tx: r.x - a * q.x + c * q.y, ty: r.y - c * q.x - a * q.y }
      // Skip refinement on a clear mismatch. When the shape is ambiguous,
      // a small error in the turn can hide a match before refinement.
      if (!doubt && verify(p, w, m, false).same < 0.38) continue
      const f = verify(p, w, m, 'doubtful')
      if (f.same > 0.55) doubt = true
      if (
        f.inside > 0.94 &&
        f.same > 0.86 &&
        f.strong >= 14 &&
        f.connected >= 12 &&
        f.strong >= f.matched * 0.45
      ) {
        if (best) return ambiguous
        best = f
      } else if (
        f.same > 0.55 &&
        f.strong >= 14 &&
        f.connected >= 12 &&
        f.quality > (likely?.quality ?? 0)
      )
        likely = f
    }
  }
  const place = best ?? likely
  const found = place && decide(p, w, place)
  if (found?.other) return ambiguous
  if (best && found) return result(p, w, found.best, false)
  if (doubt) return uncertain()
  // A piece of an object can be there in another size. With many corners, the search for groups of
  // corners would have found it.
  if (cutOff(p, paper) && features(p, 600).count < 100) return tooLittle
  return {
    answer: 'no',
    reason: `No object on the page matches. A copy smaller than ${Math.ceil(28 * zoom)} pixels could be missed.`,
  }
}
