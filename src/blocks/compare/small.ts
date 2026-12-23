import type { Area, Tile } from '../../engine/types.ts'

/** Samples of both pictures, one byte each. More pixels than this are averaged in squares. */
const most = 2 ** 22
/** Side of a color cell in pixels of the small copies. */
export const side = 8

const shape = ({ width, height }: Pick<Area, 'width' | 'height'>) => {
  let factor = 1
  while (Math.ceil(width / factor) * Math.ceil(height / factor) > most) factor *= 2
  return { factor, width: Math.ceil(width / factor), height: Math.ceil(height / factor) }
}

/** A brightness from 1 to 255. Zero means that there is no pixel. */
export const byte = (value: number) => Math.max(1, Math.min(255, Math.round(value)))

/** Bytes for the small copies of a pair with this size. */
export function smallBytes(image: Pick<Area, 'width' | 'height'>) {
  const { width, height } = shape(image)
  return 2 * width * height + 4 * 7 * Math.ceil(width / side) * Math.ceil(height / side)
}

/** Bytes that comparing the small copies needs beside them. */
export function scanBytes({ width, height }: Pick<Small, 'width' | 'height'>) {
  return 7 * width * height
}

/** Gray copies of two aligned pictures with bounded size, and the mean color of each cell. */
export class Small {
  readonly factor: number
  readonly width: number
  readonly height: number
  /** Brightness from 1 to 255. Zero means that a picture has no pixel there. */
  readonly a: Uint8Array
  readonly b: Uint8Array
  readonly across: number
  readonly down: number
  /** Red, green and blue of the first and of the second picture, and the number of pixels. */
  readonly colors: Float32Array

  constructor(image: Pick<Area, 'width' | 'height'>) {
    const { factor, width, height } = shape(image)
    this.factor = factor
    this.width = width
    this.height = height
    this.a = new Uint8Array(width * height)
    this.b = new Uint8Array(width * height)
    this.across = Math.ceil(width / side)
    this.down = Math.ceil(height / side)
    this.colors = new Float32Array(this.across * this.down * 7)
  }

  /** Tiles start at multiples of 256, so every square lies in one tile. */
  add(tile: Tile, first: number) {
    const { data, x: left, y: top, width, height, stride, channels } = tile
    const { factor, across } = this
    // Gray pictures have one value for all three colors.
    const next = channels - first === 6 ? 1 : 0
    const other = first + 2 * next + 1
    for (let row = 0; row < height; row += factor) {
      const y = (top + row) / factor
      const line = Math.floor(y / side) * across
      const bottom = Math.min(height, row + factor)
      for (let column = 0; column < width; column += factor) {
        const right = Math.min(width, column + factor)
        let n = 0
        let red1 = 0
        let green1 = 0
        let blue1 = 0
        let red2 = 0
        let green2 = 0
        let blue2 = 0
        for (let v = row; v < bottom; v++)
          for (let u = column, i = v * stride + u * channels; u < right; u++, i += channels) {
            const p = Number(data[i + first])
            const q = Number(data[i + other])
            if (Number.isNaN(p + q)) continue
            red1 += p
            green1 += Number(data[i + first + next])
            blue1 += Number(data[i + first + 2 * next])
            red2 += q
            green2 += Number(data[i + other + next])
            blue2 += Number(data[i + other + 2 * next])
            n++
          }
        if (!n) continue
        const x = (left + column) / factor
        this.a[y * this.width + x] = byte((0.299 * red1 + 0.587 * green1 + 0.114 * blue1) / n)
        this.b[y * this.width + x] = byte((0.299 * red2 + 0.587 * green2 + 0.114 * blue2) / n)
        const { colors } = this
        const to = 7 * (line + Math.floor(x / side))
        colors[to] = Number(colors[to]) + red1
        colors[to + 1] = Number(colors[to + 1]) + green1
        colors[to + 2] = Number(colors[to + 2]) + blue1
        colors[to + 3] = Number(colors[to + 3]) + red2
        colors[to + 4] = Number(colors[to + 4]) + green2
        colors[to + 5] = Number(colors[to + 5]) + blue2
        colors[to + 6] = Number(colors[to + 6]) + n
      }
    }
  }
}
