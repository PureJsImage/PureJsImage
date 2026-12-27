import type { Gray } from '../locate/features.ts'
import type { Box } from './places.ts'

/** A small color picture: brightness for every pixel, and color for every two by two pixels. */
export interface Planes extends Gray {
  readonly blue: Uint8Array
  readonly red: Uint8Array
}

export const half = (length: number) => (length + 1) >> 1

/** The cell of each source pixel, and the part of the pixel that lies in it. The rest is in the next cell. */
function cells(from: number, to: number) {
  const first = new Uint32Array(from)
  const part = new Float32Array(from)
  const step = to / from
  for (let i = 0; i < from; i++) {
    const left = i * step
    const cell = Math.min(to - 1, Math.floor(left + 1e-9))
    first[i] = cell
    part[i] = Math.min(1, (cell + 1 - left) / step)
    if (cell === to - 1 || (part[i] ?? 0) > 1 - 1e-6) part[i] = 1
  }
  return { first, part }
}

/**
 * Makes a picture smaller while its rows arrive from the top. Each pixel is the mean of the area that
 * it covers, also when that area ends inside of a source pixel.
 */
export class Shrinker {
  readonly width: number
  readonly height: number
  readonly #columns
  readonly #rows
  readonly #across: Float32Array
  readonly #sums: Float32Array
  readonly #colors: Float32Array
  readonly #factor: number
  readonly #planes: Planes
  /** The picture keeps its size, so that each row is finished when it arrives. */
  readonly #straight: boolean
  #row = 0
  #colored = false

  constructor(fromWidth: number, fromHeight: number, width: number, height: number) {
    this.width = width
    this.height = height
    this.#columns = cells(fromWidth, width)
    this.#rows = cells(fromHeight, height)
    // One more cell takes the rest of the last column.
    this.#across = new Float32Array(3 * width + 3)
    this.#sums = new Float32Array(3 * width + 3)
    this.#colors = new Float32Array(2 * half(width))
    this.#factor = (width * height) / (fromWidth * fromHeight)
    this.#straight = width === fromWidth && height === fromHeight
    const small = half(width) * half(height)
    this.#planes = {
      width,
      height,
      data: new Uint8Array(width * height),
      blue: new Uint8Array(small),
      red: new Uint8Array(small),
    }
    if (!this.#straight) return
    this.#planes.data.fill(255)
    this.#planes.blue.fill(128)
    this.#planes.red.fill(128)
  }

  /** One row with red, green and blue from 0 to 255 for each pixel. */
  add(y: number, rgb: Uint8Array) {
    if (this.#straight) {
      this.#copy(y, rgb)
      return
    }
    const across = this.#across
    const sums = this.#sums
    const { first, part } = this.#columns
    const length = first.length
    const row = this.#rows.first[y] ?? 0
    if (row !== this.#row) this.#empty()
    this.#row = row
    across.fill(0)
    for (let x = 0, i = 0; x < length; x++, i += 3) {
      const c = 3 * (first[x] ?? 0)
      const share = part[x] ?? 0
      const r = rgb[i] ?? 0
      const g = rgb[i + 1] ?? 0
      const b = rgb[i + 2] ?? 0
      across[c] = (across[c] ?? 0) + r * share
      across[c + 1] = (across[c + 1] ?? 0) + g * share
      across[c + 2] = (across[c + 2] ?? 0) + b * share
      if (share < 1) {
        const rest = 1 - share
        across[c + 3] = (across[c + 3] ?? 0) + r * rest
        across[c + 4] = (across[c + 4] ?? 0) + g * rest
        across[c + 5] = (across[c + 5] ?? 0) + b * rest
      }
    }
    const share = this.#rows.part[y] ?? 0
    for (let i = 0; i < 3 * this.width; i++) sums[i] = (sums[i] ?? 0) + (across[i] ?? 0) * share
    if (share < 1) {
      this.#empty()
      this.#row = row + 1
      for (let i = 0; i < 3 * this.width; i++) sums[i] = (across[i] ?? 0) * (1 - share)
    }
  }

  /** Stores a row of a picture that keeps its size. Most pixels of a page are white paper. */
  #copy(row: number, rgb: Uint8Array) {
    const { width, height } = this
    const colors = this.#colors
    const { data, blue, red } = this.#planes
    let colored = false
    for (let x = 0, i = 0, to = row * width; x < width; x++, i += 3, to++) {
      const r = rgb[i] ?? 0
      const g = rgb[i + 1] ?? 0
      const b = rgb[i + 2] ?? 0
      if (r === g && g === b) {
        if (r < 255) data[to] = r
        continue
      }
      const y = 0.299 * r + 0.587 * g + 0.114 * b
      data[to] = y + 0.5
      const c = x & ~1
      colors[c] = (colors[c] ?? 0) + b - y
      colors[c + 1] = (colors[c + 1] ?? 0) + r - y
      colored = true
    }
    if (colored) this.#colored = true
    if (!this.#colored || !(row & 1 || row === height - 1)) return
    this.#mix(row, blue, red)
    this.#colored = false
  }

  /** Stores the colors of the last two rows. */
  #mix(row: number, blue: Uint8Array, red: Uint8Array) {
    const { width } = this
    const colors = this.#colors
    const across = half(width)
    const start = (row >> 1) * across
    const high = row & 1 ? 2 : 1
    for (let x = 0; x < across; x++) {
      const count = high * (2 * x + 1 < width ? 2 : 1)
      blue[start + x] = 128.5 + (0.564 * (colors[2 * x] ?? 0)) / count
      red[start + x] = 128.5 + (0.713 * (colors[2 * x + 1] ?? 0)) / count
    }
    colors.fill(0)
  }

