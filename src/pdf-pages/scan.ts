import type { Area } from '../readers/pdf/pixels.ts'
import { bound } from '../readers/pdf/syntax.ts'
import type { Edges } from './path.ts'

export type Extent = Pick<Edges, 'left' | 'top' | 'right' | 'bottom'>
export interface Clip {
  shape: Edges
  parent: Clip | undefined
  /** The box that this clip and its parents leave visible. Read it with `extent`. */
  box?: Extent
}
const everything: Extent = { left: -Infinity, top: -Infinity, right: Infinity, bottom: Infinity }
export const intersect = (a: Extent, b: Extent): Extent => ({
  left: Math.max(a.left, b.left),
  top: Math.max(a.top, b.top),
  right: Math.min(a.right, b.right),
  bottom: Math.min(a.bottom, b.bottom),
})
export function extent(clip: Clip | undefined): Extent {
  const open: Clip[] = []
  let c = clip
  for (; c && !c.box; c = c.parent) open.push(c)
  let box = c?.box ?? everything
  for (let next = open.pop(); next; next = open.pop()) {
    box = intersect(box, next.shape)
    next.box = box
  }
  return box
}
export interface Group {
  /** The box around all marks. A group with its own paint has none. */
  extent?: Extent
  paint?: import('./layers.ts').Paint
  marks: Mark[]
  isolated: boolean
  knockout: boolean
  scratch: number
}
export interface SoftMask {
  shape: Edges
  group: Group
  background: number | undefined
  transfer: Uint8Array | undefined
}
export interface Mark {
  blend?: number
  ais?: boolean
  soft?: SoftMask
  group?: Group
  shape: Edges
  clip: Clip | undefined
  color: number
  opacity: number
  picture?: import('./pictures.ts').Picture
}

const samples = 8
// Add the change in coverage at a span endpoint. The prefix sum gives the area
// covered in each column. Only the first and last pixels have fractional width.
function endpoint(row: Float64Array, x: number, sign: number) {
  const i = Math.floor(x)
  row[i] = Number(row[i]) + sign * (1 - (x - i))
  row[i + 1] = Number(row[i + 1]) + sign * (x - i)
}

