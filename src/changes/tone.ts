import { half, type Planes } from './planes.ts'

/** How light changed: `gain * v ** gamma + offset` for red, green and blue, from 0 to 1. */
export interface Tone {
  readonly gain: number
  readonly gamma: number
  readonly offset: number
}

/** From here on, light that was too bright for the file can hide in a channel. */
const white = 247

const clip = (v: number) => (v < 0 ? 0 : v > 255 ? 255 : v)

/** The new value of each of the 256 levels. Light above white is lost. */
export function curveOf({ gain, gamma, offset }: Tone) {
  return Float32Array.from({ length: 256 }, (_, i) =>
    clip(255 * (gain * (i / 255) ** gamma + offset)),
  )
}

/** The range of the brightness in a small square around a pixel. */
function range({ data, width }: Planes, i: number) {
  let low = 255
  let high = 0
  for (let row = i - width; row <= i + 2 * width; row += width)
    for (let at = row - 1; at < row + 3; at++) {
      const v = data[at] ?? 0
      if (v < low) low = v
      if (v > high) high = v
    }
  return high - low
}

/** For each level of the first picture the usual level at the same places of the second one. */
function levels(grid: Planes, drawn: Planes, inside: Uint8Array) {
  // Next to an edge the sharpness of the pictures counts more than their light.
  const [flat, any] = [new Uint32Array(65536), new Uint32Array(65536)]
  const { width, height } = grid
  const across = half(width)
  const step = 2 * Math.max(1, Math.round(Math.sqrt((width * height) / 600_000)))
  let [plain, all] = [0, 0]
  for (let y = 2; y < height - 3; y += step)
    for (let x = 2; x < width - 3; x += step) {
      if (!inside[(y >> 2) * Math.ceil(width / 4) + (x >> 2)]) continue
      const i = y * width + x
      const c = (y >> 1) * across + (x >> 1)
      const mean = ({ data }: Planes) =>
        ((data[i] ?? 0) +
          (data[i + 1] ?? 0) +
          (data[i + width] ?? 0) +
          (data[i + width + 1] ?? 0)) /
        4
      const from = mean(drawn)
      const to = mean(grid)
      const b = ((drawn.blue[c] ?? 0) - 128) / 0.564
      const r = ((drawn.red[c] ?? 0) - 128) / 0.713
      const q = ((grid.blue[c] ?? 0) - 128) / 0.564
      const p = ((grid.red[c] ?? 0) - 128) / 0.713
      const g = (-0.299 * r - 0.114 * b) / 0.587
      const h = (-0.299 * p - 0.114 * q) / 0.587
      const even = range(grid, i) + range(drawn, i) < 20
      for (let k = 0; k < 3; k++) {
        const one = from + (k ? (k === 1 ? g : b) : r)
        const two = to + (k ? (k === 1 ? h : q) : p)
        const at = (Math.round(clip(one)) << 8) | Math.round(clip(two))
        any[at] = (any[at] ?? 0) + 1
        if (even) flat[at] = (flat[at] ?? 0) + 1
      }
      all++
      if (even) plain++
    }
  return usualLevels(plain > 1000 || plain > 0.3 * all ? flat : any)
}

/** The usual second level for each first one, from the count of each pair. */
export function usualLevels(counts: Uint32Array) {
  const usual = new Float32Array(256).fill(-1)
  const weight = new Float32Array(256)
  for (let level = 0; level < 256; level++) {
    const row = counts.subarray(level << 8, (level + 1) << 8)
    let n = 0
    for (let i = 0; i < 256; i++) n += row[i] ?? 0
    if (n < 12) continue
    let seen = 0
    let i = 0
    while (i < 255 && seen + (row[i] ?? 0) < n / 2) seen += row[i++] ?? 0
    usual[level] = i
    // A large area of one color counts no more than ten levels of a photo. The ends of the scale
    // also hold everything that was brighter or darker than the file can say.
    weight[level] = Math.min(1, n / 400) * (level > 3 && level < white ? 1 : 0.1)
  }
  return { usual, weight }
}

