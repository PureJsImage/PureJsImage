import type { Matrix } from '../readers/pdf/pages.ts'
import type { PathPoint } from '../svg/path.ts'
import type { Outline } from '../text/outlines.ts'
import { Path, point, type Room } from './path.ts'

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
