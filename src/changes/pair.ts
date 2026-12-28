import { type Gray, normalize, reduce } from '../locate/features.ts'
import type { Matrix } from '../locate/fit.ts'
import { match } from '../locate/match.ts'
import { rescale } from '../locate/verify.ts'
import { cellsOf } from './cells.ts'
import { type ExactPlace, exactPlaces } from './exact.ts'
import { type Fit, fitTogether } from './fit.ts'
import { type Found, placesOf } from './places.ts'
import type { Planes } from './planes.ts'
import { refine } from './refine.ts'
import { Part, thumbOf } from './thumb.ts'

/** A picture that can be read at any size up to its own. */
export interface View {
  readonly width: number
  readonly height: number
  /** The file holds measured values, and the picture shows them from the lowest to the highest. */
  readonly measured?: boolean
  /** A part of a page. A letter that moves by a hundredth of a pixel changes the pixels of its edge. */
  readonly drawn?: boolean
  /** On white paper, or on another gray from 0 to 255. */
  read(width: number, height: number, ground?: number): Promise<Planes>
  /** True when some of the pixels that were read are transparent. */
  isClear?(): boolean
}
/** The most pixels that are compared. Larger pictures are made smaller first. */
const mostPixels = 8_000_000

/** Two pictures at the same scale, and how they lie on each other. */
export interface Lined {
  readonly grid: Planes
  readonly source: Planes
  /** True when the grid is the old picture. */
  readonly oldGrid: boolean
  /** Left out when the pictures have no place in common. */
  readonly on?: {
    readonly fit: Fit
    readonly result: Found
    /** Mean change of the brightness from the source to the grid. */
    readonly brighter: number
    /** Mean change of the two color planes. */
    readonly tinted: number
  }
  /** How much the shapes of the two pictures agree, from 0 to 1. */
  readonly alike: number
  /** False when only small views led to this position. */
  readonly known: boolean
  /** The only places that differ, when the other pixels are equal to the last bit. */
  readonly exact?: readonly ExactPlace[]
}

/** Below this two pictures have nothing in common, also when one is a part of the other. */
export const stranger = 0.45

/** The place of one picture in the other, both from 0 to 1 in width and height. */
function placeOf(
  grid: Planes,
  source: Planes,
): { matrix?: Matrix; second?: () => Matrix; alike: number; known: boolean } {
  const [one, two] = [thumbOf(grid), thumbOf(source)]
  let best: { score: number; matrix?: Matrix } = { score: 0 }
  for (let position = 0; position < 8 && best.score < 0.95; position++) {
    const found = new Part(one, position).in(two)
    if (found.score > best.score) best = found
  }
  const back = new Part(two).in(one)
  // The new picture can also show more than the old one.
  if (back.score > best.score + 0.02) {
    const { a, d, tx, ty } = back.matrix
    best = {
      score: back.score,
      matrix: { a: 1 / a, b: 0, c: 0, d: 1 / d, tx: -tx / a, ty: -ty / d },
    }
  }
  const normal = (g: Planes): Gray => {
    const { width, height, data } = reduce(g, 800)
    return { width, height, data: normalize(Float32Array.from(data)) }
  }
  const [g, s] = [normal(grid), normal(source)]
  const found = match(g, s)
  const { score, matrix } = best
  if (found.answer === 'yes')
    return {
      // One small thing in an even sky can fit at a wrong place. The tiny views show the whole sky.
      ...(matrix && score > 0.9 ? { second: () => refine(grid, source, matrix).matrix } : {}),
      matrix: rescale(found.matrix, 1 / g.width, 1 / g.height, 1 / s.width, 1 / s.height),
      alike: Math.max(best.score, 0.8),
      known: true,
    }
  if (!best.matrix || best.score < 0.6) return { alike: 0, known: false }
  const close = refine(grid, source, best.matrix)
  return close.score >= stranger
    ? { matrix: close.matrix, alike: close.score, known: false }
    : { alike: close.score, known: false }
}

const whole: Matrix = { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 }

