import { decide } from '../locate/elsewhere.ts'
import { type Gray, reduce } from '../locate/features.ts'
import { type Location, type Picture, result } from '../locate/match.ts'
import { sample, verify } from '../locate/verify.ts'
import type { Entry } from './types.ts'

// Find unscaled crops with too few matching corners. At the first level
// compare the whole template at every offset. Refine only its best position.
function position(p: Gray, w: Gray, x: number, y: number, radius: number) {
  let score = 0,
    bx = 0,
    by = 0
  const step = Math.ceil(Math.max(p.width, p.height) / (radius === 48 ? 16 : 32))
  const right = Math.min(w.width - p.width, x + radius)
  const bottom = Math.min(w.height - p.height, y + radius)
  // The template and its variance stay the same at every offset.
  let a = 0,
    aa = 0,
    n = 0
  for (let j = 0; j < p.height; j += step)
    for (let i = 0; i < p.width; i += step) {
      const u = p.data[j * p.width + i] ?? 0
      a += u
      aa += u * u
      n++
    }
  const variance = n * aa - a * a
  for (let top = Math.max(0, y - radius); top <= bottom; top++)
    for (let left = Math.max(0, x - radius); left <= right; left++) {
      let b = 0,
        bb = 0,
        ab = 0
      for (let j = 0; j < p.height; j += step) {
        let k = (j + top) * w.width + left
        for (let i = 0; i < p.width; i += step, k += step) {
          const u = p.data[j * p.width + i] ?? 0,
            v = w.data[k] ?? 0
          b += v
          bb += v * v
          ab += u * v
        }
      }
      const s = (n * ab - a * b) / Math.sqrt(variance * (n * bb - b * b))
      if (s > score) {
        score = s
        bx = left
        by = top
      }
    }
  return { score, x: bx, y: by }
}

// Working memory for pictures of 64 pixels a side, and 4 more for the edge of the sums.
const twins = new Float64Array(64 * 64)
const sums = new Int32Array(68 * 68),
  squares = new Int32Array(68 * 68)
const values = new Uint8Array(256),
  places = new Uint16Array(256)
const second = 2 ** 25

/**
 * The best `position` of a small picture anywhere in a picture of at most 64 pixels a side. Many
 * pairs need it, so the sums of `w` come from a table, and a product serves two offsets at once.
 */
export function cropScore(p: Gray, w: Gray, at?: { x: number; y: number; step: number }) {
  if (Math.min(p.width, p.height) < (at ? 3 : 7)) return 0
  const { width, height, data } = w
  const step = Math.ceil(Math.max(p.width, p.height) / (at ? 9 : 16))
  let n = 0,
    a = 0,
    aa = 0
  for (let j = 0; j < p.height; j += step)
    for (let i = 0; i < p.width; i += step) {
      const u = p.data[j * p.width + i] ?? 0
      values[n] = u
      places[n++] = j * width + i
      a += u
      aa += u * u
    }
  const variance = n * aa - a * a
  // Each entry holds the samples above and to the left of it in steps of `step`.
  const line = width + step
  // One synchronous sweep of a page can reuse these sums for all turns at this step.
  if (at?.step !== step) {
    if (at) at.step = step
    sums.fill(0)
    squares.fill(0)
    for (let y = 0, i = 0; y < height; y++)
      for (let x = 0, k = (y + step) * line + step; x < width; x++, i++, k++) {
        const v = data[i] ?? 0
        const up = k - step * line
        twins[i] = v + second * (data[i + 1] ?? 0)
        sums[k] = v + (sums[k - step] ?? 0) + (sums[up] ?? 0) - (sums[up - step] ?? 0)
        squares[k] =
          v * v + (squares[k - step] ?? 0) + (squares[up] ?? 0) - (squares[up - step] ?? 0)
      }
  }
  const across = Math.ceil(p.width / step) * step,
    down = Math.ceil(p.height / step) * step * line
  let score = 0
  for (let top = 0; top <= height - p.height; top++)
    for (let left = 0; left <= width - p.width; left += 2) {
      const from = top * width + left
      let both = 0
      for (let i = 0; i < n; i++) both += (values[i] ?? 0) * (twins[from + (places[i] ?? 0)] ?? 0)
      const next = Math.floor(both / second)
      for (let side = 0; side < 2 && left + side <= width - p.width; side++) {
        const ab = side ? next : both - next * second
        const k = top * line + left + side
        const b =
          (sums[k + down + across] ?? 0) -
          (sums[k + down] ?? 0) -
          (sums[k + across] ?? 0) +
          (sums[k] ?? 0)
        const bb =
          (squares[k + down + across] ?? 0) -
          (squares[k + down] ?? 0) -
          (squares[k + across] ?? 0) +
          (squares[k] ?? 0)
        const s = (n * ab - a * b) / Math.sqrt(variance * (n * bb - b * b))
        if (s > score) {
          score = s
          if (at) {
            at.x = left + side
            at.y = top
          }
        }
      }
    }
  return score
}

