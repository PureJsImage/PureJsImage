import { type Features, pop, pop3 } from './features.ts'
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

/** The same map with its results moved. */
export function moved(m: Matrix, x: number, y: number): Matrix {
  const { g = 0, h = 0 } = m
  return {
    ...m,
    a: m.a + x * g,
    b: m.b + x * h,
    c: m.c + y * g,
    d: m.d + y * h,
    tx: m.tx + x,
    ty: m.ty + y,
  }
}

/** The rectangle around some points, with a margin, as far as it lies inside a picture. */
export function around(
  points: readonly { x: number; y: number }[],
  margin: number,
  picture: { width: number; height: number },
) {
  const xs = points.map((p) => p.x),
    ys = points.map((p) => p.y)
  const x = Math.max(0, Math.floor(Math.min(...xs)) - margin),
    y = Math.max(0, Math.floor(Math.min(...ys)) - margin)
  return {
    x,
    y,
    width: Math.min(picture.width, Math.ceil(Math.max(...xs)) + margin) - x,
    height: Math.min(picture.height, Math.ceil(Math.max(...ys)) + margin) - y,
  }
}

interface Match {
  x: number
  y: number
  u: number
  v: number
  partCell: number
  wholeCell: number
  distance: number
  scale: number
  radius: number
  partAngle: number
  wholeAngle: number
}
// Both overviews are at most 800 pixels across. Features from several
// pyramid levels can describe the same corner.
function cell(f: Features, i: number) {
  return ((f.x[i] ?? 0) >> 3) + 100 * ((f.y[i] ?? 0) >> 3)
}

const pair = (part: Features, whole: Features, i: number, j: number, distance: number): Match => ({
  partAngle: part.angle[i] ?? 0,
  wholeAngle: whole.angle[j] ?? 0,
  x: part.x[i] ?? 0,
  y: part.y[i] ?? 0,
  u: whole.x[j] ?? 0,
  v: whole.y[j] ?? 0,
  partCell: cell(part, i),
  wholeCell: cell(whole, j),
  distance,
  scale: (whole.size[j] ?? 0) / (part.size[i] ?? 0),
  radius: Math.min(12, 3.8 * (whole.size[j] ?? 0)),
})

