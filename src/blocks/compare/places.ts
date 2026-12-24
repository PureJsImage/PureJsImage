import { middle } from './light.ts'
import { smallestMark, spot } from './marks.ts'
import { Near } from './near.ts'
import { type Small, side } from './small.ts'
import { colorCell } from './tints.ts'
import { curveOf } from './tones.ts'

/** Windows start every 4 pixels and cover 12 x 12 of them. */
const part = 4
const fields = 6

/** What is left in each window, and the contrast of the pictures there. */
function windowsOf(a: Uint8Array, b: Uint8Array, width: number, height: number) {
  const across = Math.ceil(width / part)
  const down = Math.ceil(height / part)
  // For each part: pixels, both pictures, their squares and the squared differences.
  const parts = new Float32Array(across * down * fields)
  for (let y = 0, i = 0; y < height; y++)
    for (let x = 0; x < width; x++, i++) {
      const p = Number(a[i])
      const q = Number(b[i])
      if (!p || !q) continue
      const k = ((y >> 2) * across + (x >> 2)) * fields
      parts[k] = Number(parts[k]) + 1
      parts[k + 1] = Number(parts[k + 1]) + p
      parts[k + 2] = Number(parts[k + 2]) + p * p
      parts[k + 3] = Number(parts[k + 3]) + q
      parts[k + 4] = Number(parts[k + 4]) + q * q
      parts[k + 5] = Number(parts[k + 5]) + (p - q) * (p - q)
    }
  const left = new Float32Array(across * down)
  const contrast = new Float32Array(across * down)
  /** A missing pixel changes the sharpness and the light next to it. */
  const near = (x: number, y: number) => {
    for (let v = Math.max(0, y - 3); v <= Math.min(down - 1, y + 3); v++)
      for (let u = Math.max(0, x - 3); u <= Math.min(across - 1, x + 3); u++) {
        const all = Math.min(part, width - part * u) * Math.min(part, height - part * v)
        if (Number(parts[(v * across + u) * fields]) < all) return true
      }
    return false
  }
  for (let y = 2; y < down - 2; y++)
    for (let x = 2; x < across - 2; x++) {
      if (near(x, y)) continue
      let n = 0
      let p = 0
      let pp = 0
      let q = 0
      let qq = 0
      let apart = 0
      for (let v = y - 1; v <= y + 1; v++)
        for (let k = (v * across + x - 1) * fields, end = k + 3 * fields; k < end; k += fields) {
          n += Number(parts[k])
          p += Number(parts[k + 1])
          pp += Number(parts[k + 2])
          q += Number(parts[k + 3])
          qq += Number(parts[k + 4])
          apart += Number(parts[k + 5])
        }
      const i = y * across + x
      left[i] = Math.sqrt(apart / n)
      contrast[i] = Math.sqrt(Math.max(0, pp / n - (p / n) ** 2, qq / n - (q / n) ** 2))
    }
  return { left, contrast, across, down }
}

/** What every window has left: `still` on flat paper, and `edge` for each unit of contrast. */
export interface Usual {
  readonly still: number
  readonly edge: number
}

/** Windows that belong together, in pixels of the small copies. */
interface Place {
  left: number
  top: number
  right: number
  bottom: number
}

/** The largest difference in a place after moving it alone to where it fits best. */
function nudged(
  a: Uint8Array,
  b: Uint8Array,
  width: number,
  height: number,
  place: Place,
  { still, edge }: Usual,
) {
  const border = 8
  const x0 = Math.max(0, place.left - border)
  const y0 = Math.max(0, place.top - border)
  const wide = Math.min(width, place.right + border) - x0
  const tall = Math.min(height, place.bottom + border) - y0
  if (wide * tall > 250_000) return Number.POSITIVE_INFINITY
  const p = new Uint8Array(wide * tall)
  const q = new Uint8Array(wide * tall)
  for (let y = 0, from = y0 * width + x0; y < tall; y++, from += width)
    q.set(b.subarray(from, from + wide), y * wide)
  const move = (dx: number, dy: number) => {
    const right = dx - Math.floor(dx)
    const low = dy - Math.floor(dy)
    let error = 0
    for (let y = 0, k = 0; y < tall; y++) {
      const line = Math.max(0, Math.min(height - 2, y0 + y + Math.floor(dy))) * width
      for (let x = 0; x < wide; x++, k++) {
        const at = line + Math.max(0, Math.min(width - 2, x0 + x + Math.floor(dx)))
        const value =
          (Number(a[at]) * (1 - right) + Number(a[at + 1]) * right) * (1 - low) +
          (Number(a[at + width]) * (1 - right) + Number(a[at + width + 1]) * right) * low
        p[k] = Math.round(value)
        error += (value - Number(q[k])) ** 2
      }
    }
    return error
  }
  let bestX = 0
  let bestY = 0
  let least = move(0, 0)
  for (const step of [1, 0.5, 0.25]) {
    const reach = step === 1 ? 2 : 1
    const [x, y] = [bestX, bestY]
    for (let v = -reach; v <= reach; v++)
      for (let u = -reach; u <= reach; u++) {
        const error = move(x + u * step, y + v * step)
        if (error >= least) continue
        least = error
        bestX = x + u * step
        bestY = y + v * step
      }
  }
  move(bestX, bestY)
  const { left, contrast, across } = windowsOf(p, q, wide, tall)
  let most = 0
  // Leave out the border, which only helped to find the position.
  for (let y = (place.top - y0) / part; y < (place.bottom - y0) / part; y++)
    for (let x = (place.left - x0) / part; x < (place.right - x0) / part; x++) {
      const i = y * across + x
      most = Math.max(most, Number(left[i]) / expected(still, edge, Number(contrast[i])))
    }
  return most
}