export function crop(part: Picture, whole: Picture, ratio: number) {
  let x = 0,
    y = 0
  const last = Math.min(
    Math.max(whole.width, whole.height),
    Math.floor(Math.max(part.width, part.height) / ratio),
  )
  for (const level of [48, 96, 192, 384, 512]) {
    const side = Math.min(last, level)
    const p = reduce(part, Math.round(side * ratio))
    const w = reduce(whole, side)
    const found = position(p, w, x, y, side === 48 ? 48 : 3)
    if (found.score < 0.65) return
    const factor =
      (side === last ? Math.max(whole.width, whole.height) : Math.min(last, side * 2, 512)) / side
    x = Math.round(found.x * factor)
    y = Math.round(found.y * factor)
    if (side === last) break
  }
  const small = reduce(part, 80)
  const large = reduce(whole, 80 / ratio)
  const px = small.width / part.width,
    py = small.height / part.height
  const wx = large.width / whole.width,
    wy = large.height / whole.height
  const scale = (ratio * Math.max(whole.width, whole.height)) / Math.max(part.width, part.height)
  const fit = verify(
    small,
    large,
    { a: (scale * wx) / px, b: 0, c: 0, d: (scale * wy) / py, tx: x * wx, ty: y * wy },
    false,
  )
  if (
    fit.same < 0.78 ||
    fit.connected < 10 ||
    fit.strong <= fit.matched * 0.25 ||
    fit.inside <= 0.94
  )
    return
  return placed({ ...part, ...small }, { ...whole, ...large }, fit)
}

/** The place, and whether another one fits as well. */
function placed(part: Picture, whole: Picture, fit: ReturnType<typeof verify>) {
  const { best, other } = decide(part, whole, fit)
  return { place: result(part, whole, best, false), tied: other !== undefined }
}

// Correlate quadrants independently so a caption or sticker can cover one.
export function wholeScore(p: Gray, w: Gray, mode: number) {
  const across = mode >= 2 ? w.height : w.width
  const down = mode >= 2 ? w.width : w.height
  if (
    Math.min(p.width, p.height) < 16 ||
    Math.abs(p.width - across) > 1 ||
    Math.abs(p.height - down) > 1
  )
    return false
  const width = Math.min(p.width, across),
    height = Math.min(p.height, down)
  let passed = 0
  for (let q = 0; q < 4; q++) {
    let a = 0,
      b = 0,
      aa = 0,
      bb = 0,
      ab = 0,
      n = 0
    const left = (q % 2) * (width >> 1),
      top = (q >> 1) * (height >> 1)
    for (let y = top; y < top + (height >> 1); y += 2)
      for (let x = left; x < left + (width >> 1); x += 2) {
        const u = p.data[y * p.width + x] ?? 0
        const k =
          mode === 0
            ? y * w.width + x
            : mode === 1
              ? y * w.width + w.width - 1 - x
              : mode === 2
                ? x * w.width + w.width - 1 - y
                : (w.height - 1 - x) * w.width + y
        const v = w.data[k] ?? 0
        a += u
        b += v
        aa += u * u
        bb += v * v
        ab += u * v
        n++
      }
    const va = n * aa - a * a,
      vb = n * bb - b * b
    if (Math.min(va, vb) > 4 * n * n && n * ab - a * b > 0.9 * Math.sqrt(va * vb)) passed++
    if (passed < q) return false
  }
  return passed >= 3
}

