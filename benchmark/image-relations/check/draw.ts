import sharp from 'sharp'

/** RGB from 0 to 255. */
export interface Picture {
  readonly width: number
  readonly height: number
  readonly data: Float32Array
}
export interface Box {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}
/** Ink from 0 to 1. */
export interface Mask {
  readonly width: number
  readonly height: number
  readonly data: Float32Array
}
export type Color = readonly [number, number, number]

export async function decoded(image: ReturnType<typeof sharp>): Promise<Picture> {
  const { data, info } = await image
    .flatten({ background: '#fff' })
    .toColourspace('srgb')
    .raw()
    .toBuffer({ resolveWithObject: true })
  if (info.channels !== 3) throw new Error(`Expected RGB, found ${info.channels} channels`)
  return { width: info.width, height: info.height, data: Float32Array.from(data) }
}
/** The picture as sharp takes it, rounded to 8 bits. */
export const encoder = ({ width, height, data }: Picture) =>
  sharp(Uint8ClampedArray.from(data), { raw: { width, height, channels: 3 } })

export function brightness({ width, height, data }: Picture): Float32Array {
  const gray = new Float32Array(width * height)
  for (let i = 0, j = 0; i < gray.length; i++, j += 3)
    gray[i] = 0.299 * Number(data[j]) + 0.587 * Number(data[j + 1]) + 0.114 * Number(data[j + 2])
  return gray
}

export const copyOf = (picture: Picture): Picture => ({ ...picture, data: picture.data.slice() })

/** Mix a color into a picture where the mask has ink. */
export function stamp(page: Picture, left: number, top: number, mask: Mask, color: Color, ink = 1) {
  for (let y = Math.max(0, -top); y < Math.min(mask.height, page.height - top); y++)
    for (let x = Math.max(0, -left); x < Math.min(mask.width, page.width - left); x++) {
      const share = ink * Number(mask.data[y * mask.width + x])
      if (share === 0) continue
      const at = 3 * ((top + y) * page.width + left + x)
      for (let c = 0; c < 3; c++)
        page.data[at + c] = Number(page.data[at + c]) * (1 - share) + Number(color[c]) * share
    }
}

export type Line = readonly [x: number, y: number, x2: number, y2: number]

/** Lines with round ends and soft edges. The position of a pixel is its center. */
export function strokes(
  lines: readonly Line[],
  thick: number,
  width: number,
  height: number,
): Mask {
  const data = new Float32Array(width * height)
  const reach = thick / 2 + 1
  for (const [x1, y1, x2, y2] of lines) {
    const dx = x2 - x1
    const dy = y2 - y1
    const length = dx * dx + dy * dy
    const right = Math.min(width - 1, Math.ceil(Math.max(x1, x2) + reach))
    const bottom = Math.min(height - 1, Math.ceil(Math.max(y1, y2) + reach))
    for (let y = Math.max(0, Math.floor(Math.min(y1, y2) - reach)); y <= bottom; y++)
      for (let x = Math.max(0, Math.floor(Math.min(x1, x2) - reach)); x <= right; x++) {
        const u = x + 0.5 - x1
        const v = y + 0.5 - y1
        const t = length === 0 ? 0 : Math.max(0, Math.min(1, (u * dx + v * dy) / length))
        const ink = thick / 2 + 0.5 - Math.hypot(u - t * dx, v - t * dy)
        const i = y * width + x
        if (ink > Number(data[i])) data[i] = Math.min(1, ink)
      }
  }
  return { width, height, data }
}