/** Fits the curve through the usual levels. Levels that do not fit are left out: they can be an edit. */
export function toneOf({
  usual,
  weight,
}: ReturnType<typeof usualLevels>): Tone & { readonly apart: number } {
  let best: Tone & { apart: number } = { gain: 1, gamma: 1, offset: 0, apart: Infinity }
  for (const start of [1, 0.8, 1.25, 0.6, 1.6]) {
    let [gain, gamma, offset] = [start, 1, 0]
    const limits = [40, 24, 14, 9, 6, 6, 6, 6]
    for (const limit of limits) {
      const m = new Float64Array(9)
      const v = new Float64Array(3)
      for (let i = 0; i < 256; i++) {
        const to = usual[i] ?? -1
        if (to < 0) continue
        const curved = gain * (i / 255) ** gamma
        const wanted = 255 * (curved + offset)
        if ((wanted > 253 && to > 250) || (wanted < 2 && to < 5)) continue
        const apart = to - wanted
        const scaled = apart / limit
        if (Math.abs(scaled) >= 1) continue
        const w = (weight[i] ?? 0) * (1 - scaled * scaled) ** 2
        const row = [(255 * curved) / gain, i ? 255 * curved * Math.log(i / 255) : 0, 255]
        for (let j = 0; j < 3; j++) {
          for (let k = 0; k < 3; k++)
            m[3 * j + k] = (m[3 * j + k] ?? 0) + w * (row[j] ?? 0) * (row[k] ?? 0)
          v[j] = (v[j] ?? 0) + w * apart * (row[j] ?? 0)
        }
      }
      // No change is the most likely answer, and an offset the least likely one.
      const hold = [2000, 2000, 60000]
      const now = [gain - 1, gamma - 1, offset]
      for (let j = 0; j < 3; j++) {
        m[4 * j] = (m[4 * j] ?? 0) + (hold[j] ?? 0)
        v[j] = (v[j] ?? 0) - (hold[j] ?? 0) * (now[j] ?? 0)
      }
      const [a = 0, b = 0, c = 0, d = 0, e = 0, f = 0, g = 0, h = 0, i = 0] = m
      const [p = 0, q = 0, r = 0] = v
      const det = a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g)
      if (!(Math.abs(det) > 1e-9)) break
      gain += (p * (e * i - f * h) - b * (q * i - f * r) + c * (q * h - e * r)) / det
      gamma += (a * (q * i - f * r) - p * (d * i - f * g) + c * (d * r - q * g)) / det
      offset += (a * (e * r - q * h) - b * (d * r - q * g) + p * (d * h - e * g)) / det
      gain = Math.max(0.1, Math.min(6, gain))
      gamma = Math.max(0.25, Math.min(4, gamma))
    }
    const curve = curveOf({ gain, gamma, offset })
    let [sum, all] = [0, 0]
    for (let i = 0; i < 256; i++) {
      if ((usual[i] ?? -1) < 0) continue
      const w = weight[i] ?? 0
      sum += w * Math.min(12, Math.abs((usual[i] ?? 0) - (curve[i] ?? 0)))
      all += w
    }
    const apart = sum / Math.max(1e-6, all)
    if (apart < best.apart - 0.2) best = { gain, gamma, offset, apart }
    if (best.apart < 1.5) break
  }
  return best
}

/** Gives the drawn picture the light of the other one, and says what that light is. */
export function relight(grid: Planes, drawn: Planes, inside: Uint8Array) {
  const tone = toneOf(levels(grid, drawn, inside))
  const curve = curveOf(tone)
  let most = 0
  for (let i = 0; i < 256; i += 5) most = Math.max(most, Math.abs((curve[i] ?? 0) - i))
  if (most < 2) return tone
  const { width, height, data, blue, red } = drawn
  const across = half(width)
  // What was lost in white or black of one picture can still be there in the other one.
  const [bright, dark] = [curve[white - 5] ?? 255, curve[6] ?? 0]
  const level = (v: number, other: number) =>
    v >= white
      ? Math.max(bright, other)
      : v <= 3
        ? Math.min(dark, other)
        : (curve[Math.round(v)] ?? 0)
  for (let y = 0; y < height; y += 2)
    for (let x = 0, c = (y >> 1) * across; x < width; x += 2, c++) {
      const b = ((blue[c] ?? 0) - 128) / 0.564
      const r = ((red[c] ?? 0) - 128) / 0.713
      const g = (-0.299 * r - 0.114 * b) / 0.587
      const q = ((grid.blue[c] ?? 0) - 128) / 0.564
      const p = ((grid.red[c] ?? 0) - 128) / 0.713
      const h = (-0.299 * p - 0.114 * q) / 0.587
      let sumBlue = 0
      let sumRed = 0
      let n = 0
      for (let v = y; v < Math.min(height, y + 2); v++)
        for (let u = x, i = v * width + x; u < Math.min(width, x + 2); u++, i++) {
          const l = data[i] ?? 0
          const m = grid.data[i] ?? 0
          const nr = level(clip(l + r), clip(m + p))
          const ng = level(clip(l + g), clip(m + h))
          const nb = level(clip(l + b), clip(m + q))
          const light = 0.299 * nr + 0.587 * ng + 0.114 * nb
          data[i] = light + 0.5
          sumBlue += nb - light
          sumRed += nr - light
          n++
        }
      blue[c] = clip(128.5 + (0.564 * sumBlue) / n)
      red[c] = clip(128.5 + (0.713 * sumRed) / n)
    }
  return tone
}
