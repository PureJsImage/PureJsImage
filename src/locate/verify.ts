import { blur, type Gray, reduce } from './features.ts'
import type { Matrix } from './fit.ts'

export function sample(g: Gray, x: number, y: number) {
  const i = Math.floor(x),
    j = Math.floor(y),
    k = j * g.width + i,
    u = x - i,
    v = y - j
  return (
    ((g.data[k] ?? 0) * (1 - u) + (g.data[k + 1] ?? 0) * u) * (1 - v) +
    ((g.data[k + g.width] ?? 0) * (1 - u) + (g.data[k + g.width + 1] ?? 0) * u) * v
  )
}

// Solve the normal equations for a small correction to one row of the map.
function solve(t: Float64Array) {
  const a = t[0] ?? 0,
    b = t[1] ?? 0,
    c = t[2] ?? 0,
    d = t[3] ?? 0,
    e = t[4] ?? 0,
    f = t[5] ?? 0
  const x = t[6] ?? 0,
    y = t[7] ?? 0,
    z = t[8] ?? 0
  const det = a * (d * f - e * e) - b * (b * f - c * e) + c * (b * e - c * d)
  if (det < 1e-7 * a * d * f || !det) return [0, 0, 0] as const
  return [
    ((d * f - e * e) * x + (c * e - b * f) * y + (b * e - c * d) * z) / det,
    ((c * e - b * f) * x + (a * f - c * c) * y + (b * c - a * e) * z) / det,
    ((b * e - c * d) * x + (b * c - a * e) * y + (a * d - b * b) * z) / det,
  ] as const
}

function accumulate(t: Float64Array, x: number, y: number, g: number, r: number) {
  const s = g * g,
    sx = s * x,
    sy = s * y,
    q = r * g
  t[0] = (t[0] ?? 0) + sx * x
  t[1] = (t[1] ?? 0) + sx * y
  t[2] = (t[2] ?? 0) + sx
  t[3] = (t[3] ?? 0) + sy * y
  t[4] = (t[4] ?? 0) + sy
  t[5] = (t[5] ?? 0) + s
  t[6] = (t[6] ?? 0) + q * x
  t[7] = (t[7] ?? 0) + q * y
  t[8] = (t[8] ?? 0) + q
}

/**
 * A part and its whole can have a different black and white, because each is stretched to its own
 * range. Then the adjustment pulls the part away from its place. This gives the part the mean and
 * the spread of the place, if that brings the two closer.
 */
function level(p: Gray, w: Gray, m: Matrix) {
  const step = Math.ceil(Math.sqrt((p.width * p.height) / 6000))
  const own = [],
    place = []
  let a = 0,
    b = 0,
    aa = 0,
    bb = 0
  const { g = 0, h = 0 } = m
  for (let j = 3; j < p.height - 3; j += step)
    for (let i = 3; i < p.width - 3; i += step) {
      const x = i + 0.5,
        y = j + 0.5,
        z = 1 + g * x + h * y,
        u = (m.a * x + m.b * y + m.tx) / z - 0.5,
        v = (m.c * x + m.d * y + m.ty) / z - 0.5
      if (!(u >= 3 && v >= 3 && u < w.width - 4 && v < w.height - 4)) continue
      const q = p.data[j * p.width + i] ?? 0,
        r = sample(w, u, v)
      own.push(q)
      place.push(r)
      a += q
      b += r
      aa += q * q
      bb += r * r
    }
  const n = own.length
  const gain = Math.sqrt((bb * n - b * b) / Math.max(1, aa * n - a * a)),
    offset = (b - gain * a) / Math.max(1, n)
  let before = 0,
    after = 0
  for (let i = 0; i < n; i++) {
    const q = own[i] ?? 0,
      r = place[i] ?? 0
    before += Math.abs(q - r)
    after += Math.abs(q * gain + offset - r)
  }
  return after < 0.8 * before ? { gain, offset } : undefined
}

type Tone = NonNullable<ReturnType<typeof level>>

