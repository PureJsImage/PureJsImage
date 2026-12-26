import { blur, type Gray, reduce } from '../locate/features.ts'
import type { Matrix } from '../locate/fit.ts'
import { rescale } from '../locate/verify.ts'
import { curveOf, toneOf, usualLevels } from './tone.ts'

export interface Fit {
  /** Leads from a pixel of the grid to a pixel of the source. */
  readonly matrix: Matrix
  /** Edges are this much sharper on the grid than in the source. Less than 0: softer. */
  readonly sharp: number
  /** The share of the edges that do not fit, from 0 to 1. */
  readonly miss: number
}

/** Six numbers of the position, then the sharpness, the offset and the gain of the light. */
const count = 9

/** Solves equations with Gauss elimination. */
function solve(m: Float64Array, v: Float64Array) {
  for (let i = 0; i < count; i++) {
    const pivot = m[i * count + i] ?? 0
    if (!(Math.abs(pivot) > 1e-9)) return false
    for (let r = i + 1; r < count; r++) {
      const f = (m[r * count + i] ?? 0) / pivot
      if (!f) continue
      for (let c = i; c < count; c++)
        m[r * count + c] = (m[r * count + c] ?? 0) - f * (m[i * count + c] ?? 0)
      v[r] = (v[r] ?? 0) - f * (v[i] ?? 0)
    }
  }
  for (let i = count - 1; i >= 0; i--) {
    let sum = v[i] ?? 0
    for (let c = i + 1; c < count; c++) sum -= (m[i * count + c] ?? 0) * (v[c] ?? 0)
    v[i] = sum / (m[i * count + i] ?? 1)
  }
  return true
}

/**
 * Pixels to look at: one in the middle of each cell, then the strongest edges of the cell to the right,
 * left, below and above. A thin line needs both of its sides. With one side only, a softer line looks
 * like a line that moved.
 */
function places({ width, height, data }: Gray) {
  const step = Math.max(3, Math.ceil(Math.sqrt((width * height) / 6000)))
  const across = Math.max(0, Math.floor((width - 4) / step))
  const down = Math.max(0, Math.floor((height - 4) / step))
  const middles = new Uint32Array(across * down)
  const edges = new Uint32Array(4 * across * down)
  const best = new Int32Array(4)
  const at = new Uint32Array(4)
  let n = 0
  for (let r = 0; r < down; r++)
    for (let c = 0; c < across; c++) {
      const top = 2 + r * step
      const left = 2 + c * step
      middles[r * across + c] = (top + (step >> 1)) * width + left + (step >> 1)
      best.fill(3)
      for (let y = top; y < top + step; y++)
        for (let x = left, i = y * width + left; x < left + step; x++, i++) {
          const dx = (data[i + 1] ?? 0) - (data[i - 1] ?? 0)
          const dy = (data[i + width] ?? 0) - (data[i - width] ?? 0)
          const side = dx < 0 ? 1 : 0
          const end = dy < 0 ? 3 : 2
          if (Math.abs(dx) > (best[side] ?? 0)) {
            best[side] = Math.abs(dx)
            at[side] = i
          }
          if (Math.abs(dy) > (best[end] ?? 0)) {
            best[end] = Math.abs(dy)
            at[end] = i
          }
        }
      for (let k = 0; k < 4; k++) if ((best[k] ?? 0) > 3) edges[n++] = at[k] ?? 0
    }
  return { middles, edges: edges.subarray(0, n) }
}

/** The light of the source as that of the grid, from the pixels that lie on each other now. */
function lit(g: Gray, s: Gray, spots: Uint32Array, { a, b, c, d, tx, ty }: Matrix): Gray {
  const counts = new Uint32Array(65536)
  for (let n = 0; n < spots.length; n++) {
    const i = spots[n] ?? 0
    const x = i % g.width
    const y = (i - x) / g.width
    const u = Math.floor(a * (x + 0.5) + b * (y + 0.5) + tx)
    const v = Math.floor(c * (x + 0.5) + d * (y + 0.5) + ty)
    if (u < 0 || v < 0 || u >= s.width || v >= s.height) continue
    const at = ((s.data[v * s.width + u] ?? 0) << 8) | (g.data[i] ?? 0)
    counts[at] = (counts[at] ?? 0) + 1
  }
  const curve = curveOf(toneOf(usualLevels(counts)))
  const table = Uint8Array.from(curve, (v) => v + 0.5)
  return { ...s, data: s.data.map((v) => table[v] ?? 0) }
}

