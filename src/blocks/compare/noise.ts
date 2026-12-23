import { lessDetail } from './align.ts'

/** The picture and table use the same decision for each cell. */
export interface Noise {
  readonly size: number
  readonly across: number
  readonly keep: Uint8Array
  readonly level: number
}

function quantile(bins: Uint32Array, rank: number) {
  for (let i = 0; i < bins.length; i++) {
    rank -= Number(bins[i])
    if (rank <= 0) return i
  }
  return 0
}

// Sums for one cell. Brightness is the mean of both pictures. The other
// measurements are signed differences, with red and blue relative to luma.
const pixels = 0,
  brightness = 1,
  squares = 2,
  luma = 3,
  power = 4,
  absolute = 5
const red = 6,
  blue = 7,
  chroma = 8,
  small = 9,
  missing = 10
const quarters = 11
const fields = quarters + 4

/** Compression changes individual pixels around edges. Over a small area
 * those errors tend to cancel. An edit often moves the whole area together. */
export class Evidence {
  readonly size: number
  readonly across: number
  readonly sums: Float32Array
  #firstRed = Number.NaN
  #firstGreen = Number.NaN
  #firstBlue = Number.NaN
  #varies = false

  constructor(size: number, across: number, cells: number) {
    this.size = size
    this.across = across
    this.sums = new Float32Array(cells * fields)
  }

  static bytes(cells: number) {
    return cells * (4 * fields + 1) + (511 + 256) * 4
  }

  add(
    cell: number,
    x: number,
    y: number,
    mean: number,
    apart: number,
    r: number,
    g: number,
    b: number,
  ) {
    const a = this.sums,
      i = cell * fields
    const l = 0.299 * r + 0.587 * g + 0.114 * b
    const u = r - l,
      v = b - l
    // Keep missing values and changes in opacity out of the noise estimate.
    if (apart > Math.max(Math.abs(r), Math.abs(g), Math.abs(b)) + 0.001 || !Number.isFinite(l)) {
      a[i + missing] = 1
      return
    }
    // A constant offset alone is not evidence of compression.
    if (!this.#varies) {
      if (Number.isNaN(this.#firstRed)) {
        this.#firstRed = r
        this.#firstGreen = g
        this.#firstBlue = b
      } else this.#varies = r !== this.#firstRed || g !== this.#firstGreen || b !== this.#firstBlue
    }
    a[i + pixels] = Number(a[i + pixels]) + 1
    a[i + brightness] = Number(a[i + brightness]) + mean
    a[i + squares] = Number(a[i + squares]) + mean * mean
    a[i + luma] = Number(a[i + luma]) + l
    a[i + power] = Number(a[i + power]) + l * l
    a[i + absolute] = Number(a[i + absolute]) + Math.abs(l)
    a[i + red] = Number(a[i + red]) + u
    a[i + blue] = Number(a[i + blue]) + v
    a[i + chroma] = Number(a[i + chroma]) + u * u + v * v
    if (apart > 0.001 && apart <= 24) a[i + small] = Number(a[i + small]) + 1
    // A thin stroke can disappear in the mean of an entire cell.
    const half = this.size / 2
    const quarter = i + quarters + (x & half ? 1 : 0) + (y & half ? 2 : 0)
    a[quarter] = Number(a[quarter]) + l
  }

  /** Only suppress differences when small errors occur across the picture.
   * A single patch, even one close to the background color, stays exact. */
  select(count: Uint32Array, scale: number | undefined): Noise | undefined {
    if (scale === undefined && !this.#varies) return
    const { sums: a, size, across } = this
    const levels = new Uint32Array(256),
      shifts = new Uint32Array(511)
    let cells = 0,
      noisy = 0,
      left = across,
      right = 0,
      top = count.length,
      bottom = 0
    for (let cell = 0, i = 0; cell < count.length; cell++, i += fields) {
      const n = Number(a[i + pixels])
      if (!n || a[i + missing]) continue
      cells++
      const shift = 255 + Math.round(Number(a[i + luma]) / n)
      shifts[shift] = Number(shifts[shift]) + 1
      if (Number(a[i + small]) < n * 0.15) continue
      noisy++
      const x = cell % across,
        y = Math.floor(cell / across)
      left = Math.min(left, x)
      right = Math.max(right, x)
      top = Math.min(top, y)
      bottom = y
      const level = Math.round(Number(a[i + absolute]) / n)
      levels[level] = Number(levels[level]) + 1
    }
    if (
      noisy < Math.max(6, cells * 0.01) ||
      (right - left < across / 3 && bottom - top < count.length / across / 3)
    )
      return
    const shift = quantile(shifts, cells * 0.5) - 255
    const level = quantile(levels, noisy * 0.8)
    if (Math.abs(shift) > 14 || level > 30) return

    const keep = new Uint8Array(count.length)
    const smaller = (scale ?? 1) < lessDetail
    const limit = (smaller ? 8 : 5) + Math.min(5, level * 0.4)
    for (let cell = 0, i = 0; cell < count.length; cell++, i += fields) {
      if (!count[cell]) continue
      if (a[i + missing]) {
        keep[cell] = 1
        continue
      }
      const n = Number(a[i + pixels]),
        y = Number(a[i + luma]) / n
      const u = Number(a[i + red]) / n,
        v = Number(a[i + blue]) / n
      const spread = Math.sqrt(Math.max(0, Number(a[i + power]) / n - y * y))
      const color = Math.sqrt(Math.max(0, Number(a[i + chroma]) / n - u * u - v * v))
      const contrast = Math.sqrt(
        Math.max(0, Number(a[i + squares]) / n - (Number(a[i + brightness]) / n) ** 2),
      )
      // Small pieces along the edge give a less reliable mean. Resizing
      // moves sharp edges, so allow more error there than on flat areas.
      const edge = Math.sqrt(Math.min(1, n / 64))
      const change = y - shift
      const light = Math.abs(change) * edge
      const tint = Math.max(Math.abs(u), Math.abs(v)) * edge
      const detail = contrast * (smaller ? 0.4 : 0.08)
      let peak = 0
      for (let k = i + quarters; k < i + fields; k++)
        peak = Math.max(peak, Math.abs((Number(a[k]) * 4) / (size * size) - shift))
      const strong =
        light > limit + detail + 0.35 * spread ||
        peak > (smaller ? 30 : 20) + 0.22 * contrast ||
        spread * edge > ((scale ?? 1) > 1.05 ? 58 : 42) ||
        tint > (smaller ? 32 : 19) + 0.55 * color
      // A small color shift can move both luma and chroma. Recover the
      // largest mean RGB difference after removing the brightness shift.
      const channel =
        Math.max(
          Math.abs(change + u),
          Math.abs(change + v),
          Math.abs(change - (0.299 * u + 0.114 * v) / 0.587),
        ) * edge
      const weak =
        light > 3 &&
        tint > 4 &&
        (!smaller || color < 9) &&
        channel > 11 + detail + 0.2 * spread + 0.4 * color
      if (strong || weak) keep[cell] = 1
      else count[cell] = 0
    }
    return { size, across, keep, level }
  }
}