// Iterate on brightness residuals. Bound the influence of edits outside the match.
function refine(p: Gray, w: Gray, m: Matrix, { gain, offset }: Tone) {
  const dx = new Float64Array(9),
    dy = new Float64Array(9)
  const step = Math.max(1, Math.floor(Math.sqrt((p.width * p.height) / 24000)))
  const { data, width } = w
  const right = width - 4,
    bottom = w.height - 4
  for (let pass = 0; pass < 9; pass++) {
    dx.fill(0)
    dy.fill(0)
    const { a, b, c, d, tx, ty, g = 0, h = 0 } = m
    const limit = 60 - pass * 5
    for (let j = 3; j < p.height - 3; j += step) {
      const y = j + 0.5,
        by = b * y,
        dy_ = d * y,
        hy = h * y
      for (let i = 3; i < p.width - 3; i += step) {
        const x = i + 0.5,
          z = 1 + g * x + hy,
          u = (a * x + by + tx) / z - 0.5,
          v = (c * x + dy_ + ty) / z - 0.5
        if (!(u >= 3 && v >= 3 && u < right && v < bottom)) continue
        const column = Math.floor(u),
          line = Math.floor(v),
          s = u - column,
          t = v - line
        const k = line * width + column
        const v00 = data[k] ?? 0,
          v10 = data[k + 1] ?? 0,
          v01 = data[k + width] ?? 0,
          v11 = data[k + width + 1] ?? 0
        const own = (v00 * (1 - s) + v10 * s) * (1 - t) + (v01 * (1 - s) + v11 * s) * t
        const r = (p.data[j * p.width + i] ?? 0) * gain + offset - own
        if (Math.abs(r) > limit) continue
        // The change of brightness between the samples one pixel to each side.
        const s1 = u + 1 - (column + 1),
          s0 = u - 1 - (column - 1),
          t1 = v + 1 - (line + 1),
          t0 = v - 1 - (line - 1)
        const gx =
            ((v10 * (1 - s1) + (data[k + 2] ?? 0) * s1) * (1 - t) +
              (v11 * (1 - s1) + (data[k + width + 2] ?? 0) * s1) * t -
              (((data[k - 1] ?? 0) * (1 - s0) + v00 * s0) * (1 - t) +
                ((data[k + width - 1] ?? 0) * (1 - s0) + v01 * s0) * t)) *
            0.5,
          gy =
            ((v01 * (1 - s) + v11 * s) * (1 - t1) +
              ((data[k + 2 * width] ?? 0) * (1 - s) + (data[k + 2 * width + 1] ?? 0) * s) * t1 -
              (((data[k - width] ?? 0) * (1 - s) + (data[k - width + 1] ?? 0) * s) * (1 - t0) +
                (v00 * (1 - s) + v10 * s) * t0)) *
            0.5
        accumulate(dx, x, y, gx, r)
        accumulate(dy, x, y, gy, r)
      }
    }
    const [da, db, dtx] = solve(dx),
      [dc, dd, dty] = solve(dy)
    const shift = Math.max(
      Math.abs(da) * p.width,
      Math.abs(db) * p.height,
      Math.abs(dc) * p.width,
      Math.abs(dd) * p.height,
      Math.abs(dtx),
      Math.abs(dty),
    )
    if (shift > 48 || shift < 0.002) break
    const stepSize = Math.min(0.75, 9 / shift)
    m.a += da * stepSize
    m.b += db * stepSize
    m.c += dc * stepSize
    m.d += dd * stepSize
    m.tx += dtx * stepSize
    m.ty += dty * stepSize
  }
}

export interface Region {
  x: number
  y: number
  width: number
  height: number
}

// Count a connected patch only if it explains most of the detail in
// its bounding box. A one-cell border keeps the four neighbors in bounds.
function connected(blocks: Uint8Array, stride: number) {
  const queue = new Uint16Array(blocks.length)
  const steps = [-1, 1, -stride, stride]
  let largest = 0
  for (let start = 0; start < blocks.length; start++) {
    if (blocks[start] !== 2) continue
    let left = stride,
      right = 0,
      end = start,
      size = 1
    queue[0] = start
    blocks[start] = 1
    for (let head = 0; head < size; head++) {
      const at = queue[head] ?? 0
      left = Math.min(left, at % stride)
      right = Math.max(right, at % stride)
      end = Math.max(end, at)
      for (const step of steps) {
        const next = at + step
        if (blocks[next] !== 2) continue
        blocks[next] = 1
        queue[size++] = next
      }
    }
    if (size <= largest || left === right || end < start - (start % stride) + stride) continue
    let detail = 0
    for (let row = start - (start % stride); row <= end; row += stride)
      for (let x = left; x <= right; x++) if (blocks[row + x]) detail++
    if (size * 2 > detail) largest = size
  }
  return largest
}