function matches(part: Features, whole: Features, mirror: boolean) {
  const bits = mirror ? part.flipped : part.bits,
    other = whole.bits
  const out: Match[] = [],
    second: Match[] = []
  for (let i = 0; i < part.count; i++) {
    const p = i * 4
    const a = bits[p] ?? 0,
      b = bits[p + 1] ?? 0,
      c = bits[p + 2] ?? 0,
      d = bits[p + 3] ?? 0
    // A distance above 38 cannot change what is kept below.
    let best = 39,
      next = 39,
      index = -1,
      alt = -1
    for (let j = 0; j < whole.count; j++) {
      const k = j * 4
      // Most corners are too far apart in three words already.
      let diff = pop3(a ^ (other[k] ?? 0), b ^ (other[k + 1] ?? 0), c ^ (other[k + 2] ?? 0))
      if (diff >= next) continue
      diff += pop(d ^ (other[k + 3] ?? 0))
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
    out.push(pair(part, whole, i, index, best))
    if (next <= 22 && alt >= 0) second.push(pair(part, whole, i, alt, next))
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

const bins = 64
const bin = (scale: number) => Math.min(bins - 1, Math.floor((bins * scale) / (1 + scale)))

/** List the points of one row of `sets` that a map takes near enough to their places across. */
function reach(
  { a, b, tx }: Matrix,
  sets: Uint32Array,
  row: number,
  words: number,
  xs: Float64Array,
  ys: Float64Array,
  us: Float64Array,
  radii: Float64Array,
  near: Uint16Array,
) {
  let n = 0
  for (let w = 0; w < words; w++) {
    let rest = sets[row * words + w] ?? 0
    while (rest) {
      const i = 32 * w + 31 - Math.clz32(rest & -rest)
      rest &= rest - 1
      const dx = a * (xs[i] ?? 0) + b * (ys[i] ?? 0) + tx - (us[i] ?? 0)
      if (dx * dx < (radii[i] ?? 0)) near[n++] = i
    }
  }
  return n
}

function consensus(points: Match[], sign: number) {
  let count = 0
  const m = { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 }
  let best = { ...m }
  // At most 4005 hypotheses. Stamp cells instead of clearing them each time.
  const part = new Uint16Array(10000),
    whole = new Uint16Array(10000)
  // Every hypothesis visits every point, so the points lie in arrays of numbers.
  const xs = Float64Array.from(points, (p) => p.x),
    ys = Float64Array.from(points, (p) => p.y),
    us = Float64Array.from(points, (p) => p.u),
    vs = Float64Array.from(points, (p) => p.v),
    radii = Float64Array.from(points, (p) => p.radius * p.radius)
  const partCells = Uint16Array.from(points, (p) => p.partCell),
    wholeCells = Uint16Array.from(points, (p) => p.wholeCell)
  const near = new Uint16Array(points.length)
  let stamp = 0,
    span = 0,
    scales = 0
  // A map through point p can only fit a point whose distance from p grows by the scale of the map.
  // Sort the points by that scale for each p, so that a map looks at few of them. The last row has
  // all points.
  const words = Math.ceil(points.length / 32)
  const sets = new Uint32Array((bins + 1) * words)
  for (let i = 0; i < points.length; i++)
    sets[bins * words + (i >> 5)] = (sets[bins * words + (i >> 5)] ?? 0) | (1 << (i & 31))
  function sort(p: Match) {
    sets.fill(0, 0, bins * words)
    for (let i = 0; i < points.length; i++) {
      const x = (xs[i] ?? 0) - p.x,
        y = (ys[i] ?? 0) - p.y,
        u = (us[i] ?? 0) - p.u,
        v = (vs[i] ?? 0) - p.v
      const from = Math.sqrt(x * x + y * y),
        to = Math.sqrt(u * u + v * v),
        // Rounding must not lose a point at the edge.
        radius = Math.sqrt(radii[i] ?? 0) + 1e-6
      const last = from ? bin((to + radius) / from) : bins - 1
      const word = i >> 5,
        bit = 1 << (i & 31)
      for (let k = to <= radius ? 0 : from ? bin((to - radius) / from) : last; k <= last; k++)
        sets[k * words + word] = (sets[k * words + word] ?? 0) | bit
    }
  }
  function support(map: Matrix, least: number, row = bins, scale = 0) {
    const n = reach(map, sets, row, words, xs, ys, us, radii, near)
    // With so few points in reach, the map cannot win.
    if (n <= least) return 0
    stamp++
    let hits = 0,
      left = Infinity,
      right = 0,
      top = Infinity,
      bottom = 0,
      minU = Infinity,
      maxU = 0,
      minV = Infinity,
      maxV = 0
    const { a, b, c, d, tx, ty } = map
    for (let j = 0; j < n; j++) {
      const i = near[j] ?? 0
      const x = xs[i] ?? 0,
        y = ys[i] ?? 0,
        u = us[i] ?? 0,
        v = vs[i] ?? 0
      const dx = a * x + b * y + tx - u,
        dy = c * x + d * y + ty - v
      const from = partCells[i] ?? 0,
        to = wholeCells[i] ?? 0
      if (dx * dx + dy * dy >= (radii[i] ?? 0) || part[from] === stamp || whole[to] === stamp)
        continue
      part[from] = whole[to] = stamp
      hits++
      const own = scale ? Number(points[i]?.scale) : 0
      if (scale && own * 1.5 >= scale && scale * 1.5 >= own) scales++
      left = Math.min(left, x)
      right = Math.max(right, x)
      top = Math.min(top, y)
      bottom = Math.max(bottom, y)
      minU = Math.min(minU, u)
      maxU = Math.max(maxU, u)
      minV = Math.min(minV, v)
      maxV = Math.max(maxV, v)
    }
    if (Math.max(right - left, bottom - top) < 32 || Math.max(maxU - minU, maxV - minV) < 32)
      return 0
    span = (right - left) * (bottom - top)
    return hits
  }
  const n = Math.min(points.length, 90)
  for (let i = 0; i < n; i++) {
    const p = points[i]
    if (!p) continue
    sort(p)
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
      const hits = support(m, count, bin(Math.hypot(m.a, m.b)))
      if (hits > count) {
        count = hits
        best = { ...m }
      }
      if (count > points.length * 0.8) break
    }
    if (count > points.length * 0.8) break
  }
  if (count >= 5) for (const factor of [1, 4, 2, 1, 0.5]) best = leastSquares(points, best, factor)
  count = support(best, -1, bins, Math.hypot(best.a, best.c))
  return { m: best, count, span, scales }
}

/**
 * All pairs of corners that look alike and agree about one place. In a pattern each corner has many
 * equal partners, but `points` has at most two of them, so no place gets enough votes. The size and
 * the turn of one pair tell where the partners of the other corners must be.
 */
function gathered(points: Match[], part: Features, whole: Features, mirror: boolean) {
  const bits = mirror ? part.flipped : part.bits,
    other = whole.bits
  // Corners of the whole in squares of 32 pixels.
  const squares = new Map<number, number[]>()
  for (let j = 0; j < whole.count; j++) {
    const key = ((whole.x[j] ?? 0) >> 5) + 32 * ((whole.y[j] ?? 0) >> 5)
    const list = squares.get(key)
    if (list) list.push(j)
    else squares.set(key, [j])
  }
  let best: Match[] = []
  for (const { x, y, u, v, scale, partAngle, wholeAngle } of points.slice(0, 32)) {
    const turn = wholeAngle + (mirror ? partAngle - Math.PI : -partAngle)
    const d = scale * Math.cos(turn),
      b = -scale * Math.sin(turn)
    const a = mirror ? -d : d,
      c = mirror ? b : -b
    const near: Match[] = []
    for (let i = 0; i < part.count; i++) {
      const dx = (part.x[i] ?? 0) - x,
        dy = (part.y[i] ?? 0) - y
      // The size and the turn of a corner are rough, so look further than `agrees` does.
      const left = a * dx + b * dy + u - 16,
        top = c * dx + d * dy + v - 16
      for (const key of [0, 1, 32, 33])
        for (const j of squares.get((left >> 5) + 32 * (top >> 5) + key) ?? []) {
          const ratio = (whole.size[j] ?? 0) / (part.size[i] ?? 0) / scale
          if (ratio > 1.3 || ratio < 0.77) continue
          let distance = 0
          for (let k = 0; k < 4; k++)
            distance += pop((bits[4 * i + k] ?? 0) ^ (other[4 * j + k] ?? 0))
          if (distance <= 14) near.push(pair(part, whole, i, j, distance))
        }
    }
    if (near.length > best.length) best = near
    if (best.length > 64) break
  }
  return best.sort((p, q) => p.distance - q.distance).slice(0, 400)
}

export function placements(p: Features, w: Features, mirror: boolean) {
  const points = matches(p, w, mirror),
    sign = mirror ? -1 : 1
  const first = consensus(points, sign)

  return {
    first: {
      ...first,
      affine: first.m,
      m: perspective(
        points.filter((p) => agrees(first.m, p, 4)),
        first.m,
      ),
    },
    get second() {
      const rest = points.filter((p) => !agrees(first.m, p, 4))
      return rest.length >= Math.max(3, first.count * 0.25) ? consensus(rest, sign) : undefined
    },
    /** A place where each corner can vote for every partner. */
    get repeated() {
      return consensus(gathered(points, p, w, mirror), sign)
    },
  }
}
