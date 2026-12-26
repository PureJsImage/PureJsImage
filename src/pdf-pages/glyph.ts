import type { Area } from '../engine/types.ts'
import type { Matrix } from '../readers/pdf/pages.ts'
import type { PathPoint } from '../svg/path.ts'
import type { Outline } from '../text/outlines.ts'
import { Edges, Path, point, type Room, reaches } from './path.ts'
import { Scanner } from './scan.ts'

const between = (a: PathPoint, b: PathPoint, t: number) => ({
  x: a.x + (b.x - a.x) * t,
  y: a.y + (b.y - a.y) * t,
})

/** The contours of a glyph in page pixels. TrueType has quadratic curves, CFF and Type 1 cubic ones. */
export function glyphPath(outline: Outline, m: Matrix, error: number, room: Room) {
  const path = new Path()
  const { x, y, flags, length } = outline
  room.take(64 * length)
  const at = (i: number) => point(m, Number(x[i]), Number(y[i]))
  const quadratic = (control: PathPoint, end: PathPoint) =>
    path.curve(
      between(path.current(), control, 2 / 3),
      between(end, control, 2 / 3),
      end,
      error,
      room,
    )
  for (let from = 0; from < length; ) {
    let to = from
    while (to < length - 1 && !(Number(flags[to]) & 2)) to++
    const count = to - from + 1
    let first = 0
    while (first < count && !(Number(flags[from + first]) & 1)) first++
    // A TrueType contour can consist of control points only. It then starts between two of them.
    const loose = first === count
    const start = loose ? between(at(to), at(from), 0.5) : at(from + first)
    path.move(start)
    let one: PathPoint | undefined, two: PathPoint | undefined
    for (let k = loose ? 0 : 1; k <= (loose ? count - 1 : count); k++) {
      const i = from + (((loose ? 0 : first) + k) % count),
        flag = Number(flags[i]),
        p = at(i)
      if (flag & 1) {
        if (one && two) path.curve(one, two, p, error, room)
        else if (one) quadratic(one, p)
        else path.line(p)
        one = two = undefined
      } else if (flag & 4) {
        if (one) two = p
        else one = p
      } else {
        if (one) quadratic(one, between(one, p, 0.5))
        one = p
      }
    }
    if (loose && one) quadratic(one, start)
    path.close()
    from = to + 1
  }
  return path
}

/** Bytes that a mask takes besides its pixels. */
const leastMask = 512
/** Sizes of a letter that are compared one by one. */
const mostSizes = 16
/** A letter with a mask has no lines of its own. */
const noLines = new Float64Array(0)

interface Known {
  readonly a: number
  readonly b: number
  readonly c: number
  readonly d: number
  readonly fraction: number
  readonly error: number
  shape: Edges | undefined
  /** Set when the letter is too large for a mask. */
  large: boolean
}

interface Bounds {
  left: number
  right: number
  top: number
  bottom: number
}

// A fill can share one mask at each quarter pixel. Keep the exact text matrix
// for advances and for paths that will be stroked or used as a clip.
export class Glyphs {
  private masks = new Map<Outline, Known[]>()
  private others = new Map<Outline, Map<string, Known>>()
  private boxes = new Map<Outline, Bounds>()
  private scanner = new Scanner(128, 128)
  private left = 4 << 20

  /**
   * Whether a letter can have a pixel in an area. A dense page has 100,000 letters, and a small part
   * of it only a few. The curves of a letter stay between their control points.
   */
  reaches(outline: Outline, matrix: Matrix, width: number, area: Area, pen: number) {
    let box = this.boxes.get(outline)
    if (!box) {
      // The box holds the start of the letter too, where its warnings begin.
      box = { left: 0, right: 0, top: 0, bottom: 0 }
      for (let i = 0; i < outline.length; i++) {
        const x = Number(outline.x[i])
        const y = Number(outline.y[i])
        box.left = Math.min(box.left, x)
        box.right = Math.max(box.right, x)
        box.top = Math.min(box.top, y)
        box.bottom = Math.max(box.bottom, y)
      }
      this.boxes.set(outline, box)
    }
    const left = Math.min(box.left, width)
    const right = Math.max(box.right, width)
    const [a, b, c, d, e, f] = matrix
    const x = e + (a * (left + right) + c * (box.top + box.bottom)) / 2
    const y = f + (b * (left + right) + d * (box.top + box.bottom)) / 2
    const wide = (Math.abs(a) * (right - left) + Math.abs(c) * (box.bottom - box.top)) / 2
    const high = (Math.abs(b) * (right - left) + Math.abs(d) * (box.bottom - box.top)) / 2
    return reaches(x - wide, y - high, x + wide, y + high, area, pen)
  }