export function rescale(m: Matrix, px: number, py: number, wx: number, wy: number) {
  return {
    g: (m.g ?? 0) / px,
    h: (m.h ?? 0) / py,
    a: (m.a * wx) / px,
    b: (m.b * wx) / py,
    c: (m.c * wy) / px,
    d: (m.d * wy) / py,
    tx: m.tx * wx,
    ty: m.ty * wy,
  }
}

/** The nearest map without a change of size that puts pixels on pixels, if it is close. */
function snapped({ width, height }: Gray, { a, b, c, d, tx, ty, g, h }: Matrix) {
  const unit = (v: number, length: number) => Math.abs(v - Math.round(v)) * length < 2
  if (g || h || !unit(a, width) || !unit(b, height) || !unit(c, width) || !unit(d, height)) return
  const grid = { a: Math.round(a), b: Math.round(b), c: Math.round(c), d: Math.round(d) }
  if (Math.abs(grid.a * grid.d - grid.b * grid.c) !== 1) return
  // Keep the center fixed when removing the small turn or stretch.
  return {
    ...grid,
    tx: Math.round(tx + ((a - grid.a) * width + (b - grid.b) * height) / 2),
    ty: Math.round(ty + ((c - grid.c) * width + (d - grid.d) * height) / 2),
  }
}

/** With `doubtful`, a position that has almost no matching blocks is not adjusted. */
export function verify(
  part: Gray,
  whole: Gray,
  initial: Matrix,
  adjust: boolean | 'doubtful' = true,
) {
  let fit = measure(part, whole, initial, adjust)
  const tone = adjust && fit.same < 0.97 && level(part, whole, initial)
  if (tone) {
    const other = measure(part, whole, initial, adjust, tone)
    if (other.quality > fit.quality) fit = other
  }
  // Normalizing a crop and its page separately can pull an exact turn or
  // translation off the pixel grid. Check that grid against the pixels.
  const grid = adjust && fit.matched && snapped(part, fit.m)
  if (!grid) return fit
  const exact = measure(part, whole, grid, false)
  // An extra row of partial blocks can inflate the sum for a worse fit.
  return exact.same >= fit.same &&
    exact.matched >= fit.matched * 0.9 &&
    exact.quality * fit.matched > fit.quality * exact.matched
    ? exact
    : fit
}

/**
 * Verifies a position that is probably right to the pixel. An adjustment can bend such a position,
 * so it stays if `enough` blocks are the same, and otherwise the adjustment must fit better. Without
 * `enough`, both pictures have all their pixels, and those of a cut lie on those of the whole.
 */
export function confirm(part: Gray, whole: Gray, m: Matrix, enough?: number) {
  const grid = enough ? undefined : snapped(part, m)
  const fit = verify(part, whole, grid ?? m, false)
  if (fit.same >= (enough ?? (grid ? 0.97 : 2))) return fit
  const adjusted = verify(part, whole, m, 'doubtful')
  return adjusted.quality > fit.quality ? adjusted : fit
}

// A patch needs six connected blocks. The adjustment moves the edges into place, but it does not turn
// a wrong position into a right one.
const leastBlocks = 6

