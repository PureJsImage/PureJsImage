import type { Panel } from './panel.ts'
import type { Area, Size } from './types.ts'

const luma = (red: number, green: number, blue: number) =>
  0.299 * red + 0.587 * green + 0.114 * blue

/** Pixels of the surroundings that are read to find the light and the shift. */
const samples = 6000

function middle(values: Float32Array, share = 0.5) {
  values.sort()
  return values[Math.min(values.length - 1, Math.floor(share * values.length))] ?? 0
}

/** Means over `side` x `side` pixels, so that both pictures are equally soft. */
function blurred(input: Panel, { width, height }: Size, side: number): Panel {
  const reach = side >> 1
  if (!reach) return input
  let from = input
  for (const [length, count, along, across] of [
    [width, height, 3, width * 3],
    [height, width, width * 3, 3],
  ] as const) {
    const to = new Float32Array(from.length)
    for (let line = 0; line < count; line++)
      for (let c = 0; c < 3; c++) {
        const start = line * across + c
        let sum = 0
        let present = 0
        const add = (i: number, sign: number) => {
          if (i < 0 || i >= length) return
          const value = Number(from[start + i * along])
          if (Number.isNaN(value)) return
          sum += sign * value
          present += sign
        }
        for (let i = 0; i < reach; i++) add(i, 1)
        for (let i = 0; i < length; i++) {
          add(i + reach, 1)
          add(i - reach - 1, -1)
          const at = start + i * along
          to[at] = present && !Number.isNaN(Number(from[at])) ? sum / present : Number.NaN
        }
      }
    from = to
  }
  return from
}

/** What the first picture needs to look like the second one. */
interface Light {
  readonly gain: number
  readonly offsets: readonly [number, number, number]
  /** Both pictures have colors, or none of them. */
  readonly colors: boolean
}

/** The brightness of the pixels around the place, and of all pixels when few are left. */
function around(first: Panel, second: Panel, size: Size, box: Area | undefined) {
  const { width, height } = size
  const list = (skip: Area | undefined) => {
    const found: number[] = []
    const step = Math.max(1, Math.floor((width * height) / samples)) | 1
    for (let i = 0; i < width * height; i += step) {
      const x = i % width
      const y = Math.floor(i / width)
      if (skip && x >= skip.x && y >= skip.y && x < skip.x + skip.width && y < skip.y + skip.height)
        continue
      if (!Number.isNaN(Number(first[3 * i])) && !Number.isNaN(Number(second[3 * i]))) found.push(i)
    }
    return found
  }
  const outside = list(box)
  const all = box ? list(undefined) : outside
  return outside.length < Math.max(100, all.length / 10) ? all : outside
}

const at = (panel: Panel, i: number) =>
  luma(Number(panel[3 * i]), Number(panel[3 * i + 1]), Number(panel[3 * i + 2]))

function lightOf(first: Panel, second: Panel, places: readonly number[]): Light {
  let used = places
  let gain = 1
  for (let round = 0; round < 2; round++) {
    let p = 0
    let q = 0
    let pp = 0
    let qq = 0
    let pq = 0
    for (const i of used) {
      const [a, b] = [at(first, i), at(second, i)]
      p += a
      q += b
      pp += a * a
      qq += b * b
      pq += a * b
    }
    const n = Math.max(1, used.length)
    const [v, w, both] = [pp / n - (p / n) ** 2, qq / n - (q / n) ** 2, pq / n - (p * q) / n / n]
    const alike = both / Math.sqrt(v * w + 1e-9)
    // Without texture that both share, only the brightness can be compared.
    if (v > 16 && w > 16 && Math.abs(alike) > 0.5)
      gain = Math.sign(both) * Math.max(0.35, Math.min(3, Math.sqrt(w / v)))
    const apart = Float32Array.from(places, (i) => at(second, i) - gain * at(first, i))
    const usual = middle(apart.slice())
    const limit = 8 + 2 * middle(apart.map((value) => Math.abs(value - usual)))
    used = places.filter((_, k) => Math.abs(Number(apart[k]) - usual) <= limit)
  }
  const offset = (c: number) =>
    middle(
      Float32Array.from(places, (i) => Number(second[3 * i + c]) - gain * Number(first[3 * i + c])),
    )
  const offsets = [offset(0), offset(1), offset(2)] as const
  const colorful = (panel: Panel) =>
    middle(
      Float32Array.from(places, (i) =>
        Math.max(
          Math.abs(Number(panel[3 * i]) - Number(panel[3 * i + 1])),
          Math.abs(Number(panel[3 * i + 2]) - Number(panel[3 * i + 1])),
        ),
      ),
      0.98,
    ) > 6
  // A gray copy of a color picture is not a change of color.
  const colors = colorful(first) === colorful(second)
  return { gain, offsets, colors }
}

