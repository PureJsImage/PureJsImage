import type { Area } from '../engine/types.ts'
import { ImageError, limitExceeded } from '../errors.ts'
import type { Matrix } from '../readers/pdf/pages.ts'
import { type Budget, bad, bound } from '../readers/pdf/syntax.ts'
import type { PathPoint } from '../svg/path.ts'
import { type StrokeStyle, strokeContours } from '../svg/stroke.ts'
import type { Cover } from './cover.ts'

export const identity: Matrix = [1, 0, 0, 1, 0, 0]
export function inverse([a, b, c, d, x, y]: Matrix): Matrix | undefined {
  const det = a * d - b * c
  if (!det) return
  return [d / det, -b / det, -c / det, a / det, (c * y - d * x) / det, (b * x - a * y) / det]
}
export function point([a, b, c, d, e, f]: Matrix, x: number, y: number) {
  const u = a * x + c * y + e,
    v = b * x + d * y + f
  bound(Math.abs(u) <= 1e10 && Math.abs(v) <= 1e10)
  return { x: u, y: v }
}

/**
 * Whether a shape with these bounds can have a pixel in an area. Lines can move to whole pixels, and
 * `pen` is the room that a line around the shape needs. Bounds that are no usable numbers count as
 * inside, so that the drawing reports them.
 */
export function reaches(
  left: number,
  top: number,
  right: number,
  bottom: number,
  area: Area,
  pen = 0,
) {
  const more = pen + 2
  const apart =
    right + more < area.x ||
    left - more > area.x + area.width ||
    bottom + more < area.y ||
    top - more > area.y + area.height
  return !apart || !(Math.max(-left, -top, right, bottom) <= 1e10)
}
/** The room that a pen needs around the middle of its line, with pointed corners. */
export function penRoom({ width, matrix: [a, b, c, d], miterLimit }: Pen) {
  const scale = Math.max(Math.hypot(a, b), Math.hypot(c, d))
  return Math.max(1, width * scale) * Math.max(1.5, miterLimit)
}

const million = 1_000_000
const count = (n: number) => Math.floor(n).toLocaleString('en-US')
/** Drawing in parts does not help when the commands of a page are the problem. */
export function tooManySteps(steps: number, painting: boolean): never {
  throw limitExceeded(
    `This page reaches the work limit of ${count(steps)} drawing steps. ${painting ? 'Draw a smaller region or width, or raise' : 'Raise'} maxPageSteps in "limits".`,
  )
}
/**
 * The work and the memory that one page can use. A step is about one pixel of a plain shape, 3 to
 * 8 ns. Everything else costs a number of these steps. A blended pixel or the color of a gradient
 * takes several times as long for its steps, so the limit bounds the time only roughly.
 */
export class Room {
  readonly steps: number
  readonly bytes: number
  left: number
  /** Dashes, segments of strokes, clips and letters. Each costs about 50 steps. */
  remaining: number
  /** Lines of a map. */
  lines: number
  /** Work for painting cached pattern cells. A gradient in a cell can cost 200 steps per pixel. */
  cells: number
  /** Steps of painting that are done before the first row is read. */
  painted = 0
  constructor(steps = 600 * million, bytes = 128 << 20) {
    this.steps = steps
    this.bytes = this.left = bytes
    this.remaining = steps / 50
    this.lines = steps / 50
    this.cells = steps / 6
  }
  /** Set the work for reading the commands of the page. */
  budget(budget: Budget) {
    budget.tokens = this.steps / 40
    budget.bytes = Math.max(1, this.steps) * 0.9
  }
  spend(count: number) {
    this.remaining -= count
    if (this.remaining < 0) tooManySteps(this.steps, false)
  }
  take(bytes: number) {
    this.left -= bytes
    if (this.left < 0) this.full()
  }
  full(): never {
    throw limitExceeded(
      `This page needs more than its limit of ${count(this.bytes)} working bytes. Draw a smaller region or width, or raise maxWorkingBytes in "limits".`,
    )
  }
}

