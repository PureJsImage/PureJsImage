import type { Matrix } from '../readers/pdf/pages.ts'
import type { Value } from '../readers/pdf/syntax.ts'

/** A shape of the size of a check box, in pixels of the grid. */
export interface Square {
  readonly left: number
  readonly top: number
  readonly right: number
  readonly bottom: number
  /** A form field says itself whether it is chosen. */
  readonly chosen?: boolean
}

/** The sides of check boxes, in points. */
const least = 4.5
const most = 24
/** A page with more small squares is a drawing. */
const mostSquares = 1200
/** Bytes of paths that are looked at. A form has a few thousand of them, and a map has millions. */
const mostBytes = 1 << 18

/**
 * Small squares and circles among the paths of a page. Only their bounds are kept. The drawing says
 * later whether one is a check box.
 */
export class Squares {
  readonly found: Square[] = []
  private readonly scale: number
  private bytes = mostBytes
  private left = Infinity
  private low = Infinity
  private right = -Infinity
  private high = -Infinity
  /** `scale` is the number of pixels for each point. */
  constructor(scale: number) {
    this.scale = scale
  }
  private to(x: number, y: number) {
    if (x < this.left) this.left = x
    if (x > this.right) this.right = x
    if (y < this.low) this.low = y
    if (y > this.high) this.high = y
  }
  /** The end of a part of a path. */
  finish([a, b, c, d, e, f]: Matrix) {
    const { left, low, right, high } = this
    this.left = this.low = Infinity
    this.right = this.high = -Infinity
    if (!(right > left && high > low)) return
    const width = Math.abs(a) * (right - left) + Math.abs(c) * (high - low)
    const height = Math.abs(b) * (right - left) + Math.abs(d) * (high - low)
    const side = Math.max(width, height)
    if (
      side > most * this.scale ||
      Math.min(width, height) < Math.max(least * this.scale, 0.75 * side)
    )
      return
    const x = (a * (left + right) + c * (low + high)) / 2 + e
    const y = (b * (left + right) + d * (low + high)) / 2 + f
    this.keep({
      left: x - width / 2,
      top: y - height / 2,
      right: x + width / 2,
      bottom: y + height / 2,
    })
  }
  keep(square: Square) {
    if (this.found.length <= mostSquares) this.found.push(square)
  }
  field({ left, top, right, bottom }: Square, chosen: boolean | undefined) {
    this.keep({ left, top, right, bottom, ...(chosen === undefined ? {} : { chosen }) })
  }
  get isDrawing() {
    return this.found.length > mostSquares
  }
  /** A step of a path, or the command that paints it. */
  add(op: string, args: readonly Value[], m: Matrix) {
    if (op === 'm' || op === 're') this.finish(m)
    const [x, y, w, h] = args
    if (op === 're') {
      if (typeof x !== 'number' || typeof y !== 'number') return
      if (typeof w !== 'number' || typeof h !== 'number') return
      this.to(x, y)
      this.to(x + w, y + h)
      this.finish(m)
      return
    }
    for (let i = 0; i + 1 < args.length; i += 2) {
      const [u, v] = [args[i], args[i + 1]]
      if (typeof u === 'number' && typeof v === 'number') this.to(u, v)
    }
  }
  /** A box can be a picture too. It fills the unit square. */
  picture(m: Matrix) {
    this.left = this.low = 0
    this.right = this.high = 1
    this.finish(m)
  }
  /** Look at the part that `passPaths` found to be plain numbers and commands. */
  passed(b: Uint8Array, from: number, to: number, m: Matrix) {
    this.bytes -= to - from
    if (this.bytes < 0 || this.isDrawing) return
    const numbers = [0, 0, 0, 0, 0, 0]
    let n = 0
    for (let p = from; p < to; ) {
      let c = b[p] ?? 0
      if (c <= 32) {
        p++
        continue
      }
      if (c < 58) {
        const negative = c === 45
        if (negative || c === 43) c = b[++p] ?? 0
        let value = 0
        for (; c >= 48 && c < 58; c = b[++p] ?? 0) value = value * 10 + c - 48
        if (c === 46) {
          let unit = 0.1
          for (c = b[++p] ?? 0; c >= 48 && c < 58; c = b[++p] ?? 0) {
            value += (c - 48) * unit
            unit /= 10
          }
        }
        numbers[n++ % 6] = negative ? -value : value
        continue
      }
      const [x = 0, y = 0, w = 0, h = 0, u = 0, v = 0] = numbers
      const next = b[p + 1] ?? 0
      if (c === 109 || (c === 114 && next === 101)) this.finish(m)
      if (c === 114 && next === 101) {
        this.to(x, y)
        this.to(x + w, y + h)
        this.finish(m)
      } else if (c === 109 || c === 108) this.to(x, y)
      else if (c === 99 || c === 118 || c === 121) {
        this.to(x, y)
        this.to(w, h)
        if (c === 99) this.to(u, v)
      } else if (
        c === 83 ||
        c === 115 ||
        c === 102 ||
        c === 70 ||
        c === 110 ||
        c === 66 ||
        c === 98
      )
        this.finish(m)
      n = 0
      for (p++; (b[p] ?? 0) > 32; p++);
    }
  }
}
