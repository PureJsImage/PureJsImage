import type { Area } from '../engine/types.ts'
import type { photoGeometry } from '../inspect/geometry.ts'
import type { Piece } from './arrange.ts'

export interface Point {
  readonly x: number
  readonly y: number
}

/** A pixel of the file. */
export interface FilePosition extends Point {
  /**
   * The same pixel in the rows as they are stored. It differs from `x` and `y` only in a photo that
   * its EXIF orientation turns. Use it with software that ignores the orientation.
   */
  readonly stored: Point
}

/** How to get from a pixel of the picture to a pixel of the file, as formulas for a reader. */
export interface PositionFormula {
  /** Such as `2100 + px * 1.25`. */
  readonly x: string
  readonly y: string
  /** The columns of the picture that this formula is for, when it consists of strips. */
  readonly px?: readonly [first: number, last: number]
  /** The rows of the picture that this formula is for. */
  readonly py?: readonly [first: number, last: number]
}

/** The size of the image and the way it is drawn. */
export interface Grid {
  readonly width: number
  readonly height: number
  /** Set when a map is stored from south to north and drawn with north at the top. */
  readonly flipX?: true
  readonly flipY?: true
  readonly geometry?: ReturnType<typeof photoGeometry>
}

/** A rectangle of the file where it is drawn, or the other way round. */
export const mirrored = ({ width, height, flipX, flipY }: Grid, area: Area): Area => ({
  x: flipX ? width - area.x - area.width : area.x,
  y: flipY ? height - area.y - area.height : area.y,
  width: area.width,
  height: area.height,
})

const within = (value: number, start: number, length: number) =>
  Math.max(start, Math.min(start + length - 1, value))

/** The pixel of the file under a pixel of the picture. A point between two strips takes the nearer. */
export function toFile(grid: Grid, pieces: readonly Piece[], px: number, py: number): FilePosition {
  const away = ({ at }: Piece) =>
    Math.abs(px - within(px, at.x, at.width)) + Math.abs(py - within(py, at.y, at.height))
  const { area, at } = pieces.reduce((a, b) => (away(b) < away(a) ? b : a))
  const along = (from: number, start: number, size: number, first: number, length: number) =>
    within(Math.floor(first + ((from - start + 0.5) * length) / size), first, length)
  const across = along(px, at.x, at.width, area.x, area.width)
  const down = along(py, at.y, at.height, area.y, area.height)
  const { x, y } = mirrored(grid, { x: across, y: down, width: 1, height: 1 })
  const stored = grid.geometry?.stored({ x, y, width: 1, height: 1 })
  return { x, y, stored: stored ? { x: stored.x, y: stored.y } : { x, y } }
}

/** The pixel of the picture that shows a pixel of the file, or nothing when none does. */
export function fromFile(
  grid: Grid,
  pieces: readonly Piece[],
  x: number,
  y: number,
): Point | undefined {
  const point = mirrored(grid, { x: Math.floor(x), y: Math.floor(y), width: 1, height: 1 })
  const inside = ({ area }: Piece) =>
    point.x === within(point.x, area.x, area.width) &&
    point.y === within(point.y, area.y, area.height)
  const piece = pieces.find(inside)
  if (!piece) return
  const { area, at } = piece
  const along = (value: number, first: number, length: number, start: number, size: number) =>
    start + Math.min(size - 1, Math.floor(((value - first + 0.5) * size) / length))
  return {
    x: along(point.x, area.x, area.width, at.x, at.width),
    y: along(point.y, area.y, area.height, at.y, at.height),
  }
}

const number = (value: number) => String(Number(value.toPrecision(7)))

function formula(
  name: 'px' | 'py',
  { first, length, start, size }: { first: number; length: number; start: number; size: number },
  flip: number | undefined,
) {
  const from = start ? `(${name} - ${start})` : name
  const scale = length / size
  const step =
    scale === 1
      ? from
      : Number.isInteger(1 / scale)
        ? `${from} / ${1 / scale}`
        : `${from} * ${number(scale)}`
  if (flip !== undefined) return `${flip - 1 - first} - ${step}`
  return first ? `${first} + ${step}` : step
}

/** One formula for each piece. */
export const formulas = (grid: Grid, pieces: readonly Piece[]): readonly PositionFormula[] =>
  pieces.map(({ area, at }) => ({
    ...(pieces.some((other) => other.at.x !== at.x)
      ? { px: [at.x, at.x + at.width - 1] as const }
      : {}),
    ...(pieces.some((other) => other.at.y !== at.y)
      ? { py: [at.y, at.y + at.height - 1] as const }
      : {}),
    x: formula(
      'px',
      { first: area.x, length: area.width, start: at.x, size: at.width },
      grid.flipX && grid.width,
    ),
    y: formula(
      'py',
      { first: area.y, length: area.height, start: at.y, size: at.height },
      grid.flipY && grid.height,
    ),
  }))

/** Where a pixel lies in the rows of a photo that is turned when it is shown. */
export function storedFormula({ width, height, geometry }: Grid) {
  if (!geometry) return
  const { swap, flipX, flipY } = geometry
  const across = flipX ? `${width - 1} - x` : 'x'
  const down = flipY ? `${height - 1} - y` : 'y'
  return swap ? { x: down, y: across } : { x: across, y: down }
}