// Edges run from top to bottom. Keep their original direction for the winding rule.
export class Edges {
  mask: Uint8Array | undefined
  /** The covered pixels of a long shape, in place of its lines. */
  cover: Cover | undefined
  data: Float64Array
  length = 0
  /** Bytes that the lines took from the page's room. */
  taken = 0
  left = Infinity
  right = -Infinity
  top = Infinity
  bottom = -Infinity
  odd = false
  constructor(data = new Float64Array(10)) {
    this.data = data
  }
  // Tables often use narrow filled rectangles for their borders.
  // Match the same rule drawn with a pen. The rectangle scanner only
  // reads the bounds, so leave the original path for strokes and clips.
  snapRule() {
    const w = this.right - this.left,
      h = this.bottom - this.top
    if (!w || !h || Math.min(w, h) > 4 || Math.max(w, h) < 8) return
    this.left = Math.round(this.left)
    this.top = Math.round(this.top)
    this.right = Math.max(this.left + 1, Math.round(this.right))
    this.bottom = Math.max(this.top + 1, Math.round(this.bottom))
  }
  get rectangle() {
    const d = this.data
    return (
      !this.mask &&
      this.length === 10 &&
      d[2] === 0 &&
      d[7] === 0 &&
      d[1] === d[6] &&
      d[3] === d[8] &&
      d[4] !== d[9]
    )
  }
  contour(points: PathPoint[], matrix: Matrix, room: Room) {
    let last = points.at(-1) ?? bad()
    if (matrix !== identity) last = point(matrix, last.x, last.y)
    for (let p of points) {
      if (matrix !== identity) p = point(matrix, p.x, p.y)
      if (p.y !== last.y) {
        const up = p.y < last.y
        const a = up ? p : last,
          b = up ? last : p
        const i = this.length
        if (i === this.data.length) {
          room.take(i * 8)
          this.taken += i * 8
          const more = new Float64Array(i * 2)
          more.set(this.data)
          this.data = more
        }
        this.left = Math.min(this.left, a.x, b.x)
        this.right = Math.max(this.right, a.x, b.x)
        this.top = Math.min(this.top, a.y)
        this.bottom = Math.max(this.bottom, b.y)
        this.data[i] = a.x
        this.data[i + 1] = a.y
        this.data[i + 2] = (b.x - a.x) / (b.y - a.y)
        this.data[i + 3] = b.y
        this.data[i + 4] = up ? -1 : 1
        this.length += 5
      }
      last = p
    }
  }
  /** Give back the spare end of the lines. Maps can have 100,000 small shapes. */
  trim(room: Room) {
    const spare = 8 * (this.data.length - this.length)
    if (!this.taken || spare < 64) return
    this.data = this.data.slice(0, this.length)
    this.taken -= spare
    room.left += spare
  }
}
export type Pen = { -readonly [K in keyof StrokeStyle]: StrokeStyle[K] } & {
  width: number
  matrix: Matrix
  adjust: boolean
}
export class Path {
  parts: PathPoint[][] = []
  closed = new Set<number>()
  /** Bytes of the points. They are free again after the path is painted. */
  taken = 0
  take(room: Room, bytes: number) {
    room.take(bytes)
    this.taken += bytes
  }
  current() {
    return this.parts.at(-1)?.at(-1) ?? bad()
  }
  move(p: PathPoint) {
    this.parts.push([p])
  }
  line(p: PathPoint) {
    if (this.closed.has(this.parts.length - 1)) this.move(this.current())
    const part = this.parts.at(-1) ?? bad()
    part.push(p)
  }
  close() {
    const part = this.parts.at(-1)
    if (part && !this.closed.has(this.parts.length - 1)) {
      part.push(part[0] ?? bad())
      this.closed.add(this.parts.length - 1)
    }
  }
  curve(b: PathPoint, c: PathPoint, d: PathPoint, error: number, room: Room, depth = 0) {
    const a = this.current()
    // Second differences bound the distance from the chord, even at a cusp.
    const bend = Math.max(
      Math.abs(a.x - 2 * b.x + c.x),
      Math.abs(a.y - 2 * b.y + c.y),
      Math.abs(b.x - 2 * c.x + d.x),
      Math.abs(b.y - 2 * c.y + d.y),
    )
    if (bend <= error) {
      this.take(room, 64)
      this.line(d)
      return
    }
    bound(depth < 20)
    const ab = middle(a, b),
      bc = middle(b, c),
      cd = middle(c, d),
      left = middle(ab, bc),
      right = middle(bc, cd)
    this.curve(ab, left, middle(left, right), error, room, depth + 1)
    this.curve(right, cd, d, error, room, depth + 1)
  }
  /** Whether any of it can have a pixel in an area. */
  reaches(area: Area, pen = 0) {
    let left = Infinity,
      top = Infinity,
      right = -Infinity,
      bottom = -Infinity
    for (const part of this.parts)
      for (const { x, y } of part) {
        if (!(x >= left)) left = x
        if (!(x <= right)) right = x
        if (!(y >= top)) top = y
        if (!(y <= bottom)) bottom = y
      }
    return left === Infinity ? false : reaches(left, top, right, bottom, area, pen)
  }
  fill(room: Room, odd = false) {
    const edges = new Edges()
    edges.odd = odd
    for (const part of this.parts) edges.contour(part, identity, room)
    edges.trim(room)
    return edges
  }
  stroke(room: Room, pen: Pen, text = false) {
    const edges = new Edges()
    const [a, b, c, d] = pen.matrix
    const scale = Math.max(Math.hypot(a, b), Math.hypot(c, d))
    const back = inverse(pen.matrix)
    if (!back || !scale) return edges
    // Stroke adjustment aligns horizontal and vertical runs. Rounding a
    // whole sloping contour to one pixel can obscure the map below it.
    const align = !pen.adjust || orthogonal(this.parts)
    const thin = !pen.width || (!text && pen.width * scale < 1 && align)
    const device = thin || (a * a + b * b === c * c + d * d && a * c + b * d === 0)
    const segment = this.parts.length === 1 ? this.parts[0] : undefined
    const rule =
      !text &&
      segment?.length === 2 &&
      (segment[0]?.x === segment[1]?.x || segment[0]?.y === segment[1]?.y)
    const adjust = thin || (((pen.adjust && align) || rule) && device)
    let width = thin ? 1 : device ? pen.width * scale : pen.width
    if (rule && device && !thin && !pen.adjust) {
      const [p, q] = segment
      if (p && q) {
        const center = p.x === q.x ? p.x : p.y
        width = Math.max(1, Math.round(center + width / 2) - Math.round(center - width / 2))
      }
    } else if (adjust) width = Math.max(1, Math.round(width))
    // Opposite sides of a thin frame can cover different numbers of pixels.
    if (
      !text &&
      device &&
      (!thin || pen.adjust) &&
      width < 2 &&
      !pen.dash.length &&
      pen.join === 'miter' &&
      pen.miterLimit >= Math.SQRT2 &&
      segment &&
      this.closed.has(0) &&
      isRectangle(segment)
    ) {
      const p = segment[0] ?? bad(),
        q = segment[2] ?? bad()
      const x = Math.min(p.x, q.x),
        y = Math.min(p.y, q.y)
      const r = Math.max(p.x, q.x),
        t = Math.max(p.y, q.y)
      if (r - x > 2 && t - y > 2) {
        const side = (inset: number) => {
          const left = Math.round(x + inset)
          const top = Math.round(y + inset)
          return rectangle(
            identity,
            left,
            top,
            Math.round(r - inset) - left,
            Math.round(t - inset) - top,
          )
        }
        const frame = side(-width / 2)
        frame.parts.push(...side(width / 2).parts)
        return frame.fill(room, true)
      }
    }
    const paths = device
      ? this.parts
      : this.parts.map((part) => part.map((p) => point(back, p.x, p.y)))
    // Snap the center of an adjusted rule so both edges land between pixels.
    if (adjust) {
      const edge = thin && pen.width ? pen.width * scale : width
      const shift = (n: number) => Math.round(n - edge / 2) + width / 2
      for (const part of paths) {
        const p = part[0],
          q = part[1]
        if (!p || !q || part.length !== 2) continue
        if (p.x === q.x) {
          part[0] = { x: shift(p.x), y: p.y }
          part[1] = { x: shift(p.x), y: q.y }
        } else if (p.y === q.y) {
          part[0] = { x: p.x, y: shift(p.y) }
          part[1] = { x: q.x, y: shift(p.y) }
        }
      }
    }
    try {
      strokeContours(paths, width, this.closed, pen, device ? scale : 1, room, (part) =>
        edges.contour(part, device ? identity : pen.matrix, room),
      )
    } catch (error) {
      if (error instanceof ImageError && error.message.includes('SVG')) {
        bound(error.code !== 'LIMIT_EXCEEDED')
        bad()
      }
      throw error
    }
    edges.trim(room)
    return edges
  }
}
function middle(a: PathPoint, b: PathPoint) {
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }
}
export function rectangle(matrix: Matrix, x: number, y: number, w: number, h: number) {
  const path = new Path()
  path.move(point(matrix, x, y))
  path.line(point(matrix, x + w, y))
  path.line(point(matrix, x + w, y + h))
  path.line(point(matrix, x, y + h))
  path.close()
  return path
}

function orthogonal(parts: PathPoint[][]) {
  for (const points of parts) {
    let last = points[0]
    for (let i = 1; i < points.length; i++) {
      const p = points[i]
      if (last && p && p.x !== last.x && p.y !== last.y) return false
      last = p
    }
  }
  return true
}
function isRectangle(points: PathPoint[]) {
  if (points.length < 5 || points.length > 6) return false
  const [a, b, c, d, e] = points
  if (!a || !b || !c || !d || !e || e.x !== a.x || e.y !== a.y) return false
  return (
    (a.x === b.x && b.y === c.y && c.x === d.x && d.y === a.y) ||
    (a.y === b.y && b.x === c.x && c.y === d.y && d.x === a.x)
  )
}