/** A small shift of the second picture that makes the surroundings fit best. */
function shiftOf(
  first: Panel,
  second: Panel,
  { width, height }: Size,
  places: readonly number[],
  light: Light,
  reach: number,
) {
  const [red, green, blue] = light.offsets
  const offset = luma(red, green, blue)
  const cost = (dx: number, dy: number) => {
    let sum = 0
    let count = 0
    for (const i of places) {
      const x = (i % width) + dx
      const y = Math.floor(i / width) + dy
      if (x < 0 || y < 0 || x >= width || y >= height) continue
      const apart = at(second, y * width + x) - light.gain * at(first, i) - offset
      if (Number.isNaN(apart)) continue
      sum += Math.min(60, Math.abs(apart))
      count++
    }
    return count > places.length / 2 ? sum / count : Number.POSITIVE_INFINITY
  }
  let best = { x: 0, y: 0, cost: cost(0, 0) }
  const start = best.cost
  for (let step = Math.max(1, reach >> 1); step >= 1; step = step === 1 ? 0 : step >> 1)
    for (let moved = true; moved; ) {
      moved = false
      const { x, y } = best
      for (let k = 0; k < 9; k++) {
        const [dx, dy] = [x + ((k % 3) - 1) * step, y + (Math.floor(k / 3) - 1) * step]
        if (Math.max(Math.abs(dx), Math.abs(dy)) > reach) continue
        const next = cost(dx, dy)
        if (next >= best.cost - 0.01) continue
        best = { x: dx, y: dy, cost: next }
        moved = true
      }
    }
  return best.cost < 0.9 * start ? best : { x: 0, y: 0 }
}

/**
 * The second picture minus the first one, without the light, the contrast and the small shift that
 * the surroundings show. Zero where the rest is no larger than usual. `soft` is the size of a pixel
 * of the coarser picture, and `box` the place that is not used to measure the light.
 */
export function difference(
  first: Panel,
  second: Panel,
  size: Size,
  box: Area | undefined,
  soft: number,
): Float32Array {
  const { width, height } = size
  const side = Math.max(1, Math.round(soft)) | 1
  const [a, b] = [blurred(first, size, side), blurred(second, size, side)]
  const output = new Float32Array(width * height)
  const places = around(a, b, size, box)
  if (!places.length) return output
  const before = lightOf(a, b, places)
  const { x: dx, y: dy } = shiftOf(a, b, size, places, before, Math.min(12, Math.ceil(1.5 * soft)))
  let moved = b
  if (dx || dy) {
    moved = new Float32Array(b.length).fill(Number.NaN)
    for (let y = Math.max(0, -dy); y < Math.min(height, height - dy); y++)
      for (let x = Math.max(0, -dx); x < Math.min(width, width - dx); x++) {
        const from = ((y + dy) * width + x + dx) * 3
        moved.set(b.subarray(from, from + 3), (y * width + x) * 3)
      }
  }
  const usable = places.filter((i) => !Number.isNaN(Number(moved[3 * i])))
  const { gain, offsets, colors } = dx || dy ? lightOf(a, moved, usable) : before
  const lit = new Float32Array(a.length)
  for (let i = 0; i < lit.length; i++) lit[i] = gain * Number(a[i]) + Number(offsets[i % 3])
  // An edge that lies a part of a pixel off is not a change, so each picture is also compared with
  // what is next to the pixel in the other one.
  const reach = Math.max(1, Math.round(0.6 * soft))
  const [low, high] = [ranged(lit, size, reach, -1), ranged(lit, size, reach, 1)]
  const [under, over] = [ranged(moved, size, reach, -1), ranged(moved, size, reach, 1)]
  const bright = new Float32Array(width * height)
  const color = new Float32Array(width * height)
  const apart = [0, 0, 0]
  for (let i = 0; i < output.length; i++)
    for (const back of [false, true]) {
      for (let c = 0, k = 3 * i; c < 3; c++, k++)
        apart[c] = back
          ? Math.max(Number(under[k]), Math.min(Number(over[k]), Number(lit[k]))) - Number(lit[k])
          : Number(moved[k]) - Math.max(Number(low[k]), Math.min(Number(high[k]), Number(moved[k])))
      const [red = 0, green = 0, blue = 0] = apart
      const change = luma(red, green, blue)
      if (Number.isNaN(change)) continue
      if (Math.abs(change) > Math.abs(Number(bright[i]))) bright[i] = change
      if (colors)
        color[i] = Math.max(
          Number(color[i]),
          Math.abs(red - change),
          Math.abs(green - change),
          Math.abs(blue - change),
        )
    }
  const rest = (values: Float32Array) =>
    middle(
      Float32Array.from(usable, (i) => Math.abs(Number(values[i]))),
      0.9,
    )
  const floor = Math.max(10, Math.min(30, 2 * rest(bright)))
  const colorFloor = Math.max(14, Math.min(30, 2 * rest(color)))
  const full = Math.max(80, 2.5 * floor)
  for (let i = 0; i < output.length; i++) {
    const light = Number(bright[i])
    const strength = Math.abs(light)
    if (strength > floor && strength >= Number(color[i]))
      output[i] = Math.sign(light) * (0.35 + (0.65 * Math.min(full, strength)) / full)
    else if (Number(color[i]) > colorFloor)
      output[i] = 0.35 + (0.65 * Math.min(full, Number(color[i]))) / full
  }
  return output
}

/** The smallest or the largest value within `reach` pixels. */
function ranged(input: Panel, { width, height }: Size, reach: number, sign: 1 | -1): Panel {
  if (!reach) return input
  let from = input
  for (const [length, count, along, across] of [
    [width, height, 3, width * 3],
    [height, width, width * 3, 3],
  ] as const) {
    const to = new Float32Array(from.length)
    for (let line = 0; line < count; line++)
      for (let c = 0; c < 3; c++)
        for (let i = 0; i < length; i++) {
          let most = Number.NaN
          const start = line * across + c
          const end = Math.min(length - 1, i + reach)
          for (let k = Math.max(0, i - reach); k <= end; k++) {
            const value = Number(from[start + k * along])
            if (!(sign * value <= sign * most) && !Number.isNaN(value)) most = value
          }
          to[start + i * along] = most
        }
    from = to
  }
  return from
}
