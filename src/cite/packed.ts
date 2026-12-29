import type { Rgb } from './pixels.ts'
import type { Plane } from './rules.ts'

/** Pixels in runs of the same color. A page of text takes about a fortieth of its memory. */
export interface Packed {
  readonly width: number
  readonly height: number
  /** A count below 128 stands before that many colors and one more. A larger one repeats a color. */
  readonly runs: Uint8Array
}

const mostRun = 128

/** Nothing when the runs would take more than half of the memory, as in a scan. */
export function packed({ data, width, height }: Rgb): Packed | undefined {
  const runs = new Uint8Array(data.length >> 1)
  const end = data.length
  let to = 0
  /** Where the count of the open list of colors stands. */
  let list = -1
  for (let at = 0; at < end; ) {
    const [r, g, b] = [data[at], data[at + 1], data[at + 2]]
    let next = at + 3
    const last = Math.min(end, at + 3 * mostRun)
    while (next < last && data[next] === r && data[next + 1] === g && data[next + 2] === b)
      next += 3
    const count = (next - at) / 3
    if (to + 4 > runs.length) return
    if (count > 1) {
      runs[to++] = 126 + count
      list = -1
    } else if (list < 0 || runs[list] === 127) {
      list = to
      runs[to++] = 0
    } else runs[list] = (runs[list] ?? 0) + 1
    runs[to++] = r ?? 0
    runs[to++] = g ?? 0
    runs[to++] = b ?? 0
    at = next
  }
  return { width, height, runs: runs.slice(0, to) }
}

function unpacked({ runs, width, height }: Packed): Rgb {
  const data = new Uint8Array(3 * width * height)
  for (let from = 0, to = 0; from < runs.length; ) {
    const count = runs[from++] ?? 0
    if (count < 128) {
      const size = 3 * (count + 1)
      data.set(runs.subarray(from, from + size), to)
      from += size
      to += size
      continue
    }
    const [r, g, b] = [runs[from] ?? 0, runs[from + 1] ?? 0, runs[from + 2] ?? 0]
    from += 3
    const end = to + 3 * (count - 126)
    if (r === g && g === b) data.fill(r, to, end)
    else
      for (let at = to; at < end; at += 3) {
        data[at] = r
        data[at + 1] = g
        data[at + 2] = b
      }
    to = end
  }
  return { data, width, height }
}

export const colorsOf = (rgb: Rgb | Packed): Rgb => ('runs' in rgb ? unpacked(rgb) : rgb)

const lightOf = (r: number, g: number, b: number) => (77 * r + 150 * g + 29 * b) >> 8

/** The brightness of each pixel. Packed colors do not take the memory of a whole page for it. */
export function grayOf(rgb: Rgb | Packed): Plane {
  const { width, height } = rgb
  const gray = new Uint8Array(width * height)
  if (!('runs' in rgb)) {
    const { data } = rgb
    // Four white pixels cover three whole words in RGB and one in gray, in either byte order.
    const words =
      data.byteOffset % 4
        ? undefined
        : new Uint32Array(data.buffer, data.byteOffset, data.length >> 2)
    const out = new Uint32Array(gray.buffer, 0, gray.length >> 2)
    let i = 0,
      from = 0
    if (words) {
      for (let k = 0; k < out.length; k++) {
        const p = k * 3
        if (words[p] === 0xffffffff && words[p + 1] === 0xffffffff && words[p + 2] === 0xffffffff) {
          out[k] = 0xffffffff
          i += 4
          from += 12
        } else {
          for (let j = 0; j < 4; j++, from += 3)
            gray[i++] = lightOf(data[from] ?? 0, data[from + 1] ?? 0, data[from + 2] ?? 0)
        }
      }
    }
    for (; i < gray.length; i++, from += 3)
      gray[i] = lightOf(data[from] ?? 0, data[from + 1] ?? 0, data[from + 2] ?? 0)
    return { width, height, data: gray }
  }
  const { runs } = rgb
  for (let from = 0, to = 0; from < runs.length; ) {
    const count = runs[from++] ?? 0
    const [colors, times] = count < 128 ? [count + 1, 1] : [1, count - 126]
    for (let i = 0; i < colors; i++, from += 3) {
      const light = lightOf(runs[from] ?? 0, runs[from + 1] ?? 0, runs[from + 2] ?? 0)
      if (times === 1) gray[to++] = light
      else {
        gray.fill(light, to, to + times)
        to += times
      }
    }
  }
  return { width, height, data: gray }
}