/** `even` keeps the shape of the pixels, `free` can also stretch the picture, and `turn` allows all. */
type Way = 'even' | 'free' | 'turn'

/** Improves the position on two views of about the same size. */
function improve(grid: Gray, source: Gray, start: Matrix, rounds: number, way: Way): Fit {
  const { width, height } = grid
  const g = blur(grid)
  const { middles, edges: strong } = places({ width, height, data: g })
  const s = lit({ width, height, data: g }, { ...source, data: blur(source) }, middles, start).data
  const spots = new Uint32Array(middles.length + strong.length)
  spots.set(middles)
  spots.set(strong, middles.length)
  let { a, b, c, d, tx, ty } = start
  let [sharp, offset, gain] = [0, 0, 1]
  const right = source.width - 2
  const bottom = source.height - 2
  const pitch = source.width
  const m = new Float64Array(count * count)
  const v = new Float64Array(count)
  const row = new Float64Array(count)
  const [halfWidth, halfHeight] = [width / 2, height / 2]
  let best: Fit = { matrix: start, sharp: 0, miss: 1 }
  for (let round = 0; round <= rounds; round++) {
    m.fill(0)
    v.fill(0)
    let [used, edges, missed] = [0, 0, 0]
    // At first the edges can be a pixel apart.
    const spread = round < 2 ? 12 : 7
    const slack = round < 2 ? 0.8 : 0.35
    for (let n = 0; n < spots.length; n++) {
      const i = spots[n] ?? 0
      const x = i % width
      const y = (i - x) / width
      const u = a * (x + 0.5) + b * (y + 0.5) + tx - 0.5
      const w = c * (x + 0.5) + d * (y + 0.5) + ty - 0.5
      if (!(u >= 1 && w >= 1 && u < right && w < bottom)) continue
      const column = Math.floor(u)
      const line = Math.floor(w)
      const p = u - column
      const q = w - line
      const at = line * pitch + column
      const value =
        ((s[at] ?? 0) * (1 - p) + (s[at + 1] ?? 0) * p) * (1 - q) +
        ((s[at + pitch] ?? 0) * (1 - p) + (s[at + pitch + 1] ?? 0) * p) * q
      const middle = g[i] ?? 0
      const dx = ((g[i + 1] ?? 0) - (g[i - 1] ?? 0)) / 2
      const dy = ((g[i + width] ?? 0) - (g[i - width] ?? 0)) / 2
      const around =
        ((g[i + 1] ?? 0) + (g[i - 1] ?? 0) + (g[i + width] ?? 0) + (g[i - width] ?? 0)) / 4 - middle
      const apart = middle - (offset + gain * value - sharp * around)
      const edge = Math.abs(dx) + Math.abs(dy)
      const scaled = Math.abs(apart) / (spread + slack * edge)
      const fits = Math.abs(apart) / (7 + 0.35 * edge)
      used++
      edges += edge
      missed += edge * (fits < 1 ? 1 - (1 - fits * fits) ** 2 : 1)
      if (scaled >= 1) continue
      const loss = (1 - scaled * scaled) ** 2
      const weight = loss / (1 + 0.05 * edge)
      const sx = (x - halfWidth) / halfWidth
      const sy = (y - halfHeight) / halfHeight
      row[0] = dx
      row[1] = dx * sx
      row[2] = dx * sy
      row[3] = dy
      row[4] = dy * sx
      row[5] = dy * sy
      row[6] = -around
      row[7] = 1
      row[8] = value
      for (let j = 0; j < count; j++) {
        const f = weight * (row[j] ?? 0)
        if (!f) continue
        for (let k = j; k < count; k++)
          m[j * count + k] = (m[j * count + k] ?? 0) + f * (row[k] ?? 0)
        v[j] = (v[j] ?? 0) + f * apart
      }
    }
    if (used < 60) break
    const miss = missed / Math.max(1, edges)
    if (miss < best.miss) best = { matrix: { a, b, c, d, tx, ty }, sharp, miss }
    if (round === rounds) break
    for (let j = 0; j < count; j++) {
      for (let k = 0; k < j; k++) m[j * count + k] = m[k * count + j] ?? 0
      // This keeps numbers that nothing measures. The light was found before.
      const hold = j < 6 ? (way === 'turn' || (j !== 2 && j !== 4) ? 1e-3 : 1e12) : j === 6 ? 1 : 0
      m[j * count + j] = (m[j * count + j] ?? 0) * (j < 7 ? 1.0001 : 1.1) + hold + 1e-3
    }
    if (way === 'even') {
      const stiff = 1e12
      const ratio = halfHeight / halfWidth
      m[count + 1] = (m[count + 1] ?? 0) + stiff * ratio
      m[5 * count + 5] = (m[5 * count + 5] ?? 0) + stiff / ratio
      m[count + 5] = (m[count + 5] ?? 0) - stiff
      m[5 * count + 1] = (m[5 * count + 1] ?? 0) - stiff
    }
    if (!solve(m, v)) break
    // The step moves the grid under the source.
    const ox = (v[0] ?? 0) - (v[1] ?? 0) - (v[2] ?? 0)
    const oy = (v[3] ?? 0) - (v[4] ?? 0) - (v[5] ?? 0)
    const xx = 1 + (v[1] ?? 0) / halfWidth
    const xy = (v[2] ?? 0) / halfHeight
    const yx = (v[4] ?? 0) / halfWidth
    const yy = 1 + (v[5] ?? 0) / halfHeight
    let furthest = 0
    for (let j = 0; j < 6; j++) furthest += Math.abs(v[j] ?? 0)
    if (!(furthest < 0.1 * width)) break
    ;[tx, ty] = [tx + a * ox + b * oy, ty + c * ox + d * oy]
    ;[a, b] = [a * xx + b * yx, a * xy + b * yy]
    ;[c, d] = [c * xx + d * yx, c * xy + d * yy]
    sharp = Math.max(-1.5, Math.min(1.5, sharp + (v[6] ?? 0)))
    offset += v[7] ?? 0
    gain += v[8] ?? 0
    if (round > 2 && furthest < 0.01) break
  }
  return best
}

