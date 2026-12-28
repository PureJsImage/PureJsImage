import type { Area } from '../engine/types.ts'
import { full, longGap, mostRun } from './cover.ts'
import { Edges, type Room } from './path.ts'
import { type Extent, Scanner } from './scan.ts'

/** So many full pixels are worth a run of their own. */
const leastFull = 4
/** Pixels that are scanned at once. */
const mostPixels = 1 << 20
/** A shape that knows its pixels has no lines. */
const noLines = new Float64Array(0)

/** Turns the lines of long shapes into covered pixels, which take much less memory on a map. */
export class Packer {
  private readonly region: Area
  private readonly room: Room
  private readonly scanner: Scanner
  private readonly mask: Uint8Array
  private readonly height: number
  private out = new Uint8Array(1 << 16)

  constructor(region: Area, room: Room) {
    this.region = region
    this.room = room
    this.height = Math.max(1, Math.min(region.height, Math.floor(mostPixels / region.width)))
    room.take(region.width * (this.height + 8))
    this.scanner = new Scanner(region.width, this.height, room.steps)
    this.mask = new Uint8Array(region.width * this.height)
  }

  /**
   * The same shape with less memory, or the shape itself when its lines take less. Pixels outside of
   * `clip` stay empty. A large shape that a clip hides would cost much work for nothing.
   */
  pack(shape: Edges, clip: Extent): Edges {
    const region = this.region,
      room = this.room,
      scanner = this.scanner,
      mask = this.mask
    const seen = scanner.bounds(clip, region)
    const box = seen && scanner.bounds(shape, seen)
    if (!box) return shape
    const { x, y, width, height } = box
    const rows = new Int32Array(height + 1)
    const most = shape.data.byteLength - rows.byteLength
    const before = scanner.work
    let n = 0
    for (let top = 0; top < height && n < most; top += this.height) {
      const count = Math.min(this.height, height - top)
      scanner.scan(shape, { x, y: y + top, width, height: count }, mask)
      for (let j = 0; j < count && n < most; j++) {
        rows[top + j] = n
        n = this.row(j * width, Number(scanner.from[j]), Number(scanner.to[j]), n)
      }
    }
    room.painted += before - scanner.work
    if (n >= most) return shape
    rows[height] = n
    const small = new Edges(noLines)
    small.cover = { x, y, rows, data: this.out.slice(0, n) }
    // The number of its lines, so that it is not empty and no rectangle.
    small.length = 5
    small.left = shape.left
    small.right = shape.right
    small.top = shape.top
    small.bottom = shape.bottom
    room.left += shape.taken
    small.taken = n + rows.byteLength
    room.take(small.taken)
    return small
  }

  /** Add one row of the mask, and return the end of the data. */
  private row(start: number, from: number, to: number, n: number) {
    const mask = this.mask
    let last = 0
    for (let k = from; k < to; ) {
      if (!mask[start + k]) {
        k++
        continue
      }
      const most = Math.min(to, k + mostRun)
      let end = k
      while (end < most && mask[start + end] === 255) end++
      const isFull = end - k >= leastFull
      if (!isFull) while (end < most && mask[start + end]) end++
      if (this.out.length < n + 5 + mostRun) {
        const more = new Uint8Array(2 * this.out.length)
        more.set(this.out)
        this.out = more
      }
      const { out } = this
      const gap = k - last
      if (gap < longGap) out[n++] = gap
      else {
        out[n++] = longGap
        out[n++] = gap >> 16
        out[n++] = gap >> 8
        out[n++] = gap
      }
      out[n++] = (end - k) | (isFull ? full : 0)
      if (!isFull) for (let i = k; i < end; i++) out[n++] = Number(mask[start + i])
      last = k = end
    }
    return n
  }
}
