import { type Matrix, point } from '../locate/fit.ts'
import { fits, modelSize } from '../view/model-sizes.ts'
import type { Area, Arrangement, Place, Row, Size } from './types.ts'

/** Rows of one sheet. More would be too small to read. */
export const mostRows = 20
/** A pixel of the sharper picture gets at most this many pixels of the sheet. */
const largestZoom = 5
/** Empty pixels around a row and between its pictures. */
const gap = 10
const inner = 4
/** One line of text with double letters. */
export const line = 18
/** Room for a number, two coordinates and a size next to each other. */
const labelWidth = 30 * 12

/** Every shape that a model takes without making it smaller, in steps of its squares. */
function shapes(): Size[] {
  const size = modelSize({})
  const { square, maxTokens, maxEdge } = size
  const found: Size[] = []
  for (let across = 24; across * square <= maxEdge; across += 4) {
    const width = across * square
    const height = Math.min(maxEdge, Math.floor(maxTokens / across) * square)
    if (fits(width, height, size)) found.push({ width, height })
  }
  return found
}

/** The box with some of what is around it. */
function shownSize({ box, framed, finest }: Place): Size {
  const longest = Math.max(box.width, box.height) * finest
  const border = framed ? Math.max(16, Math.min(64, 0.4 * longest)) / finest : 0
  return { width: box.width + 2 * border, height: box.height + 2 * border }
}

/** Move a view of this length inside the picture, as far as it fits. */
const inside = (from: number, length: number, all: number) =>
  length >= all ? (all - length) / 2 : Math.max(0, Math.min(all - length, from))

/**
 * Choose the size of the sheet, the number of columns, and whether the three pictures of a row stand
 * side by side. The way that shows the places largest wins. `picture` is the size of the first one.
 */
export function arrange(
  places: readonly Place[],
  header: readonly string[],
  picture: (place: number) => Size,
): Arrangement {
  const titled = places.some(({ title }) => title)
  const top = gap + header.length * line
  const above = titled ? 2 * line : line
  const sizes = places.map(shownSize)
  const zoomIn = (size: Size, panel: Size, finest: number) =>
    Math.min(panel.width / size.width, panel.height / size.height, largestZoom * finest)
  let best: { score: number; columns: number; stacked: boolean; panel: Size } | undefined
  for (const shape of shapes())
    for (let columns = 1; columns <= Math.min(4, places.length); columns++)
      for (const stacked of [false, true]) {
        const down = Math.ceil(places.length / columns)
        const wide = Math.floor((shape.width - gap) / columns) - gap
        const tall = Math.floor((shape.height - top) / down) - gap - above
        const panel = stacked
          ? { width: wide, height: Math.floor((tall - 2 * inner) / 3) }
          : { width: Math.floor((wide - 2 * inner) / 3), height: tall }
        if (panel.width < 72 || panel.height < 40) continue
        let score = 0
        for (const [i, { finest }] of places.entries())
          score += Math.log(zoomIn(sizes[i] ?? panel, panel, finest) / (largestZoom * finest))
        if (!best || score > best.score + 0.01) best = { score, columns, stacked, panel }
      }
  if (!best) throw Error('There is no room for the rows.')
  const { columns, stacked } = best
  const zooms = places.map(({ finest }, i) => zoomIn(sizes[i] ?? best.panel, best.panel, finest))
  const most = (side: 'width' | 'height') =>
    Math.max(...sizes.map((size, i) => Math.ceil(size[side] * Number(zooms[i]) - 0.001)))
  // Large empty borders help nobody.
  const panel = {
    width: Math.min(
      best.panel.width,
      Math.max(Math.ceil(labelWidth / (stacked ? 1 : 3)), most('width')),
    ),
    height: Math.min(best.panel.height, most('height')),
  }
  const stepX = stacked ? 0 : panel.width + inner
  const stepY = stacked ? panel.height + inner : 0
  const wide = 2 * stepX + panel.width
  const tall = above + 2 * stepY + panel.height
  const rows = places.map((place, i): Row => {
    const zoom = zooms[i] ?? 1
    const { box, framed } = place
    const all = picture(i)
    const [width, height] = [panel.width / zoom, panel.height / zoom]
    const [x, y] = [box.x + (box.width - width) / 2, box.y + (box.height - height) / 2]
    return {
      ...place,
      zoom,
      view: framed
        ? { x: inside(x, width, all.width), y: inside(y, height, all.height), width, height }
        : { x, y, width, height },
      x: gap + (i % columns) * (wide + gap),
      y: top + Math.floor(i / columns) * (tall + gap),
    }
  })
  const down = Math.ceil(places.length / columns)
  return {
    ...{ rows, header, panel, stepX, stepY, titled },
    width: Math.max(gap + columns * (wide + gap), header.length ? 480 : 0),
    height: top + down * (tall + gap),
  }
}

/** The part of a picture that a row needs, and how many of its pixels are joined into one. */
export function needed(
  row: Row,
  picture: 0 | 1,
  size: Size,
): { area: Area; step: number } | undefined {
  const { view, box, framed, zoom, matrix } = row
  const shown = framed ? view : box
  const corners = [
    { x: shown.x, y: shown.y },
    { x: shown.x + shown.width, y: shown.y },
    { x: shown.x, y: shown.y + shown.height },
    { x: shown.x + shown.width, y: shown.y + shown.height },
  ]
  const mapped = picture ? corners.map(({ x, y }) => point(matrix, x, y)) : corners
  const xs = mapped.map(({ x }) => x)
  const ys = mapped.map(({ y }) => y)
  if (![...xs, ...ys].every(Number.isFinite)) return
  // Two pixels more, for the values between pixels and for a small shift.
  const left = Math.max(0, Math.floor(Math.min(...xs)) - 2)
  const top = Math.max(0, Math.floor(Math.min(...ys)) - 2)
  const right = Math.min(size.width, Math.ceil(Math.max(...xs)) + 2)
  const bottom = Math.min(size.height, Math.ceil(Math.max(...ys)) + 2)
  if (right <= left || bottom <= top) return
  const each = picture ? lengthOf(matrix, shown) / zoom : 1 / zoom
  return {
    area: { x: left, y: top, width: right - left, height: bottom - top },
    step: Math.max(1, Math.round(each)),
  }
}

/** Pixels of the second picture for one pixel of the first one, in the middle of an area. */
export function lengthOf(matrix: Matrix, { x, y, width, height }: Area) {
  const [u, v] = [x + width / 2, y + height / 2]
  const middle = point(matrix, u, v)
  const across = point(matrix, u + 1, v)
  const down = point(matrix, u, v + 1)
  return Math.sqrt(
    Math.abs(
      (across.x - middle.x) * (down.y - middle.y) - (across.y - middle.y) * (down.x - middle.x),
    ),
  )
}
