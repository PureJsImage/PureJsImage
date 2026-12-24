import { Canvas } from '../blocks/results/canvas.ts'
import { lengthOf, line } from './arrange.ts'
import { difference } from './difference.ts'
import { drawPanel, type Panel } from './panel.ts'
import type { Area, Arrangement, Patch, Row, Size } from './types.ts'

const green = [0, 200, 70] as const
const yellow = [230, 170, 0] as const
const red = [214, 39, 40] as const
const blue = [31, 86, 180] as const
type Rgb = readonly [number, number, number]

function frame(canvas: Canvas, { x, y, width, height }: Area, color: Rgb) {
  for (const edge of [
    { x, y, width, height: 1 },
    { x, y: y + height - 1, width, height: 1 },
    { x, y, width: 1, height },
    { x: x + width - 1, y, width: 1, height },
  ])
    canvas.fill(edge, ...color)
}

/** The box of a row in pixels of its panels, with a little room so that nothing is covered. */
function boxIn({ view, box, zoom, flipped }: Row, { width, height }: Size): Area {
  const from = flipped ? view.y + view.height - box.y - box.height : box.y - view.y
  const x = Math.max(0, Math.floor((box.x - view.x) * zoom) - 3)
  const y = Math.max(0, Math.floor(from * zoom) - 3)
  return {
    x,
    y,
    width: Math.min(width, Math.ceil((box.x - view.x + box.width) * zoom) + 3) - x,
    height: Math.min(height, Math.ceil((from + box.height) * zoom) + 3) - y,
  }
}

function paint(canvas: Canvas, panel: Panel, { width, height }: Size, x: number, y: number) {
  for (let row = 0, from = 0; row < height; row++)
    for (
      let column = 0, to = ((y + row) * canvas.width + x) * 3;
      column < width;
      column++, to += 3
    ) {
      if (Number.isNaN(Number(panel[from]))) {
        from += 3
        continue
      }
      for (let c = 0; c < 3; c++) canvas.data[to + c] = Math.round(Number(panel[from++]))
    }
}

/** A pale copy of the first picture, red where the second one is brighter and blue where darker. */
function paintDifference(
  canvas: Canvas,
  first: Panel,
  second: Panel,
  apart: Float32Array,
  { width, height }: Size,
  x: number,
  y: number,
) {
  for (let row = 0, i = 0; row < height; row++)
    for (
      let column = 0, to = ((y + row) * canvas.width + x) * 3;
      column < width;
      column++, i++, to += 3
    ) {
      const gray =
        0.299 * Number(first[3 * i]) +
        0.587 * Number(first[3 * i + 1]) +
        0.114 * Number(first[3 * i + 2])
      if (Number.isNaN(gray) || Number.isNaN(Number(second[3 * i]))) continue
      const base = 255 - (255 - gray) * 0.25
      const value = Number(apart[i])
      const color = value < 0 ? blue : red
      for (let c = 0; c < 3; c++)
        canvas.data[to + c] = Math.round(base + (Number(color[c]) - base) * Math.abs(value))
    }
}

const narrow = (text: string) => text.replaceAll('  ', ' ')

/** Draw every row: the first picture, the second one turned and scaled to match, the difference. */
export function drawSheet(
  { rows, header, panel, stepX, stepY, titled, width, height }: Arrangement,
  patches: (row: number, picture: 0 | 1) => Patch | undefined,
): Canvas {
  const canvas = new Canvas(width, height)
  // Lines of one size are easier to compare than each one as large as it can be.
  const write = (texts: readonly string[], room: number) => {
    const longest = (list: readonly string[]) => Math.max(...list.map(({ length }) => length))
    const wide = longest(texts) * 12 <= room
    const size = longest(texts.map(narrow)) * 12 <= room ? 2 : 1
    return (text: string, x: number, y: number) =>
      canvas.text(wide || size === 1 ? text : narrow(text), x, y, size, room)
  }
  const head = write(header, width - 20)
  for (const [i, text] of header.entries()) head(text, 10, 6 + i * line)
  const room = 2 * stepX + panel.width
  const name = write(
    rows.map(({ label }) => label),
    room,
  )
  for (const [i, row] of rows.entries()) {
    const { x, title, label, matrix, apart: unmatched, framed, rejected, zoom } = row
    let { y } = row
    if (title) canvas.text(title, x, y, 2, room)
    if (titled) y += line
    name(label, x, y)
    const top = y + line
    const box = boxIn(row, panel)
    const color = rejected ? yellow : green
    const one = drawPanel(row, panel, patches(i, 0), undefined)
    const two = drawPanel(row, panel, patches(i, 1), matrix)
    paint(canvas, one, panel, x, top)
    paint(canvas, two, panel, x + stepX, top + stepY)
    if (!unmatched) {
      // Compare at the sharpness of the picture with fewer pixels.
      const soft = zoom / Math.min(1, lengthOf(matrix, row.box))
      const apart = difference(one, two, panel, framed ? box : undefined, soft)
      paintDifference(canvas, one, two, apart, panel, x + 2 * stepX, top + 2 * stepY)
    }
    if (framed || rejected)
      for (let k = 0; k < 3; k++)
        frame(canvas, { ...box, x: x + k * stepX + box.x, y: top + k * stepY + box.y }, color)
  }
  return canvas
}
