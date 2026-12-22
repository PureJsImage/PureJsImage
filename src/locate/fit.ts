import { type Features, pop } from './features.ts'
import { perspective } from './perspective.ts'

export interface Matrix {
  a: number
  b: number
  c: number
  d: number
  tx: number
  g?: number
  h?: number
  ty: number
}
export function inverse({ a, b, c, d, tx, ty, g = 0, h = 0 }: Matrix): Matrix {
  const det = a * d - b * c
  return {
    g: (c * h - d * g) / det,
    h: (b * g - a * h) / det,
    a: (d - ty * h) / det,
    b: (tx * h - b) / det,
    c: (ty * g - c) / det,
    d: (a - tx * g) / det,
    tx: (b * ty - d * tx) / det,
    ty: (c * tx - a * ty) / det,
  }
}
export function point(m: Matrix, x: number, y: number) {
  const z = 1 + (m.g ?? 0) * x + (m.h ?? 0) * y
  return { x: (m.a * x + m.b * y + m.tx) / z, y: (m.c * x + m.d * y + m.ty) / z }
}

interface Match {
  x: number
  y: number
  u: number
  v: number
  distance: number
  radius: number
}
function matches(part: Features, whole: Features, mirror: boolean) {
  const bits = mirror ? part.flipped : part.bits,
    other = whole.bits
  const out: Match[] = [],
    second: Match[] = []
  for (let i = 0; i < part.count; i++) {
    const p = i * 4
    const a = Number(bits[p]),
      b = Number(bits[p + 1]),
      c = Number(bits[p + 2]),
      d = Number(bits[p + 3])
    let best = 100,
      next = 100,
      index = -1,
      alt = -1
    for (let j = 0; j < whole.count; j++) {
      const k = j * 4
      const diff =
        pop(a ^ Number(other[k])) +
        pop(b ^ Number(other[k + 1])) +
        pop(c ^ Number(other[k + 2])) +
        pop(d ^ Number(other[k + 3]))
      if (diff >= next) continue
      if (diff < best) {
        next = best
        alt = index
        best = diff
        index = j
      } else {
        next = diff
        alt = j
      }
    }
    if (index < 0 || best > 35 || (best > next * 0.9 && best > 22)) continue
    const make = (j: number, distance: number) => ({
      x: Number(part.x[i]),
      y: Number(part.y[i]),
      u: Number(whole.x[j]),
      v: Number(whole.y[j]),
      distance,
      radius: Math.min(12, 3.8 * Number(whole.size[j])),
    })
    out.push(make(index, best))
    if (next <= 22 && alt >= 0) second.push(make(alt, next))
  }
  return out
    .concat(second)
    .sort((a, b) => a.distance - b.distance)
    .slice(0, 400)
}

function agrees(m: Matrix, p: Match, factor: number) {
  const dx = m.a * p.x + m.b * p.y + m.tx - p.u,
    dy = m.c * p.x + m.d * p.y + m.ty - p.v
  return dx * dx + dy * dy < factor * p.radius * p.radius
}

// Start with a similarity from two pairs. Fit stretch and shear only if
// the agreeing points span two directions.
function leastSquares(points: Match[], m: Matrix, wide: number) {
  let x = 0,
    y = 0,
    u = 0,
    v = 0
  const group = points.filter((p) => agrees(m, p, wide))
  for (const p of group) {
    x += p.x
    y += p.y
    u += p.u
    v += p.v
  }
  const n = group.length
  if (n < 5) return m
  x /= n
  y /= n
  u /= n
  v /= n
  let xx = 0,
    yy = 0,
    xy = 0,
    xu = 0,
    xv = 0,
    yu = 0,
    yv = 0
  for (const p of group) {
    const i = p.x - x,
      j = p.y - y
    xx += i * i
    yy += j * j
    xy += i * j
    xu += i * (p.u - u)
    xv += i * (p.v - v)
    yu += j * (p.u - u)
    yv += j * (p.v - v)
  }
  const det = xx * yy - xy * xy
  if (det < 0.006 * (xx + yy) ** 2) return m
  const a = (yy * xu - xy * yu) / det,
    b = (xx * yu - xy * xu) / det,
    c = (yy * xv - xy * yv) / det,
    d = (xx * yv - xy * xv) / det
  if (Math.abs(a * d - b * c) < 0.45 * (a * a + b * b + c * c + d * d)) return m
  return { a, b, c, d, tx: u - a * x - b * y, ty: v - c * x - d * y }
}

function consensus(points: Match[], sign: number) {
  let count = 0
  const m = { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 }
  let best = { ...m }
  const n = Math.min(points.length, 90)
  for (let i = 0; i < n; i++) {
    const p = points[i]
    if (!p) continue
    for (let j = i + 1; j < n; j++) {
      const q = points[j]
      if (!q) continue
      const x = p.x - q.x,
        y = p.y - q.y,
        u = p.u - q.u,
        v = p.v - q.v,
        len = x * x + y * y
      if (len < 144 || u * u + v * v < 144) continue
      m.a = (u * x + sign * v * y) / len
      m.b = (u * y - sign * v * x) / len
      m.c = -sign * m.b
      m.d = sign * m.a
      m.tx = p.u - m.a * p.x - m.b * p.y
      m.ty = p.v - m.c * p.x - m.d * p.y
      let hits = 0
      for (const r of points) if (agrees(m, r, 1)) hits++
      if (hits > count) {
        count = hits
        best = { ...m }
      }
      if (count > points.length * 0.8) break
    }
    if (count > points.length * 0.8) break
  }
  if (count >= 5) for (const factor of [1, 4, 2, 1, 0.5]) best = leastSquares(points, best, factor)
  return { m: best, count: points.filter((p) => agrees(best, p, 1)).length }
}

export function placements(p: Features, w: Features, mirror: boolean) {
  const points = matches(p, w, mirror),
    sign = mirror ? -1 : 1
  const first = consensus(points, sign)
  const rest = points.filter((p) => !agrees(first.m, p, 4))
  return {
    first: {
      ...first,
      m: perspective(
        points.filter((p) => agrees(first.m, p, 4)),
        first.m,
      ),
    },
    second: rest.length >= Math.max(4, first.count * 0.25) ? consensus(rest, sign) : undefined,
  }
}
