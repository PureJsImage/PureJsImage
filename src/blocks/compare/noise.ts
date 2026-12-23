import { lessDetail } from './align.ts'
import { cellMeans, contrastOf, type LightMap, middle } from './light.ts'
import { compareScans, type Everywhere } from './scan.ts'
import { type Small, scanBytes } from './small.ts'

/** The picture and table use the same decision for each cell. */
export interface Noise {
  readonly size: number
  readonly across: number
  readonly keep: Uint8Array
  readonly level: number
  /** Set when paper, light or contrast differ in the whole picture. */
  readonly scans?: Scans
}

export interface Scans {
  readonly everywhere: Everywhere
  readonly light: LightMap
  /** The number of the place that each cell belongs to, from 1. */
  readonly place: Uint32Array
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
/** Fewer cells do not show what the light does. */
const fewest = 200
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
    apart: number,
    red1: number,
    green1: number,
    blue1: number,
    red2: number,
    green2: number,
    blue2: number,
  ) {
    const a = this.sums,
      i = cell * fields
    const r = red1 - red2,
      g = green1 - green2,
      b = blue1 - blue2
    const mean = 0.1495 * (red1 + red2) + 0.2935 * (green1 + green2) + 0.057 * (blue1 + blue2)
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

  /**
   * Cells that differ more than the rest of the picture does, or nothing when there is no sign of
   * noise. The counts of all other cells become 0.
   */
  noise(
    count: Uint32Array,
    scale: number | undefined,
    small: Small,
    grow: (bytes: number) => void,
    sparse: boolean,
  ): Noise | undefined {
    if (scale === undefined && !this.#varies) return
    const other = this.#otherLight(small)
    return (
      (other && this.#scans(count, small, grow, sparse)) ||
      this.#select(count, scale) ||
      (other === false ? this.#scans(count, small, grow, sparse) : undefined)
    )
  }

  /**
   * True when brightness changed by more than one small step for all colors, as paper, a lamp or
   * more contrast do. Compression and a small shift do not. Undefined when most cells are equal.
   */
  #otherLight(small: Small): boolean | undefined {
    const a = this.sums
    const shifts: number[] = []
    const levels: number[][] = Array.from({ length: 8 }, () => [])
    let differ = 0
    let reds = 0
    let blues = 0
    for (let i = 0; i < a.length; i += fields) {
      const n = Number(a[i + pixels])
      if (!n || a[i + missing]) continue
      const shift = Number(a[i + luma]) / n
      const u = Number(a[i + red]) / n
      const v = Number(a[i + blue]) / n
      if (Math.abs(u) > 2) reds += Math.sign(u)
      if (Math.abs(v) > 2) blues += Math.sign(v)
      const light = Number(a[i + brightness]) / n
      if (Math.abs(shift) > 1) differ++
      shifts.push(shift)
      // White that is cut off at 255 cannot become brighter.
      const ends = Math.abs(shift) / 2
      if (light + ends < 243 && light - ends > 12) levels[light >> 5]?.push(shift)
    }
    if (shifts.length < fewest) return
    // Compression errors vary in sign. A color cast moves most cells in one direction,
    // even when the overall brightness hardly changes.
    if (Math.max(Math.abs(reds), Math.abs(blues)) > 0.6 * shifts.length) return true
    if (differ < shifts.length / 4) return
    const usual = middle(shifts)
    const enough = Math.max(20, shifts.length * 0.02)
    const steps = levels.filter((list) => list.length >= enough).map((list) => middle(list))
    return (
      Math.abs(usual) > 14 ||
      middle(
        shifts.map((shift) => Math.abs(shift - usual)),
        0.9,
      ) > 7.5 ||
      Math.max(...steps) - Math.min(...steps) > 10 ||
      Math.abs(Math.log(contrastOf(small, cellMeans(small, small.a, small.b)))) > 0.13
    )
  }

  /**
   * Two scans or two versions of a photo differ in most cells. Leave out what differs everywhere
   * and keep the cells that still differ, or nothing when the pictures do not fit each other.
   */
  #scans(
    count: Uint32Array,
    small: Small,
    grow: (bytes: number) => void,
    sparse: boolean,
  ): Noise | undefined {
    const bytes = scanBytes(small)
    grow(bytes)
    const { sums: a, size, across } = this
    const place = new Uint32Array(count.length)
    const found = compareScans(small, sparse, (number, x, y) => {
      const line = Math.floor((y * small.factor) / size) * across
      place[line + Math.floor((x * small.factor) / size)] = number + 1
    })
    grow(-bytes)
    if (!found) return
    const { level, everywhere, light } = found
    const keep = new Uint8Array(count.length)
    for (let cell = 0; cell < count.length; cell++) {
      if (!count[cell]) continue
      if (place[cell] || a[cell * fields + missing]) keep[cell] = 1
      else count[cell] = 0
    }
    return { size, across, keep, level: Math.round(level), scans: { everywhere, light, place } }
  }

  /** Only suppress differences when small errors occur across the picture.
   * A single patch, even one close to the background color, stays exact. */
  #select(count: Uint32Array, scale: number | undefined): Noise | undefined {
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
