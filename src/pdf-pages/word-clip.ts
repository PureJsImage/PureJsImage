import type { Matrix } from '../readers/pdf/pages.ts'
import type { Value } from '../readers/pdf/syntax.ts'
import type { PathPoint } from '../svg/path.ts'
import { point, type Room } from './path.ts'
import { TextClip } from './text-clip.ts'

const longest = 512
const sizes: Readonly<Record<string, number>> = { m: 2, l: 2, v: 4, y: 4, re: 4, c: 6 }
const pieces = 8

/** A clip that keeps its outline. It can tell which letters it cuts. */
export class WordClip extends TextClip {
  // Most paths never become clips. Keep their steps in the same two lists, without new objects.
  private readonly steps: string[] = []
  private readonly numbers: number[] = []
  private count = 0
  private used = 0
  /** Four numbers for each line on the page. Missing if the path is too long. */
  private outline: Float64Array | undefined
  /** The bounds are the clip itself. */
  private exact = false

  override clear() {
    super.clear()
    this.count = this.used = 0
  }
  override add(op: string, args: Value[], matrix: Matrix) {
    if (this.count < longest) {
      this.steps[this.count] = op
      const size = sizes[op] ?? 0
      for (let i = 0; i < size; i++) {
        const value = args[i]
        this.numbers[this.used++] = typeof value === 'number' ? value : 0
      }
    }
    this.count++
    if (op !== 'h') super.add(op, args, matrix)
  }

  /** Read the steps as lines on the page. Close each part, as a clip does. */
  finish(matrix: Matrix, room: Room) {
    this.exact = this.rectangles < 2 || (this.rectangles === 2 && this.odd && !!this.hole)
    if (this.exact || this.count > longest) return
    const lines: number[] = []
    const { steps, numbers } = this
    let at = 0
    let last = { x: 0, y: 0 },
      first = last
    const line = (p: PathPoint) => {
      if (p.x !== last.x || p.y !== last.y) lines.push(last.x, last.y, p.x, p.y)
      last = p
    }
    const move = (p: PathPoint) => {
      first = last = p
    }
    const next = () => point(matrix, numbers[at++] ?? 0, numbers[at++] ?? 0)
    for (let i = 0; i < this.count; i++) {
      const op = steps[i]
      if (op === 'm' || op === 're' || op === 'h') line(first)
      if (op === 'h') continue
      if (op === 're') {
        const [a = 0, b = 0, w = 0, h = 0] = numbers.slice(at, at + 4)
        at += 4
        move(point(matrix, a, b))
        line(point(matrix, a + w, b))
        line(point(matrix, a + w, b + h))
        line(point(matrix, a, b + h))
        continue
      }
      if (op === 'm') {
        move(next())
        continue
      }
      if (op === 'l') {
        line(next())
        continue
      }
      const from = last
      const one = op === 'v' ? from : next()
      const two = next()
      const end = op === 'y' ? two : next()
      for (let k = 1; k <= pieces; k++) {
        const t = k / pieces,
          s = 1 - t
        const a = s * s * s,
          b = 3 * s * s * t,
          c = 3 * s * t * t,
          d = t * t * t
        line({
          x: a * from.x + b * one.x + c * two.x + d * end.x,
          y: a * from.y + b * one.y + c * two.y + d * end.y,
        })
      }
    }
    line(first)
    room.take(lines.length * 8)
    this.outline = Float64Array.from(lines)
    this.exact = this.box()
  }
  /** Many programs draw a rectangle with four lines. */
  private box() {
    const lines = this.outline
    if (lines?.length !== 16) return false
    const near = (a: number, b: number) => Math.abs(a - b) < 0.05
    for (let i = 0; i < 16; i += 2) {
      const x = lines[i] ?? 0,
        y = lines[i + 1] ?? 0
      if (!near(x, this.left) && !near(x, this.right)) return false
      if (!near(y, this.top) && !near(y, this.bottom)) return false
      if (i % 4 && !near(x, lines[i - 2] ?? 0) && !near(y, lines[i - 1] ?? 0)) return false
    }
    return true
  }

  /** Compare a box inside of the bounds with the clip. */
  look(left: number, top: number, right: number, bottom: number, room: Room) {
    if (this.exact) return 'inside'
    const lines = this.outline
    if (!lines) return 'cut'
    room.spend(lines.length >> 6)
    const x = (left + right) / 2,
      y = (top + bottom) / 2
    let turns = 0,
      crossings = 0
    for (let i = 0; i < lines.length; i += 4) {
      const x0 = lines[i] ?? 0,
        y0 = lines[i + 1] ?? 0,
        x1 = lines[i + 2] ?? 0,
        y1 = lines[i + 3] ?? 0
      if (y0 <= y !== y1 <= y && x0 + ((y - y0) / (y1 - y0)) * (x1 - x0) > x) {
        turns += y1 > y0 ? 1 : -1
        crossings++
      }
      if (
        Math.max(x0, x1) <= left ||
        Math.min(x0, x1) >= right ||
        Math.max(y0, y1) <= top ||
        Math.min(y0, y1) >= bottom
      )
        continue
      // The line meets the box if two corners are on different sides of it.
      const dx = x1 - x0,
        dy = y1 - y0
      const a = dx * (top - y0) - dy * (left - x0),
        b = dx * (top - y0) - dy * (right - x0),
        c = dx * (bottom - y0) - dy * (left - x0),
        d = dx * (bottom - y0) - dy * (right - x0)
      if (Math.min(a, b, c, d) < 0 && Math.max(a, b, c, d) > 0) return 'cut'
    }
    return (this.odd ? crossings & 1 : turns) ? 'inside' : 'outside'
  }
}