// Capital letters and digits on a grid of 4 by 6. Two digits are one point, x before y.
// Fonts differ between machines, so the check draws its own.
const shapes: Readonly<Record<string, string>> = {
  A: '06-20-46 14-34',
  B: '00-06-36-45-44-33-42-41-30-00 03-33',
  C: '41-30-10-01-05-16-36-45',
  D: '00-06-26-44-42-20-00',
  E: '40-00-06-46 03-33',
  F: '40-00-06 03-33',
  G: '41-30-10-01-05-16-36-45-43-23',
  H: '00-06 40-46 03-43',
  I: '10-30 20-26 16-36',
  J: '40-45-36-16-05',
  K: '00-06 40-03-46',
  L: '00-06-46',
  M: '06-00-23-40-46',
  N: '06-00-46-40',
  O: '10-30-41-45-36-16-05-01-10',
  P: '06-00-30-41-42-33-03',
  Q: '10-30-41-45-36-16-05-01-10 24-46',
  R: '06-00-30-41-42-33-03 23-46',
  S: '41-30-10-01-02-13-33-44-45-36-16-05',
  T: '00-40 20-26',
  U: '00-05-16-36-45-40',
  V: '00-26-40',
  W: '00-16-22-36-40',
  X: '00-46 40-06',
  Y: '00-23-40 23-26',
  Z: '00-40-06-46',
  0: '10-30-41-45-36-16-05-01-10 05-41',
  1: '11-20-26 16-36',
  2: '01-10-30-41-42-06-46',
  3: '01-10-30-41-42-33-13 33-44-45-36-16-05',
  4: '36-30-04-44',
  5: '40-00-03-33-44-45-36-16-05',
  6: '41-30-10-01-05-16-36-45-44-33-03',
  7: '00-40-16',
  8: '13-02-01-10-30-41-42-33-13-04-05-16-36-45-44-33',
  9: '43-13-02-01-10-30-41-45-36-16-05',
}
/** The lines of a text whose capitals are `height` pixels high, with the first corner at (0, 0). */
export function lettering(text: string, height: number): Line[] {
  const unit = height / 6
  const lines: Line[] = []
  for (const [index, letter] of [...text].entries())
    for (const path of (shapes[letter] ?? '').split(' ')) {
      const points = path.split('-').filter(Boolean)
      for (const [i, to] of points.entries()) {
        const from = points[i - 1]
        if (from)
          lines.push([
            unit * (6 * index + Number(from[0])),
            unit * Number(from[1]),
            unit * (6 * index + Number(to[0])),
            unit * Number(to[1]),
          ])
      }
    }
  return lines
}
export const moved = (lines: readonly Line[], x: number, y: number): Line[] =>
  lines.map(([a, b, c, d]) => [a + x, b + y, c + x, d + y])
/** Turned around (0, 0), clockwise in degrees. */
export function turned(lines: readonly Line[], degrees: number): Line[] {
  const c = Math.cos((degrees * Math.PI) / 180)
  const s = Math.sin((degrees * Math.PI) / 180)
  return lines.map(([x, y, u, v]) => [c * x - s * y, s * x + c * y, c * u - s * v, s * u + c * v])
}
/** One word as ink, with a margin of 2 pixels and capitals of `height` pixels. */
export function word(text: string, height: number, thick = Math.max(1, height / 7)): Mask {
  const width = Math.ceil(height * (text.length - 1 / 3)) + 4
  return strokes(moved(lettering(text, height), 2, 2), thick, width, Math.ceil(height) + 4)
}

/** Blur with a bell curve. */
export function blurred({ width, height, data }: Picture, sigma: number): Picture {
  const radius = Math.max(1, Math.ceil(3 * sigma))
  const weights = Float64Array.from({ length: 2 * radius + 1 }, (_, i) =>
    Math.exp(-((i - radius) ** 2) / (2 * sigma * sigma)),
  )
  const sum = weights.reduce((a, b) => a + b, 0)
  for (let k = 0; k < weights.length; k++) weights[k] = Number(weights[k]) / sum
  /** One row or column, from `start` in steps of `step`. */
  const line = (
    from: Float32Array,
    to: Float32Array,
    start: number,
    step: number,
    size: number,
  ) => {
    for (let i = 0; i < size; i++) {
      let total = 0
      for (let k = -radius; k <= radius; k++) {
        const at = i + k < 0 ? 0 : i + k >= size ? size - 1 : i + k
        total += (weights[k + radius] ?? 0) * (from[start + at * step] ?? 0)
      }
      to[start + i * step] = total
    }
  }
  const half = new Float32Array(data.length)
  const out = new Float32Array(data.length)
  for (let y = 0; y < height; y++)
    for (let c = 0; c < 3; c++) line(data, half, 3 * y * width + c, 3, width)
  for (let x = 0; x < 3 * width; x++) line(half, out, x, 3 * width, height)
  return { width, height, data: out }
}