/** The usual difference that is left counts as 1. A change needs more than this. */
const limit = 1.7
const tintLimit = 2

// In detailed windows add the variances of grain and edge error. On smooth
// paper a change in lighting can move the whole window in the same direction.
function expected(still: number, edge: number, contrast: number) {
  const detail = edge * contrast
  return contrast > 15 ? Math.sqrt(still * still + detail * detail) : still + detail
}

/** Try solid marks in the second picture, and look at the windows on them again. */
function markOf(
  a: Uint8Array,
  b: Uint8Array,
  { width, height, factor }: Small,
  { left, contrast, across }: ReturnType<typeof windowsOf>,
  { still, edge }: Usual,
  spare: number,
) {
  const border = 16
  const mark = smallestMark(
    [8, 12, 16, 24, 32, 48, 64].map((side) => side * factor),
    (place, side, levels) => {
      const i = spot(place, left.length)
      if (!left[i] && !contrast[i]) return
      const small = side / factor
      const x = (i % across) * part + ((place * 3) % part)
      const y = Math.floor(i / across) * part + ((place * 5) % part)
      const x0 = part * Math.floor(x / part) - border
      const y0 = part * Math.floor(y / part) - border
      const size = small + 2 * border + part
      if (x0 < 0 || y0 < 0 || x0 + size > width || y0 + size > height) return
      const p = new Uint8Array(size * size)
      const q = new Uint8Array(size * size)
      for (let v = 0; v < size; v++) {
        const from = (y0 + v) * width + x0
        p.set(a.subarray(from, from + size), v * size)
        q.set(b.subarray(from, from + size), v * size)
      }
      if (p.includes(0) || q.includes(0)) return
      let sum = 0
      for (let v = y - y0; v < y - y0 + small; v++)
        for (let u = x - x0; u < x - x0 + small; u++) sum += Number(q[v * size + u])
      const mean = sum / (small * small)
      const value = Math.max(1, Math.min(255, mean + (mean > 128 ? -levels : levels)))
      for (let v = y - y0; v < y - y0 + small; v++)
        q.fill(value, v * size + x - x0, v * size + x - x0 + small)
      const seen = windowsOf(p, q, size, size)
      let count = 0
      let peak = 0
      for (let k = 0; k < seen.left.length; k++) {
        const strength = Number(seen.left[k]) / expected(still, edge, Number(seen.contrast[k]))
        if (strength >= limit) count++
        if (strength > peak) peak = strength
      }
      return peak >= limit && (count > 2 || peak >= 2.5)
    },
    spare,
  )
  // Windows next to a missing pixel are left out, so a mark at the edge can stay unseen.
  return mark && { ...mark, edge: 4 * part * factor }
}

/**
 * Windows that differ more than the others with the same contrast. `mark` gets every pixel of the
 * small copies that belongs to a change, and the number of its place.
 */