export class Scanner {
  work = 600_000_000
  row: Float64Array
  heads: Int32Array
  links = new Int32Array(32)
  active = new Int32Array(32)
  hits = new Float64Array(32)
  constructor(width: number, rows: number) {
    this.row = new Float64Array(width + 2)
    this.heads = new Int32Array(rows)
  }
  spend(n: number) {
    this.work -= n
    bound(this.work >= 0)
  }
  // Return a tightly bounded mask within a band. Each edge enters the
  // active set once and leaves it after its last sample.
  bounds(shape: Extent, area: Area) {
    const x = Math.max(area.x, Math.floor(shape.left)),
      y = Math.max(area.y, Math.floor(shape.top))
    const width = Math.min(area.x + area.width, Math.ceil(shape.right)) - x,
      height = Math.min(area.y + area.height, Math.ceil(shape.bottom)) - y
    if (width <= 0 || height <= 0) return
    return { x, y, width, height }
  }
  scan(shape: Edges, area: Area, mask: Uint8Array) {
    const box = this.bounds(shape, area)
    if (!box) return
    const { x, y, width, height } = box
    const { data, length, odd } = shape
    const n = length / 5
    this.spend(n + width * height)
    if (shape.mask) {
      const stride = shape.right - shape.left
      let p = (y - shape.top) * stride + x - shape.left
      if (stride === width) mask.set(shape.mask.subarray(p, p + width * height))
      else
        for (let j = 0; j < height; j++, p += stride)
          mask.set(shape.mask.subarray(p, p + width), j * width)
      return { x, y, width, height }
    }
    // A rectangle has exactly two opposite vertical edges. Integrating
    // them directly preserves all 256 levels even on a horizontal rule.
    if (shape.rectangle) {
      for (let j = 0; j < height; j++) {
        const dy = Math.min(y + j + 1, shape.bottom) - Math.max(y + j, shape.top)
        const start = j * width
        mask.fill(Math.round(255 * dy), start, start + width)
        mask[start] = Math.round(
          255 * dy * (Math.min(x + 1, shape.right) - Math.max(x, shape.left)),
        )
        if (width > 1)
          mask[start + width - 1] = Math.round(255 * dy * Math.min(1, shape.right - x - width + 1))
      }
      return box
    }
    if (this.links.length < n) {
      this.links = new Int32Array(n)
      this.active = new Int32Array(n)
      this.hits = new Float64Array(n)
    }
    const { heads, links, active, hits, row } = this
    heads.fill(-1, 0, height)
    for (let i = 0; i < length; i += 5) {
      const start = Math.max(0, Math.floor(Number(data[i + 1])) - y)
      if (start >= height || Number(data[i + 3]) <= y) continue
      links[i / 5] = Number(heads[start])
      heads[start] = i
    }
    let count = 0
    for (let j = 0; j < height; j++) {
      for (let i = Number(heads[j]); i >= 0; i = Number(links[i / 5])) active[count++] = i
      row.fill(0, 0, width + 2)
      this.spend(count * samples)
      for (let s = 0; s < samples; s++) {
        const at = y + j + (s + 0.5) / samples
        let m = 0,
          live = 0
        for (let k = 0; k < count; k++) {
          const i = Number(active[k])
          if (at >= Number(data[i + 3])) continue
          active[live++] = i
          const dy = at - Number(data[i + 1])
          if (dy < 0) continue
          const u = Math.min(width, Math.max(0, Number(data[i]) - x + dy * Number(data[i + 2])))
          // Sort by x. The low bit carries the direction.
          hits[m++] = Math.round(u * 65536) * 2 + (Number(data[i + 4]) > 0 ? 1 : 0)
        }
        count = live
        if (m > 16) hits.subarray(0, m).sort()
        else
          for (let i = 1; i < m; i++) {
            const v = Number(hits[i])
            let k = i
            while (k && Number(hits[k - 1]) > v) {
              hits[k] = Number(hits[k - 1])
              k--
            }
            hits[k] = v
          }
        let winding = 0
        for (let i = 0; i < m; i++) {
          const v = Number(hits[i]),
            old = winding
          winding = odd ? 1 - winding : winding + (v & 1 ? 1 : -1)
          if (!old || !winding) endpoint(row, Math.floor(v / 2) / 65536, old ? -1 : 1)
        }
      }
      let sum = 0
      for (let k = 0; k < width; k++) {
        sum += Number(row[k])
        mask[j * width + k] = Math.round(sum * (255 / samples))
      }
    }
    return box
  }
}

const covers = ({ left, top, right, bottom, rectangle }: Edges, area: Area) =>
  left <= area.x &&
  top <= area.y &&
  right >= area.x + area.width &&
  bottom >= area.y + area.height &&
  rectangle

/** Write the coverage of a clip. The result is false when the clip leaves the whole area visible. */
export function clipBand(
  scanner: Scanner,
  clip: Clip,
  area: Area,
  mask: Uint8Array,
  coverage: Uint8Array,
) {
  const n = area.width * area.height
  let used = false
  for (let entry: Clip | undefined = clip; entry; entry = entry.parent) {
    scanner.spend(1)
    if (covers(entry.shape, area)) continue
    if (!used) coverage.fill(255, 0, n)
    used = true
    scanner.spend(n)
    const box = scanner.scan(entry.shape, area, mask)
    if (!box) {
      coverage.fill(0, 0, n)
      return true
    }
    const left = box.x - area.x,
      top = box.y - area.y
    coverage.fill(0, 0, top * area.width)
    for (let j = 0, k = 0; j < box.height; j++) {
      const start = (top + j) * area.width
      coverage.fill(0, start, start + left)
      for (let i = start + left; i < start + left + box.width; i++, k++)
        coverage[i] = Math.round((Number(coverage[i]) * Number(mask[k])) / 255)
      coverage.fill(0, start + left + box.width, start + area.width)
    }
    coverage.fill(0, (top + box.height) * area.width, n)
  }
  return used
}