  /** The mask of a letter at one size and one quarter of a pixel, or an empty entry for a new one. */
  private known(outline: Outline, [a, b, c, d]: Matrix, fraction: number, error: number): Known {
    let sizes = this.masks.get(outline)
    if (!sizes) {
      sizes = []
      this.masks.set(outline, sizes)
    }
    // Most letters stand at one or two sizes, so this is faster than a key of text.
    for (const one of sizes)
      if (
        one.fraction === fraction &&
        one.a === a &&
        one.b === b &&
        one.c === c &&
        one.d === d &&
        one.error === error
      )
        return one
    const made = { a, b, c, d, fraction, error, shape: undefined, large: false }
    if (sizes.length < mostSizes) {
      sizes.push(made)
      return made
    }
    const key = [a, b, c, d, fraction, error].join(',')
    const others = this.others.get(outline) ?? new Map<string, Known>()
    this.others.set(outline, others)
    const one = others.get(key) ?? made
    others.set(key, one)
    return one
  }

  /**
   * Make the mask of a letter outside of the drawn part. The first letter of a kind on the page makes
   * the mask for all others, so that every part of a page has the same pixels as the whole.
   */
  prepare(outline: Outline, matrix: Matrix, error: number, room: Room, height = 0) {
    if (this.left < leastMask) return
    const { shape, large } = this.known(outline, matrix, fractionOf(matrix, height), error)
    if (!shape && !large) this.fill(outline, matrix, error, room, height)
  }

  fill(outline: Outline, matrix: Matrix, error: number, room: Room, height = 0) {
    const [a, b, c, d, x, y] = matrix
    // Matrix products can put an integral baseline just below the pixel.
    const px = Math.floor(x + 1e-8),
      py = Math.floor(y + 1e-8)
    const fraction = fractionOf(matrix, height)
    const known = this.known(outline, matrix, fraction, error)
    let shape = known.shape
    if (!shape) {
      const path = glyphPath(outline, [a, b, c, d, px + fraction, py], error, room)
      shape = path.fill(room)
      const left = Math.floor(shape.left),
        top = Math.floor(shape.top)
      const width = Math.ceil(shape.right) - left,
        height = Math.ceil(shape.bottom) - top
      const cost = width * height + leastMask
      if (!shape.length || width > 128 || height > 128 || cost > this.left) {
        known.large = true
        return shape
      }
      this.left -= cost
      room.take(cost)
      const mask = new Uint8Array(width * height)
      this.scanner.scan(shape, { x: left, y: top, width, height }, mask)
      shape.mask = mask
      shape.left = left - px
      shape.right = shape.left + width
      shape.top = top - py
      shape.bottom = shape.top + height
      known.shape = shape
    }
    const copy = new Edges(noLines)
    copy.mask = shape.mask
    copy.length = shape.length
    copy.left = shape.left + px
    copy.right = shape.right + px
    copy.top = shape.top + py
    copy.bottom = shape.bottom + py
    return copy
  }
}

/** Large font boxes use a whole pixel as their origin, and others a quarter of one. */
function fractionOf([, , c, d, x]: Matrix, height: number) {
  // A math font can have ascenders and descenders several times the nominal size.
  const size = Math.hypot(c, d)
  if (size > 32 || size * height > 50) return 0
  return Math.floor((x - Math.floor(x + 1e-8) + 1e-8) * 4) / 4
}

// A substitute can have different side bearings. Include the advance and
// the outside of the stroke in the same warning as the filled outline.
export function strokeBounds(fill: Edges, stroke: Edges, [a, b, , , x, y]: Matrix, width: number) {
  return {
    left: Math.min(fill.left, stroke.left, x, x + a * width),
    right: Math.max(fill.right, stroke.right, x, x + a * width),
    top: Math.min(fill.top, stroke.top, y, y + b * width),
    bottom: Math.max(fill.bottom, stroke.bottom, y, y + b * width),
  }
}
