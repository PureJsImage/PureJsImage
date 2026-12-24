import { middle } from './light.ts'
import { byte, type Small } from './small.ts'

const block = 32

/** How much of its neighbors `from` needs in each pixel to become as soft as `to`. */
function softer(from: Uint8Array, to: Uint8Array, width: number, height: number) {
  const parts: number[] = []
  const details: number[] = []
  for (let top = 1; top + block < height; top += block)
    for (let left = 1; left + block < width; left += block) {
      let both = 0
      let power = 0
      for (let y = top; y < top + block; y += 2)
        for (let i = y * width + left, end = i + block; i < end; i++) {
          const v = Number(from[i])
          const bend =
            Number(from[i - 1]) +
            Number(from[i + 1]) +
            Number(from[i - width]) +
            Number(from[i + width]) -
            4 * v
          both += (Number(to[i]) - v) * bend
          power += bend * bend
        }
      parts.push(both / Math.max(1, power))
      details.push(power)
    }
  const enough = Math.max(block * block * 50, middle(details, 0.6))
  return middle(parts.filter((_, i) => Number(details[i]) >= enough))
}

function soften(data: Uint8Array, out: Uint8Array, width: number, height: number, share: number) {
  for (let y = 0, i = 0; y < height; y++)
    for (let x = 0; x < width; x++, i++) {
      const v = Number(data[i])
      if (v === 0) {
        out[i] = 0
        continue
      }
      const left = x > 0 ? Number(data[i - 1]) : 0
      const right = x + 1 < width ? Number(data[i + 1]) : 0
      const top = y > 0 ? Number(data[i - width]) : 0
      const bottom = y + 1 < height ? Number(data[i + width]) : 0
      let bend = 0
      // A neighbor that is missing changes nothing.
      if (left > 0) bend += left - v
      if (right > 0) bend += right - v
      if (top > 0) bend += top - v
      if (bottom > 0) bend += bottom - v
      // Never below 0, so this rounds.
      out[i] = v + share * bend + 0.5
    }
}

/** Give both pictures the same sharpness. `softened` is above 0 when the first one was sharper. */
export function evenSharpness(a: Uint8Array, b: Uint8Array, width: number, height: number) {
  const pair = { a, b, softened: 0 }
  let spare: Uint8Array = new Uint8Array(a.length)
  for (let i = 0; i < 6; i++) {
    const first = softer(pair.a, pair.b, width, height)
    const second = softer(pair.b, pair.a, width, height)
    const share = Math.min(0.2, Math.max(first, second))
    if (share < 0.02) break
    const sharper = first > second ? 'a' : 'b'
    const data = pair[sharper]
    soften(data, spare, width, height, share)
    pair[sharper] = spare
    spare = data
    pair.softened += first > second ? share : -share
  }
  return pair
}

/** The usual value in `b` for each value in `a`. Zero means that a sample is missing. */
export function curveOf(a: Uint8Array, b: Uint8Array, step: number, enough: number) {
  const levels = 256 / step
  const counts = new Uint32Array(levels * 256)
  const all = new Uint32Array(levels)
  for (let i = 0; i < a.length; i++) {
    const p = Number(a[i])
    const q = Number(b[i])
    if (!p || !q) continue
    const level = Math.floor(p / step)
    const at = level * 256 + q
    counts[at] = Number(counts[at]) + 1
    all[level] = Number(all[level]) + 1
  }
  const from: number[] = []
  const to: number[] = []
  for (let level = 0; level < levels; level++) {
    let left = Number(all[level])
    if (left < enough) continue
    left /= 2
    let value = 0
    while (left > 0) left -= Number(counts[level * 256 + value++])
    from.push((level + 0.5) * step - 0.5)
    to.push(value - 1)
  }
  // Straight lines between the known levels. Outside of them the last difference stays.
  const curve = new Float32Array(256)
  for (let v = 1, k = 0; v < 256; v++) {
    while (k + 1 < from.length && Number(from[k + 1]) < v) k++
    const p = from[k]
    const next = from[k + 1]
    const value = Number(to[k])
    if (p === undefined) curve[v] = v
    else if (next === undefined || v < p) curve[v] = v + value - p
    else curve[v] = value + ((Number(to[k + 1]) - value) * (v - p)) / (next - p)
  }
  return curve
}

/**
 * The second picture can be darker in the shadows only. Follow the usual change of each brightness.
 * Strong colors have their own, because red ink does not follow gray lines.
 */
export function evenTones(small: Small, a: Uint8Array, b: Uint8Array, strong: Uint8Array) {
  const plain = b.slice()
  const colored = b.slice()
  for (let y = 0, i = 0; y < small.height; y++)
    for (let x = 0, line = (y >> 3) * small.across; x < small.width; x++, i++)
      if (strong[line + (x >> 3)]) plain[i] = 0
      else colored[i] = 0
  // The light is even already. What is far from it is a new area, such as a gray box.
  const near = (value: number, v: number) => byte(Math.max(v - 20, Math.min(v + 20, value)))
  const curve = curveOf(a, plain, 4, 100).map(near)
  const colors = curveOf(a, colored, 4, 100).map(near)
  for (let i = 0; i < a.length; i++)
    if (a[i]) a[i] = Number((colored[i] ? colors : curve)[Number(a[i])])
}