const quarters: readonly Matrix[] = [
  { a: 0, b: -1, c: 1, d: 0, tx: 1, ty: 0 },
  { a: 0, b: 1, c: -1, d: 0, tx: 0, ty: 1 },
]

/** Puts two pictures in an order that depends only on their pixels. */
function comesFirst({ data: a }: Planes, { data: b }: Planes) {
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return (a[i] ?? 0) < (b[i] ?? 0)
  }
  return false
}

/** Puts two pictures on each other, at the size of the smaller one, and looks for differences. */
export async function lineUp(old: View, next: View): Promise<Lined> {
  const pixels = old.width * old.height - next.width * next.height
  let oldGrid = (pixels || old.width - next.width) < 0
  let [small, large] = oldGrid ? [old, next] : [next, old]
  const cap = Math.min(1, Math.sqrt(mostPixels / (small.width * small.height)))
  let width = Math.round(small.width * cap)
  let height = Math.round(small.height * cap)
  let grid = await small.read(width, height)
  const [dx, dy] = [width / large.width, height / large.height]
  const sameShape = Math.abs(dx / dy - 1) < 0.015
  const size = Math.min(1, Math.max(dx, dy))
  let [wide, high] = sameShape
    ? [width, height]
    : [Math.round(large.width * size), Math.round(large.height * size)]
  let source = await large.read(wide, high)
  const sameSize = small.width === large.width && small.height === large.height
  if (sameSize && comesFirst(source, grid)) {
    // The answer must not depend on which of the two is the old one.
    oldGrid = !oldGrid
    const swapped = [large, small, source, grid] as const
    ;[small, large, grid, source] = swapped
  }
  const exact = sameSize && !old.drawn && !next.drawn ? exactPlaces(grid, source) : undefined
  if (exact) {
    const fit: Fit = { matrix: whole, sharp: 0, miss: 0 }
    const result: Found = { places: [], noise: [1, 1], changed: 0, elsewhere: 0, covered: 1 }
    return {
      grid,
      source,
      oldGrid,
      alike: 1,
      known: true,
      on: { fit, result, brighter: 0, tinted: 0 },
      exact,
    }
  }
  const attempt = (matrix: Matrix) =>
    fitTogether(grid, source, rescale(matrix, grid.width, grid.height, source.width, source.height))
  let fit = sameShape ? attempt(whole) : undefined
  let [alike, known] = [1, true]
  if (!fit || fit.miss > 0.25) {
    const place = placeOf(grid, source)
    alike = place.alike
    known = place.known
    if (place.matrix) {
      const { a, b, c, d } = place.matrix
      // The part that both show can have more pixels in one of them. That one is made smaller.
      const zoom = Math.sqrt(
        Math.abs(a * d - b * c) * ((large.width * large.height) / (small.width * small.height)),
      )
      const wanted = Math.min(1, zoom, cap)
      if (wanted < (width / small.width) * 0.97) {
        width = Math.round(small.width * wanted)
        height = Math.round(small.height * wanted)
        grid = await small.read(width, height)
      }
      const share = Math.min(1, width / small.width / zoom)
      if (Math.abs(share / (wide / large.width) - 1) > 0.04) {
        wide = Math.round(large.width * share)
        high = Math.round(large.height * share)
        source = await large.read(wide, high)
      }
      const other = attempt(place.matrix)
      if (!fit || other.miss < fit.miss) fit = other
      const second = fit.miss > 0.25 ? place.second?.() : undefined
      const next = second && attempt(second)
      if (next && next.miss < fit.miss) fit = next
    }
  }
  // A page that a program turned can be almost empty, so that its shapes say little.
  if (
    (!fit || fit.miss > 0.25) &&
    Math.abs((width * large.width) / (height * large.height) - 1) < 0.015
  )
    for (const turn of quarters) {
      const other = attempt(turn)
      if (!fit || other.miss < fit.miss) fit = other
    }
  if (!fit) return { grid, source, oldGrid, alike, known }
  const cells = cellsOf(grid, source, fit)
  const { brighter, tinted } = cells
  const result = placesOf(grid, cells)
  return { grid, source, oldGrid, alike, known, on: { fit, result, brighter, tinted } }
}