/** Finds the exact position and the change of sharpness from a rough position. */
export function fitTogether(grid: Gray, source: Gray, start: Matrix): Fit {
  const longest = Math.max(grid.width, grid.height)
  const zoom = Math.max(source.width, source.height) / longest
  const viewAt = (side: number) => {
    const [g, s] = [reduce(grid, side), reduce(source, side * zoom)]
    const [gx, gy] = [g.width / grid.width, g.height / grid.height]
    return { g, s, scale: [gx, gy, s.width / source.width, s.height / source.height] as const }
  }
  let views: ReturnType<typeof viewAt>[] | undefined
  function through(way: Way) {
    views ??= [longest < 300 ? Math.max(32, longest / 3) : 200, 700, longest]
      .filter((side) => side === longest || side < longest * 0.7)
      .map(viewAt)
    let fit: Fit = { matrix: start, sharp: 0, miss: 1 }
    for (const { g, s, scale } of views) {
      const [gx, gy, sx, sy] = scale
      const small = improve(g, s, rescale(fit.matrix, ...scale), views.length > 1 ? 7 : 9, way)
      fit = { ...small, matrix: rescale(small.matrix, 1 / gx, 1 / gy, 1 / sx, 1 / sy) }
    }
    return fit
  }
  // A cut or a smaller copy has no turn. Look for a turn only when the edges do not fit without it.
  const { b, c } = start
  const small = Math.max(Math.abs(b) * grid.height, Math.abs(c) * grid.width) < longest / 150
  if (!small) return through('turn')
  // A good start needs no smaller views, and these can lead away from it when lines are thin.
  let best = improve(grid, source, start, 9, 'even')
  if (best.miss < 0.12) return best
  const rough = through('even')
  if (rough.miss < best.miss) best = rough
  for (const way of ['free', 'turn'] as const) {
    if (best.miss < 0.12) break
    const near = improve(grid, source, best.matrix, 9, way)
    const far = near.miss < 0.12 ? near : through(way)
    const other = near.miss < far.miss ? near : far
    if (other.miss < 0.8 * best.miss) best = other
  }
  return best
}
