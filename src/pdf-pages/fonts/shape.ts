import type { Matrix } from '../../readers/pdf/pages.ts'
import type { Outline } from '../../text/outlines.ts'
import { glyphPath } from '../glyph.ts'
import type { Room } from '../path.ts'
import { Scanner } from '../scan.ts'

const columns = 5
const rows = 7
// Every glyph is stretched to the same area. Each cell of the grid then has the same pixels.
const cell = 16
export const width = columns * cell
export const height = rows * cell

/** What a glyph looks like. The box is in the units of the font, with the baseline at 0. */
export interface Shape {
  readonly left: number
  readonly right: number
  readonly bottom: number
  readonly top: number
  /** Separate parts, then the openings inside of them. An i is '20' and an o is '11'. */
  readonly form: string
  /** The share of ink in each cell of a grid over the box, from the top left. */
  readonly ink: Float32Array
}
export const blank: Shape = {
  left: 0,
  right: 0,
  bottom: 0,
  top: 0,
  form: '00',
  ink: new Float32Array(columns * rows),
}
type Box = Pick<Shape, 'left' | 'right' | 'bottom' | 'top'>

const stride = width + 2
const cells = new Uint8Array(stride * (height + 2))
const stack = new Int32Array(cells.length)
const sides = [1, -1, stride, -stride]
const around = [...sides, stride + 1, stride - 1, 1 - stride, -1 - stride]
/** Remove one connected area and return its size. */
function clear(start: number) {
  const value = cells[start]
  let count = 1,
    size = 0
  stack[0] = start
  cells[start] = 2
  while (count) {
    const at = stack[--count] ?? 0
    size++
    for (const step of value ? around : sides) {
      const next = at + step
      if (cells[next] !== value) continue
      cells[next] = 2
      stack[count++] = next
    }
  }
  return size
}

/** The mask has the coverage of a glyph that fills it from side to side. */
export function measure(mask: Uint8Array, { left, right, bottom, top }: Box): Shape {
  const ink = new Float32Array(columns * rows)
  cells.fill(0)
  for (let y = 0, p = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const v = mask[p++] ?? 0
      const i = Math.floor(y / cell) * columns + Math.floor(x / cell)
      ink[i] = (ink[i] ?? 0) + v / (255 * cell * cell)
      if (v > 85) cells[(y + 1) * stride + x + 1] = 1
    }
  // The empty frame joins everything outside of the glyph.
  clear(0)
  const counts = [0, 0]
  for (let i = 0; i < cells.length; i++) {
    const value = cells[i] ?? 0
    // Skip specks.
    if (value < 2 && clear(i) > 12) counts[value] = (counts[value] ?? 0) + 1
  }
  return { left, right, bottom, top, form: `${counts[1]}${counts[0]}`, ink }
}

/** The lines of a glyph for one look. Their memory is free again after it, but not their work. */
function linesOf(outline: Outline, m: Matrix, error: number, room: Room) {
  const { left } = room
  const lines = glyphPath(outline, m, error, room).fill(room)
  room.spend((left - room.left) / 256)
  room.left = left
  return lines
}
let scanner: Scanner | undefined
/** The box is cheap. The picture inside is only made when a letter could have this box. */
class Drawn implements Shape {
  private readonly outline: Outline
  private readonly room: Room
  private seen: Shape | undefined
  readonly left: number
  readonly right: number
  readonly bottom: number
  readonly top: number
  constructor(outline: Outline, room: Room, box: Box) {
    this.outline = outline
    this.room = room
    this.left = box.left
    this.right = box.right
    this.bottom = box.bottom
    this.top = box.top
  }
  get form() {
    return this.look().form
  }
  get ink() {
    return this.look().ink
  }
  private look() {
    this.seen ??= this.picture()
    return this.seen
  }
  private picture() {
    const { left, right, bottom, top } = this
    const room = this.room
    const x = width / (right - left),
      y = height / (top - bottom)
    const mask = new Uint8Array(width * height)
    try {
      // The room also limits how many glyphs one page can compare. A pixel is one of 50 steps.
      room.spend((width * height) / 50)
      scanner ??= new Scanner(width, height)
      scanner.work = 1 << 24
      scanner.scan(
        linesOf(this.outline, [x, 0, 0, -y, -left * x, top * y], 0.25, room),
        { x: 0, y: 0, width, height },
        mask,
      )
    } catch {
      // One damaged glyph does not stop the others. An empty picture is like no letter.
      mask.fill(0)
    }
    return measure(mask, this)
  }
}
/** Memory of an outline: two numbers and a flag for each point. */
export const outlineBytes = (outline: Outline) => 64 + outline.length * 17
export function shapeOf(outline: Outline, room: Room): Shape | undefined {
  if (!outline.length) return blank
  // The page goes down, the font goes up.
  const { left, right, top, bottom } = linesOf(outline, [1, 0, 0, 1, 0, 0], 0.01, room)
  room.take(outlineBytes(outline))
  // The space of some fonts is a single point.
  if (right - left <= 1e-3 || bottom - top <= 1e-3) return blank
  if (!(right - left < 50 && bottom - top < 50)) return
  return new Drawn(outline, room, { left, right, bottom: top, top: bottom })
}