export function findPlaces(
  a: Uint8Array,
  b: Uint8Array,
  original: Small,
  tints: Float32Array,
  mark: (place: number, x: number, y: number) => void,
) {
  const { width, height } = original
  const windows = windowsOf(a, b, width, height)
  const { left, contrast, across, down } = windows
  const flat: number[] = []
  const busy: number[] = []
  const all: number[] = []
  for (let i = 0; i < left.length; i += 3) {
    const rest = Number(left[i])
    const detail = Number(contrast[i])
    if (!rest && !detail) continue
    all.push(rest)
    if (detail < 5) flat.push(rest)
    else if (detail > 15) busy.push(rest / detail)
  }
  // A large flat change is not what is usual on paper.
  const still = Math.min(middle(flat, 0.9), 3 * middle(all) + 3) + 2
  // A shift of a tenth of a pixel is always possible.
  const usual = { still, edge: Math.max(0.15, 2 * middle(busy, 0.75)) }
  const colors = Math.ceil(width / side)
  const strength = (i: number) => Number(left[i]) / expected(still, usual.edge, Number(contrast[i]))
  const tint = (i: number) =>
    contrast[i] || left[i]
      ? Number(tints[colorCell(colors, (i % across) * part, Math.floor(i / across) * part)])
      : 0
  const seen = new Uint8Array(left.length)
  // The local contrast can overcorrect shadows and highlights. Check the original
  // pixels against the tone curve of the whole picture. A new solid patch can
  // explain its own brightness in one direction, so require both directions.
  let forward: Float32Array | undefined
  let back: Float32Array | undefined
  function followsCurve(i: number) {
    forward ??= curveOf(original.a, original.b, 2, 100)
    back ??= curveOf(original.b, original.a, 2, 100)
    const x = (i % across) * part
    const y = Math.floor(i / across) * part
    let first = 0
    let second = 0
    for (let v = y - part; v < y + 2 * part; v++)
      for (let j = v * width + x - part, end = j + 3 * part; j < end; j++) {
        const p = Number(original.a[j])
        const q = Number(original.b[j])
        if (!p || !q) return false
        first += (Number(forward[p]) - q) ** 2
        second += (Number(back[q]) - p) ** 2
      }
    const allowed = limit * expected(still, usual.edge, Number(contrast[i]))
    return Math.max(first, second) < (3 * part * allowed) ** 2
  }
  const rejected = new Near()
  let found = 0
  for (let from = 0; from < left.length; from++) {
    if (seen[from]) continue
    const own = strength(from)
    if (own < limit && tint(from) < tintLimit) {
      const x = (from % across) * part
      if (left[from]) rejected.add(own, x - part, (Math.floor(from / across) - 1) * part, 12, 12)
      continue
    }
    seen[from] = 1
    const near = [from]
    const place = { left: width, top: height, right: 0, bottom: 0 }
    let peak = 0
    let most = 0
    let tinted = 0
    // Windows that are added here are visited too.
    for (const i of near) {
      const x = i % across
      const y = Math.floor(i / across)
      place.left = Math.min(place.left, x * part)
      place.top = Math.min(place.top, y * part)
      place.right = Math.max(place.right, Math.min(width, (x + 1) * part))
      place.bottom = Math.max(place.bottom, Math.min(height, (y + 1) * part))
      peak = Math.max(peak, strength(i))
      most = Math.max(most, Number(left[i]))
      if (tint(i) >= tintLimit) tinted++
      for (let v = Math.max(0, y - 2); v <= Math.min(down - 1, y + 2); v++)
        for (let u = Math.max(0, x - 2); u <= Math.min(across - 1, x + 2); u++) {
          const j = v * across + u
          if (seen[j] || (strength(j) < limit && tint(j) < tintLimit)) continue
          seen[j] = 1
          near.push(j)
        }
    }
    const recolored = tinted >= 8 && most >= 2
    if (!recolored) {
      if (
        peak < limit ||
        (near.length < 3 && peak < 2.5) ||
        near.every(followsCurve) ||
        // A word that lies half a pixel off differs at every edge.
        nudged(a, b, width, height, place, usual) < limit
      ) {
        const { left, top, right, bottom } = place
        rejected.add(peak, left, top, right - left, bottom - top)
        continue
      }
    }
    for (const i of near) {
      const x = (i % across) * part
      const y = Math.floor(i / across) * part
      if (recolored && tint(i) >= tintLimit) {
        mark(found, x, y)
        continue
      }
      const least = 0.8 * Number(left[i])
      for (let v = Math.max(0, y - part); v < Math.min(height, y + 2 * part); v++)
        for (let u = Math.max(0, x - part); u < Math.min(width, x + 2 * part); u++) {
          const p = Number(a[v * width + u])
          const q = Number(b[v * width + u])
          if (p && q && Math.abs(p - q) > least) mark(found, u, v)
        }
    }
    found++
  }
  // Without the changes this is what the two pictures still differ by.
  return {
    level: middle(all, 0.8),
    match: middle(busy, 0.75),
    rejected,
    mark: (spare: number) => markOf(a, b, original, windows, usual, spare),
  }
}
