import type { Matrix } from '../readers/pdf/pages.ts'
import type { PathPoint } from '../svg/path.ts'
import type { Outline } from '../text/outlines.ts'
import { Edges, Path, point, type Room } from './path.ts'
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

// A fill can share one mask at each quarter pixel. Keep the exact text matrix
// for advances and for paths that will be stroked or used as a clip.
export class Glyphs {
  private masks = new Map<Outline, Map<string, Edges>>()
  private scanner = new Scanner(128, 128)
  private left = 4 << 20

  fill(outline: Outline, [a, b, c, d, x, y]: Matrix, error: number, room: Room, height = 0) {
    // Matrix products can put an integral baseline just below the pixel.
    const px = Math.floor(x + 1e-8),
      py = Math.floor(y + 1e-8)
    // Large font boxes use a whole pixel origin. A math font can have
    // ascenders and descenders several times the nominal size.
    const size = Math.hypot(c, d)
    const fraction = size > 32 || size * height > 50 ? 0 : Math.floor((x - px + 1e-8) * 4) / 4
    const key = [a, b, c, d, fraction, error].join(',')
    let sizes = this.masks.get(outline)
    let shape = sizes?.get(key)
    if (!shape) {
      const path = glyphPath(outline, [a, b, c, d, px + fraction, py], error, room)
      shape = path.fill(room)
      const left = Math.floor(shape.left),
        top = Math.floor(shape.top)
      const width = Math.ceil(shape.right) - left,
        height = Math.ceil(shape.bottom) - top
      const cost = width * height + 512
      if (!shape.length || width > 128 || height > 128 || cost > this.left) return shape
      this.left -= cost
      room.take(cost)
      const mask = new Uint8Array(width * height)
      this.scanner.scan(shape, { x: left, y: top, width, height }, mask)
      shape.mask = mask
      shape.left = left - px
      shape.right = shape.left + width
      shape.top = top - py
      shape.bottom = shape.top + height
      sizes ??= new Map()
      sizes.set(key, shape)
      this.masks.set(outline, sizes)
    }
    const copy = new Edges()
    copy.mask = shape.mask
    copy.length = shape.length
    copy.left = shape.left + px
    copy.right = shape.right + px
    copy.top = shape.top + py
    copy.bottom = shape.bottom + py
    return copy
  }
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