/** Two pictures of the same size, or two scans of it, must also agree in three of their quadrants. */
export function wholeFrame(a: Entry, b: Entry, { turn, mirrored, toWhole }: Location) {
  const { width, height } = a.facts,
    across = b.facts.width,
    down = b.facts.height
  if (Math.abs(turn) < 0.5 && width === across && height === down)
    return wholeScore(a.gray, b.gray, Number(mirrored))
  // Two scans differ by a small turn and by a few pixels.
  const near = (p: number, q: number) => Math.abs(p - q) <= 0.02 * q
  if (mirrored || Math.abs(turn) >= 2 || !near(width, across) || !near(height, down)) return true
  const p = reduce(a.gray, 96),
    w = reduce(b.gray, 96)
  const moved = Uint8Array.from(p.data)
  for (let y = 0; y < p.height; y++)
    for (let x = 0; x < p.width; x++) {
      const at = toWhole(((x + 0.5) * width) / p.width, ((y + 0.5) * height) / p.height)
      const u = (at.x * w.width) / across - 0.5,
        v = (at.y * w.height) / down - 0.5
      if (u >= 0 && v >= 0 && u < w.width - 1 && v < w.height - 1)
        moved[y * p.width + x] = Math.round(sample(w, u, v))
    }
  return wholeScore(p, { ...p, data: moved }, 0)
}

export function frame(part: Picture, whole: Picture, mode: number) {
  const p = reduce(part, 96),
    w = reduce(whole, 96)
  const a = w.width / p.width,
    d = w.height / p.height
  const m =
    mode < 2
      ? { a: mode ? -a : a, b: 0, c: 0, d, tx: mode ? w.width : 0, ty: 0 }
      : {
          a: 0,
          b: ((mode === 2 ? -1 : 1) * w.width) / p.height,
          c: ((mode === 2 ? 1 : -1) * w.height) / p.width,
          d: 0,
          tx: mode === 2 ? w.width : 0,
          ty: mode === 2 ? 0 : w.height,
        }
  const fit = verify(p, w, m, false)
  if (fit.same > 0.72 && fit.connected >= 10 && fit.strong > fit.matched * 0.35)
    return result({ ...part, ...p }, { ...whole, ...w }, fit, false)
}

// A crop that fits one edition can tell us where to check another.
// Accept the proposed position only after checking the pixels there.
export function repeat(
  part: Picture,
  whole: Picture,
  prior: { width: number; height: number; corners: { x: number; y: number }[] },
) {
  const [start, right, , bottom] = prior.corners
  if (!start || !right || !bottom) return
  const x = whole.width / prior.width,
    y = whole.height / prior.height
  if (Math.abs(x / y - 1) > 0.02) return
  const m = {
    a: ((right.x - start.x) * x) / part.width,
    b: ((bottom.x - start.x) * x) / part.height,
    c: ((right.y - start.y) * y) / part.width,
    d: ((bottom.y - start.y) * y) / part.height,
    tx: start.x * x,
    ty: start.y * y,
  }
  if (Math.abs(m.a * m.d - m.b * m.c) < 0.001) return
  // Refinement can move an exact crop when the brightness changed.
  // Keep the known position if it already fits.
  for (const adjust of [false, true]) {
    const fit = verify(part, whole, m, adjust)
    if (
      fit.same >= 0.8 &&
      fit.connected >= 20 &&
      fit.strong > fit.matched * 0.3 &&
      fit.inside > 0.95
    )
      return placed(part, whole, fit)
  }
}
