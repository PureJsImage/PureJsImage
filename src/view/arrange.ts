import type { Area } from '../engine/types.ts'
import { fits, type ModelSize } from './model-sizes.ts'

/** A part of the image, and the rectangle of the picture that shows it. */
export interface Piece {
  readonly area: Area
  readonly at: Area
}

export interface Arrangement {
  readonly width: number
  readonly height: number
  /** One, or the strips of a long image: left to right for a tall one, top to bottom for a wide one. */
  readonly pieces: readonly Piece[]
  /** Pixels of the image under one pixel of the picture. Below 1 the picture is enlarged. */
  readonly scale: number
}

/** Pixels between two strips. */
const gap = 16
const mostStrips = 12
/** Strips are harder to read than one picture, so they must show this much more. */
const worthStrips = 1.3
/** A picture whose longer side is at most this long is enlarged up to twice this length. */
const small = 400

/** The largest size of `count` equal strips next to each other. */
function largest(width: number, height: number, count: number, limits: ModelSize) {
  const long = Math.max(width, height)
  const at = (side: number) => ({
    width: Math.max(1, Math.round((width * side) / long)),
    height: Math.max(1, Math.round((height * side) / long)),
  })
  const good = (side: number) => {
    const strip = at(side)
    return fits(count * strip.width + (count - 1) * gap, strip.height, limits)
  }
  let [low, high] = [1, long]
  while (low < high) {
    const middle = Math.ceil((low + high) / 2)
    if (good(middle)) low = middle
    else high = middle - 1
  }
  return at(low)
}

const turned = ({ x, y, width, height }: Area): Area => ({
  x: y,
  y: x,
  width: height,
  height: width,
})

/**
 * Fit a part of an image into the largest picture that a model takes. Strips start at a multiple of
 * `grid`, so that they can be read from a smaller copy of the image.
 */
export function arrange(area: Area, limits: ModelSize, grid = 1): Arrangement {
  if (area.width > area.height) {
    const { width, height, pieces, scale } = arrangeTall(turned(area), limits, grid)
    return {
      width: height,
      height: width,
      pieces: pieces.map(({ area, at }) => ({ area: turned(area), at: turned(at) })),
      scale,
    }
  }
  return arrangeTall(area, limits, grid)
}

function arrangeTall(area: Area, limits: ModelSize, grid: number): Arrangement {
  const { x, y, width, height } = area
  const whole = largest(width, height, 1, limits)
  const one = (size: typeof whole, scale: number): Arrangement => ({
    ...size,
    pieces: [{ area, at: { x: 0, y: 0, ...size } }],
    scale,
  })
  if (whole.height === height) {
    let times = height <= small ? Math.floor((2 * small) / height) : 1
    while (times > 1 && !fits(width * times, height * times, limits)) times--
    return one({ width: width * times, height: height * times }, 1 / times)
  }
  const scale = height / whole.height
  let best = { count: 1, strip: whole, length: height, scale }
  for (let count = 2; count <= mostStrips; count++) {
    const length = grid * Math.ceil(height / count / grid)
    const strip = largest(width, length, count, limits)
    const next = Math.max(length / strip.height, width / strip.width)
    // A strip more must show clearly more.
    if (next < best.scale / 1.05) best = { count, strip, length, scale: next }
  }
  if (best.scale * worthStrips > scale) return one(whole, scale)
  const { strip, length } = best
  const pieces: Piece[] = []
  for (let from = 0; from < height; from += length) {
    const rows = Math.min(length, height - from)
    pieces.push({
      area: { x, y: y + from, width, height: rows },
      at: {
        x: pieces.length * (strip.width + gap),
        y: 0,
        width: strip.width,
        height: Math.max(1, Math.round((rows * strip.height) / length)),
      },
    })
  }
  const last = pieces.at(-1)?.at ?? { x: 0, width: strip.width }
  return { width: last.x + last.width, height: strip.height, pieces, scale: best.scale }
}
