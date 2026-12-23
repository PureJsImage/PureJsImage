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

/** Bytes for the small copies of a pair with this size. */
export function smallBytes(image: Pick<Area, 'width' | 'height'>) {
  const { width, height } = shape(image)
  return 2 * width * height + 4 * 7 * Math.ceil(width / side) * Math.ceil(height / side)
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
  add({ data, x: left, y: top, width, height, stride, channels }: Tile, first: number) {
    const { factor, a, b, colors, across } = this
    const three = channels - first === 6
    const g = three ? 1 : 0
    const other = first + (three ? 3 : 1)
    for (let row = 0; row < height; row += factor) {
      const y = (top + row) / factor
      const line = Math.floor(y / side) * across
      for (let column = 0; column < width; column += factor) {
        let n = 0
        let [r, s, t, u, v, w] = [0, 0, 0, 0, 0, 0]
        for (let j = row; j < Math.min(height, row + factor); j++)
          for (
            let i = column, k = j * stride + i * channels;
            i < Math.min(width, column + factor);
            i++, k += channels
          ) {
            const p = Number(data[k + first])
            const q = Number(data[k + other])
            if (Number.isNaN(p + q)) continue
            r += p
            s += Number(data[k + first + g])
            t += Number(data[k + first + 2 * g])
            u += q
            v += Number(data[k + other + g])
            w += Number(data[k + other + 2 * g])
            n++
          }
        if (!n) continue
        const x = (left + column) / factor
        const at = y * this.width + x
        a[at] = Math.max(1, Math.round((0.299 * r + 0.587 * s + 0.114 * t) / n))
        b[at] = Math.max(1, Math.round((0.299 * u + 0.587 * v + 0.114 * w) / n))
        const to = 7 * (line + Math.floor(x / side))
        colors[to] = Number(colors[to]) + r
        colors[to + 1] = Number(colors[to + 1]) + s
        colors[to + 2] = Number(colors[to + 2]) + t
        colors[to + 3] = Number(colors[to + 3]) + u
        colors[to + 4] = Number(colors[to + 4]) + v
        colors[to + 5] = Number(colors[to + 5]) + w
        colors[to + 6] = Number(colors[to + 6]) + n
      }
    }
  }
}