  #empty() {
    this.#write()
    this.#sums.fill(0)
  }

  /** Stores a finished row. */
  #write() {
    const { width, height } = this
    const [sums, factor, colors, row] = [this.#sums, this.#factor, this.#colors, this.#row]
    const { data, blue, red } = this.#planes
    for (let x = 0, i = 0, to = row * width; x < width; x++, i += 3, to++) {
      const r = (sums[i] ?? 0) * factor
      const b = (sums[i + 2] ?? 0) * factor
      const y = 0.299 * r + 0.587 * (sums[i + 1] ?? 0) * factor + 0.114 * b
      data[to] = y + 0.5
      const c = x & ~1
      colors[c] = (colors[c] ?? 0) + b - y
      colors[c + 1] = (colors[c + 1] ?? 0) + r - y
    }
    if (row & 1 || row === height - 1) this.#mix(row, blue, red)
  }

  finish(): Planes {
    if (!this.#straight) this.#empty()
    return this.#planes
  }
}

/** The mean of the area that each new pixel covers, from `start` on, along one axis. */
function reducedRows(
  from: Uint8Array | Float32Array,
  [width, height]: readonly [number, number],
  start: number,
  length: number,
  to: number,
): Float32Array {
  const out = new Float32Array(width * to)
  const step = length / to
  for (let row = 0; row < to; row++) {
    const top = Math.max(0, start + row * step)
    const bottom = Math.max(top + 1e-6, Math.min(height, start + (row + 1) * step))
    const last = Math.min(height, Math.ceil(bottom))
    for (let y = Math.min(height - 1, Math.floor(top)); y < last; y++) {
      const share = (Math.min(bottom, y + 1) - Math.max(top, y)) / (bottom - top)
      if (share <= 0) continue
      for (let x = 0, i = y * width, o = row * width; x < width; x++, i++, o++)
        out[o] = (out[o] ?? 0) + (from[i] ?? 0) * share
    }
  }
  return out
}

function flipped(from: Float32Array, width: number, height: number) {
  const out = new Float32Array(from.length)
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) out[x * height + y] = from[y * width + x] ?? 0
  return out
}

/** Cuts a part out of a picture and makes it smaller. The part can begin inside of a pixel. */
export function shrunk(planes: Planes, box: Box, width: number, height: number): Planes {
  const plane = (
    from: Uint8Array,
    wide: number,
    high: number,
    by: number,
    w: number,
    h: number,
  ) => {
    const [x, y, across, down] = [box[0] / by, box[1] / by, box[2] / by, box[3] / by]
    const rows = reducedRows(from, [wide, high], y, down, h)
    const columns = reducedRows(flipped(rows, wide, h), [h, wide], x, across, w)
    return Uint8Array.from(flipped(columns, h, w), (v) => v + 0.5)
  }
  const small = [half(planes.width), half(planes.height), 2, half(width), half(height)] as const
  return {
    width,
    height,
    data: plane(planes.data, planes.width, planes.height, 1, width, height),
    blue: plane(planes.blue, ...small),
    red: plane(planes.red, ...small),
  }
}
