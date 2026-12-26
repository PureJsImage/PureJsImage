import { throwIfAborted } from '../../abort.ts'
import type { File } from '../../readers/pdf/file.ts'
import { type Matrix, multiply } from '../../readers/pdf/pages.ts'
import { bound, type Dict } from '../../readers/pdf/syntax.ts'
import { bands } from '../bands.ts'
import type { PageFontOptions, Type3Procedure } from '../font.ts'
import { Room } from '../path.ts'
import { program } from '../program.ts'
import { blank, height, measure, type Shape, width } from './shape.ts'

/** Steps for all glyphs together. A whole page can take 600 million. */
const most = 80_000_000
const across = 200
const down = 640
const x0 = 50
const y0 = 480

export type Painter = ReturnType<typeof procedures>
/** Draw the small programs of Type 3 glyphs. They hold curves or a picture of the letter. */
export function procedures(
  file: File,
  root: Dict,
  page: Dict,
  options: PageFontOptions,
  { steps, bytes }: Room,
) {
  let left = Math.min(most, steps)
  async function paint(glyph: Type3Procedure, to: Matrix, width: number, height: number) {
    const room = new Room(left, bytes)
    const { budget } = file
    const { tokens, bytes: unread } = budget
    const region = { x: 0, y: 0, width, height }
    const leaf = {
      node: new Map([['Contents', glyph.content]]),
      res: glyph.resources ?? page,
      matrix: multiply(to, glyph.matrix),
      size: [width, height] as const,
    }
    try {
      const { marks, notes } = await program(file, root, leaf, region, room, options)
      // Do not judge a glyph that lost a part.
      bound(!notes.length)
      const dataset = await bands(marks, region, 0xffffff, room, options.signal)
      const mask = new Uint8Array(width * height)
      for await (const block of dataset.readPlane({ displayAxes: ['x', 'y'], fixedIndices: [] })) {
        const { y, data } = block
        for (let i = 0; i < data.length / 3; i++) mask[y * width + i] = 255 - (data[i * 3] ?? 0)
        block.release?.()
      }
      return mask
    } finally {
      // A glyph that fails has used its steps too. Room counts 40 for a token and 50 for a line.
      left = Math.min(budget.tokens * 40, room.remaining * 50) - 80_000
      // The page goes on with its own budget.
      budget.tokens = tokens
      budget.bytes = unread
    }
  }
  /** The size is the widest advance of the font. It gives the scale of a first look. */
  return async (glyph: Type3Procedure, size: number): Promise<Shape | undefined> => {
    if (left <= 0 || !(size > 0)) return
    try {
      const scale = 100 / size
      const mask = await paint(glyph, [scale, 0, 0, -scale, x0, y0], across, down)
      let l = across,
        r = 0,
        t = down,
        b = 0
      for (let i = 0; i < mask.length; i++) {
        if ((mask[i] ?? 0) < 86) continue
        const x = i % across,
          y = Math.floor(i / across)
        l = Math.min(l, x)
        r = Math.max(r, x + 1)
        t = Math.min(t, y)
        b = Math.max(b, y + 1)
      }
      if (r <= l) return blank
      // The rest of a larger glyph is outside of this view.
      if (!l || !t || r === across || b === down) return
      const u = width / (r - l),
        v = height / (b - t)
      const close: Matrix = [scale * u, 0, 0, -scale * v, (x0 - l) * u, (y0 - t) * v]
      return measure(await paint(glyph, close, width, height), {
        left: (l - x0) / scale,
        right: (r - x0) / scale,
        bottom: (y0 - b) / scale,
        top: (y0 - t) / scale,
      })
    } catch {
      throwIfAborted(options.signal)
      return
    }
  }
}