function measure(
  part: Gray,
  whole: Gray,
  initial: Matrix,
  adjust: boolean | 'doubtful',
  tone: Tone = { gain: 1, offset: 0 },
) {
  const zoom = Math.hypot(initial.a, initial.c)
  const p = reduce(part, zoom * Math.max(part.width, part.height)),
    w = reduce(whole, Math.max(whole.width, whole.height) / zoom)
  const px = p.width / part.width,
    py = p.height / part.height,
    wx = w.width / whole.width,
    wy = w.height / whole.height
  const m = rescale(initial, px, py, wx, wy)
  let found = adjust === true ? undefined : compare(p, w, m)
  if (
    adjust &&
    (!found || found.matched >= leastBlocks) &&
    Math.min(p.width, p.height, w.width, w.height) > 24
  ) {
    refine({ ...p, data: blur(p) }, { ...w, data: blur(w) }, m, tone)
    found = undefined
  }
  found ??= compare(p, w, m)
  return {
    ...found,
    m: rescale(m, 1 / px, 1 / py, 1 / wx, 1 / wy),
    regions: found.regions.map(({ left, top, right, bottom }) => ({
      x: left / px,
      y: top / py,
      width: (right - left) / px,
      height: (bottom - top) / py,
    })),
  }
}

/** Compares the brightness of small blocks at one position. */
function compare(p: Gray, w: Gray, m: Matrix) {
  const { a: ma, b: mb, c: mc, d: md, tx, ty, g = 0, h = 0 } = m
  const { data, width, height } = p
  const other = w.data,
    pitch = w.width,
    high = w.height
  const side = Math.max(6, Math.ceil(Math.max(width, height) / 32))
  const stride = Math.ceil(width / side) + 2
  const blocks = new Uint8Array(stride * (Math.ceil(height / side) + 2))
  let inside = 0,
    detail = 0,
    matched = 0,
    area = 0,
    quality = 0,
    strong = 0
  const regions: { left: number; top: number; right: number; bottom: number }[] = []
  for (let top = 0; top < height; top += side) {
    let run: (typeof regions)[number] | undefined
    const bottom = Math.min(top + side, height)
    for (let left = 0; left < width; left += side) {
      const right = Math.min(left + side, width)
      let a = 0,
        b = 0,
        aa = 0,
        bb = 0,
        ab = 0,
        n = 0
      // One more row and column, for an edge that lies between two blocks.
      const low = Math.min(bottom + 1, height),
        far = Math.min(right + 1, width)
      for (let j = top; j < low; j++) {
        const y = j + 0.5,
          by = mb * y,
          dy = md * y,
          hy = h * y
        for (let i = left; i < far; i++) {
          const x = i + 0.5,
            z = 1 + g * x + hy,
            u = (ma * x + by + tx) / z,
            v = (mc * x + dy + ty) / z
          if (u < 0 || v < 0 || u >= pitch || v >= high) continue
          if (i < right && j < bottom) inside++
          if (u < 0.5 || v < 0.5 || u >= pitch - 0.5 || v >= high - 0.5) continue
          const column = Math.floor(u - 0.5),
            row = Math.floor(v - 0.5),
            s = u - 0.5 - column,
            t = v - 0.5 - row,
            k = row * pitch + column
          const q = data[j * width + i] ?? 0,
            r =
              ((other[k] ?? 0) * (1 - s) + (other[k + 1] ?? 0) * s) * (1 - t) +
              ((other[k + pitch] ?? 0) * (1 - s) + (other[k + pitch + 1] ?? 0) * s) * t
          n++
          a += q
          b += r
          aa += q * q
          bb += r * r
          ab += q * r
        }
      }
      const va = aa * n - a * a,
        vb = bb * n - b * b
      const textured = n >= 16 && Math.max(va, vb) > 9 * n * n
      if (textured) detail++
      const agree =
        textured && Math.min(va, vb) > n * n && ab * n - a * b > 0.72 * Math.sqrt(va * vb)
      if (textured) blocks[(1 + top / side) * stride + 1 + left / side] = agree ? 2 : 1
      if (agree) {
        if (ab * n - a * b > 0.925 * Math.sqrt(va * vb)) strong++
        quality += (ab * n - a * b) / Math.sqrt(va * vb)
        matched++
        area += (n * (right - left) * (bottom - top)) / ((far - left) * (low - top))
        if (run) run.right = right
        else {
          run = { left, top, right, bottom }
          regions.push(run)
        }
      } else run = undefined
    }
  }
  return {
    inside: inside / data.length,
    same: matched / Math.max(1, detail),
    share: area / data.length,
    matched,
    connected: connected(blocks, stride),
    quality,
    strong,
    regions,
  }
}
