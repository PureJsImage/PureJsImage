import type { Gray } from '../locate/features.ts'
import type { Matrix } from '../locate/fit.ts'

/** Weights of four samples for a place between the two in the middle. */
function weights(t: number, out: Float32Array, at: number) {
  const s = 1 - t
  out[at] = -0.5 * t * s * s
  out[at + 1] = 1 + t * t * (1.5 * t - 2.5)
  out[at + 2] = 1 + s * s * (1.5 * s - 2.5)
  out[at + 3] = -0.5 * s * t * t
}

const still = (v: number, length: number) => Math.abs(v) * length < 0.04

/** Draws a plane on the pixels of a grid. Pixels outside of the plane get the value at its edge. */
export function draw(source: Gray, m: Matrix, width: number, height: number): Uint8Array {
  const { a, b, c, d, tx, ty } = m
  if (still(b, height) && still(c, width)) return drawStraight(source, m, width, height)
  const { data, width: pitch } = source
  const right = pitch - 1.001
  const bottom = source.height - 1.001
  const out = new Uint8Array(width * height)
  for (let y = 0, i = 0; y < height; y++) {
    let u = a * 0.5 + b * (y + 0.5) + tx - 0.5
    let v = c * 0.5 + d * (y + 0.5) + ty - 0.5
    for (let x = 0; x < width; x++, i++, u += a, v += c) {
      const px = u < 0 ? 0 : u > right ? right : u
      const py = v < 0 ? 0 : v > bottom ? bottom : v
      const column = Math.floor(px)
      const line = Math.floor(py)
      const p = px - column
      const q = py - line
      const at = line * pitch + column
      out[i] =
        ((data[at] ?? 0) * (1 - p) + (data[at + 1] ?? 0) * p) * (1 - q) +
        ((data[at + pitch] ?? 0) * (1 - p) + (data[at + pitch + 1] ?? 0) * p) * q +
        0.5
    }
  }
  return out
}

function taps(length: number, from: number, scale: number, offset: number) {
  const first = new Int32Array(4 * length)
  const share = new Float32Array(4 * length)
  let exact = true
  for (let i = 0; i < length; i++) {
    let place = scale * (i + 0.5) + offset - 0.5
    const near = Math.round(place)
    if (Math.abs(place - near) < 0.02) place = near
    else exact = false
    const start = Math.floor(place)
    weights(place - start, share, 4 * i)
    for (let k = 0; k < 4; k++) first[4 * i + k] = Math.max(0, Math.min(from - 1, start - 1 + k))
  }
  return { first, share, exact }
}

/** The same without a turn: first across, then down. */
function drawStraight(source: Gray, m: Matrix, width: number, height: number) {
  const { data, width: pitch } = source
  const across = taps(width, pitch, m.a, m.tx + m.b * (height / 2))
  const down = taps(height, source.height, m.d, m.ty + m.c * (width / 2))
  const out = new Uint8Array(width * height)
  if (across.exact && down.exact) {
    for (let y = 0, i = 0; y < height; y++) {
      const row = (down.first[4 * y + 1] ?? 0) * pitch
      for (let x = 0; x < width; x++, i++) out[i] = data[row + (across.first[4 * x + 1] ?? 0)] ?? 0
    }
    return out
  }
  const ring = new Float32Array(4 * width)
  const known = [-1, -1, -1, -1]
  const { first, share } = across
  for (let y = 0; y < height; y++) {
    const rows = [0, 0, 0, 0]
    for (let k = 0; k < 4; k++) {
      const line = down.first[4 * y + k] ?? 0
      const slot = line & 3
      rows[k] = slot * width
      if (known[slot] === line) continue
      known[slot] = line
      const row = line * pitch
      const to = slot * width
      for (let x = 0, t = 0; x < width; x++, t += 4)
        ring[to + x] =
          (data[row + (first[t] ?? 0)] ?? 0) * (share[t] ?? 0) +
          (data[row + (first[t + 1] ?? 0)] ?? 0) * (share[t + 1] ?? 0) +
          (data[row + (first[t + 2] ?? 0)] ?? 0) * (share[t + 2] ?? 0) +
          (data[row + (first[t + 3] ?? 0)] ?? 0) * (share[t + 3] ?? 0)
    }
    const [p = 0, q = 0, r = 0, s = 0] = rows
    const [e = 0, f = 0, g = 0, h = 0] = down.share.subarray(4 * y, 4 * y + 4)
    for (let x = 0, i = y * width; x < width; x++, i++) {
      const v =
        (ring[p + x] ?? 0) * e +
        (ring[q + x] ?? 0) * f +
        (ring[r + x] ?? 0) * g +
        (ring[s + x] ?? 0) * h
      out[i] = v < 0 ? 0 : v > 255 ? 255 : v + 0.5
    }
  }
  return out
}
