import { blur, type Gray, reduce } from './features.ts'
import type { Matrix } from './fit.ts'

export function sample(g: Gray, x: number, y: number) {
  const i = Math.floor(x),
    j = Math.floor(y),
    k = j * g.width + i,
    u = x - i,
    v = y - j
  return (
    (Number(g.data[k]) * (1 - u) + Number(g.data[k + 1]) * u) * (1 - v) +
    (Number(g.data[k + g.width]) * (1 - u) + Number(g.data[k + g.width + 1]) * u) * v
  )
}

// Solve the normal equations for a small correction to one row of the map.
function solve(t: Float64Array) {
  const a = Number(t[0]),
    b = Number(t[1]),
    c = Number(t[2]),
    d = Number(t[3]),
    e = Number(t[4]),
    f = Number(t[5])
  const x = Number(t[6]),
    y = Number(t[7]),
    z = Number(t[8])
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
  t[0] = Number(t[0]) + sx * x
  t[1] = Number(t[1]) + sx * y
  t[2] = Number(t[2]) + sx
  t[3] = Number(t[3]) + sy * y
  t[4] = Number(t[4]) + sy
  t[5] = Number(t[5]) + s
  t[6] = Number(t[6]) + q * x
  t[7] = Number(t[7]) + q * y
  t[8] = Number(t[8]) + q
}

// Iterate on brightness residuals. Bound the influence of edits outside the match.
function refine(p: Gray, w: Gray, m: Matrix) {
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
        const v00 = Number(data[k]),
          v10 = Number(data[k + 1]),
          v01 = Number(data[k + width]),
          v11 = Number(data[k + width + 1])
        const own = (v00 * (1 - s) + v10 * s) * (1 - t) + (v01 * (1 - s) + v11 * s) * t
        const r = Number(p.data[j * p.width + i]) - own
        if (Math.abs(r) > limit) continue
        // The change of brightness between the samples one pixel to each side.
        const s1 = u + 1 - (column + 1),
          s0 = u - 1 - (column - 1),
          t1 = v + 1 - (line + 1),
          t0 = v - 1 - (line - 1)
        const gx =
            ((v10 * (1 - s1) + Number(data[k + 2]) * s1) * (1 - t) +
              (v11 * (1 - s1) + Number(data[k + width + 2]) * s1) * t -
              ((Number(data[k - 1]) * (1 - s0) + v00 * s0) * (1 - t) +
                (Number(data[k + width - 1]) * (1 - s0) + v01 * s0) * t)) *
            0.5,
          gy =
            ((v01 * (1 - s) + v11 * s) * (1 - t1) +
              (Number(data[k + 2 * width]) * (1 - s) + Number(data[k + 2 * width + 1]) * s) * t1 -
              ((Number(data[k - width]) * (1 - s) + Number(data[k - width + 1]) * s) * (1 - t0) +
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
      const at = Number(queue[head])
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

/** With `doubtful`, a position that has almost no matching blocks is not adjusted. */
export function verify(
  part: Gray,
  whole: Gray,
  initial: Matrix,
  adjust: boolean | 'doubtful' = true,
) {
  const fit = measure(part, whole, initial, adjust)
  // Normalizing a crop and its page separately can pull an exact turn or
  // translation off the pixel grid. Check that grid against the pixels.
  const { a, b, c, d, tx, ty, g, h } = fit.m
  if (!adjust || g || h || !fit.matched) return fit
  const unit = (v: number, length: number) => Math.abs(v - Math.round(v)) * length < 2
  if (
    !unit(a, part.width) ||
    !unit(b, part.height) ||
    !unit(c, part.width) ||
    !unit(d, part.height)
  )
    return fit
  const grid = {
    a: Math.round(a),
    b: Math.round(b),
    c: Math.round(c),
    d: Math.round(d),
    tx,
    ty,
  }
  if (Math.abs(grid.a * grid.d - grid.b * grid.c) !== 1) return fit
  // Keep the center fixed when removing the small turn or stretch.
  grid.tx = Math.round(tx + ((a - grid.a) * part.width + (b - grid.b) * part.height) / 2)
  grid.ty = Math.round(ty + ((c - grid.c) * part.width + (d - grid.d) * part.height) / 2)
  const exact = measure(part, whole, grid, false)
  // An extra row of partial blocks can inflate the sum for a worse fit.
  return exact.same >= fit.same &&
    exact.matched >= fit.matched * 0.95 &&
    exact.quality * fit.matched > fit.quality * exact.matched
    ? exact
    : fit
}

// A patch needs six connected blocks. The adjustment moves the edges into place, but it does not turn
// a wrong position into a right one.
const leastBlocks = 6

function measure(part: Gray, whole: Gray, initial: Matrix, adjust: boolean | 'doubtful') {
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
    refine({ ...p, data: blur(p) }, { ...w, data: blur(w) }, m)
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
      for (let j = top; j < bottom; j++) {
        const y = j + 0.5,
          by = mb * y,
          dy = md * y,
          hy = h * y
        for (let i = left; i < right; i++) {
          const x = i + 0.5,
            z = 1 + g * x + hy,
            u = (ma * x + by + tx) / z,
            v = (mc * x + dy + ty) / z
          if (u < 0 || v < 0 || u >= pitch || v >= high) continue
          inside++
          if (u < 0.5 || v < 0.5 || u >= pitch - 0.5 || v >= high - 0.5) continue
          const column = Math.floor(u - 0.5),
            row = Math.floor(v - 0.5),
            s = u - 0.5 - column,
            t = v - 0.5 - row,
            k = row * pitch + column
          const q = Number(data[j * width + i]),
            r =
              (Number(other[k]) * (1 - s) + Number(other[k + 1]) * s) * (1 - t) +
              (Number(other[k + pitch]) * (1 - s) + Number(other[k + pitch + 1]) * s) * t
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
        area += n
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
