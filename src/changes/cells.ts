import type { Matrix } from '../locate/fit.ts'
import type { Fit } from './fit.ts'
import { half, type Planes } from './planes.ts'
import { relight, type Tone } from './tone.ts'
import { draw } from './warp.ts'

/** Side of a cell in pixels of the grid. */
export const cellSide = 4

/** What is left between two pictures at one position, in cells of 4 by 4 pixels. */
export interface Cells {
  readonly across: number
  readonly down: number
  /** The largest difference in brightness, as the mean of 3 by 3 pixels. */
  readonly light: Float32Array
  /** The same for the color, over 6 by 6 pixels. */
  readonly color: Float32Array
  /** Range of the brightness around the cell. */
  readonly contrast: Uint8Array
  /** Range of the colors around the cell. */
  readonly tint: Uint8Array
  /** 1 when both pictures cover the cell. */
  readonly inside: Uint8Array
  /** Mean change of the brightness. */
  readonly brighter: number
  readonly tone: Tone
  /** The source on the pixels of the grid, with the light of the grid. */
  readonly drawn: Planes
}

/** The largest or smallest of a value in the cells around each one. */
function spread(values: Uint8Array, across: number, down: number, reach: number, most: boolean) {
  const flat = new Uint8Array(values.length)
  const out = new Uint8Array(values.length)
  const pick = most ? Math.max : Math.min
  for (let y = 0; y < down; y++)
    for (let x = 0; x < across; x++) {
      let v = values[y * across + x] ?? 0
      for (let u = Math.max(0, x - reach); u <= Math.min(across - 1, x + reach); u++)
        v = pick(v, values[y * across + u] ?? 0)
      flat[y * across + x] = v
    }
  for (let y = 0; y < down; y++)
    for (let x = 0; x < across; x++) {
      let v = flat[y * across + x] ?? 0
      for (let u = Math.max(0, y - reach); u <= Math.min(down - 1, y + reach); u++)
        v = pick(v, flat[u * across + x] ?? 0)
      out[y * across + x] = v
    }
  return out
}

const clip = (v: number) => (v < 0 ? 0 : v > 255 ? 255 : v)

/** Gain and offset that turn the colors of one picture into those of the other. */
function balance(grid: Uint8Array, drawn: Uint8Array) {
  const step = Math.max(1, Math.floor(grid.length / 20000))
  let gain = 1
  let offset = 0
  for (let round = 0; round < 5; round++) {
    const limit = round ? 9 : 24
    let [n, sx, sy, sxx, sxy] = [0, 0, 0, 0, 0]
    for (let i = step >> 1; i < grid.length; i += step) {
      const x = (drawn[i] ?? 0) - 128
      const y = (grid[i] ?? 0) - 128
      const scaled = (y - gain * x - offset) / limit
      if (Math.abs(scaled) >= 1) continue
      const w = (1 - scaled * scaled) ** 2
      n += w
      sx += w * x
      sy += w * y
      sxx += w * x * x
      sxy += w * x * y
    }
    // The ridge keeps the gain at 1 for a gray picture.
    const spreadX = sxx - (sx * sx) / Math.max(1, n) + 0.5 * n + 1
    const wanted = sxy - (sx * sy) / Math.max(1, n) + 0.5 * n + 1
    gain = Math.max(0, Math.min(2.5, wanted / spreadX))
    offset = n ? (sy - gain * sx) / n : 0
  }
  return { gain, offset }
}

/** Compares two pictures at the position of `fit`. */
export function cellsOf(grid: Planes, source: Planes, fit: Fit): Cells {
  const { width, height } = grid
  const { matrix } = fit
  const [wide, high] = [half(width), half(height)]
  const small = { ...matrix, tx: matrix.tx / 2, ty: matrix.ty / 2 }
  const [sw, sh] = [half(source.width), half(source.height)]
  const drawn: Planes = {
    width,
    height,
    data: draw(source, matrix, width, height),
    blue: draw({ width: sw, height: sh, data: source.blue }, small, wide, high),
    red: draw({ width: sw, height: sh, data: source.red }, small, wide, high),
  }
  const across = Math.ceil(width / cellSide)
  const down = Math.ceil(height / cellSide)
  const cells = across * down
  const inside = new Uint8Array(cells)
  covered(grid, source, matrix, inside)
  let [before, seen] = [0, 0]
  for (let i = 0; i < drawn.data.length; i += 7) {
    const x = i % width
    if (!inside[(((i - x) / width) >> 2) * across + (x >> 2)]) continue
    before += (grid.data[i] ?? 0) - (drawn.data[i] ?? 0)
    seen++
  }
  const tone = relight(grid, drawn, inside)
  const light = new Float32Array(cells)
  const color = new Float32Array(cells)
  const [low, up] = [new Uint8Array(cells).fill(255), new Uint8Array(cells)]
  measure(grid.data, drawn.data, width, height, fit.sharp, light, low, up)
  const tones = [balance(grid.blue, drawn.blue), balance(grid.red, drawn.red)] as const
  const [left, right] = [new Uint8Array(cells).fill(255), new Uint8Array(cells)]
  const tint = new Uint8Array(cells)
  colors(grid, drawn, tones, color, left, right, tint)
  const contrast = spread(up, across, down, 2, true)
  const dark = spread(low, across, down, 2, false)
  for (let i = 0; i < cells; i++) contrast[i] = (contrast[i] ?? 0) - (dark[i] ?? 0)
  return {
    across,
    down,
    light,
    color,
    contrast,
    tint,
    inside,
    tone,
    drawn,
    brighter: before / Math.max(1, seen),
  }
}

/** Marks the cells that both pictures cover. Programs invent the outer pixels when they scale. */
function covered(grid: Planes, source: Planes, matrix: Matrix, inside: Uint8Array) {
  const { a, b, c, d, tx, ty } = matrix
  const across = Math.ceil(grid.width / cellSide)
  const whole = (v: number, length: number) => Math.abs(v - Math.round(v)) * length < 0.1
  const exact =
    whole(a, grid.width) && whole(b, grid.height) && whole(c, grid.width) && whole(d, grid.height)
  const edge = exact && whole(tx, 1) && whole(ty, 1) ? 0 : 2
  for (let i = 0; i < inside.length; i++) {
    const x = (i % across) * cellSide
    const y = Math.floor(i / across) * cellSide
    const [right, bottom] = [x + cellSide, y + cellSide]
    let ok = x >= edge && y >= edge && right <= grid.width - edge && bottom <= grid.height - edge
    if (!edge) ok = true
    for (let k = 0; ok && k < 4; k++) {
      const px = Math.min(grid.width, k & 1 ? right : x)
      const py = Math.min(grid.height, k > 1 ? bottom : y)
      const u = a * px + b * py + tx
      const v = c * px + d * py + ty
      ok = u >= edge && v >= edge && u <= source.width - edge && v <= source.height - edge
    }
    inside[i] = ok ? 1 : 0
  }
}

/** Difference of the brightness, and its range in each cell. */
function measure(
  grid: Uint8Array,
  drawn: Uint8Array,
  width: number,
  height: number,
  sharp: number,
  light: Float32Array,
  low: Uint8Array,
  up: Uint8Array,
) {
  const across = Math.ceil(width / cellSide)
  const rows = [0, 1, 2].map(() => new Float32Array(width))
  const edge = sharp / 4
  const rowOf = (y: number, out: Float32Array) => {
    const top = y ? -width : 0
    const under = y < height - 1 ? width : 0
    let previous = 0
    let current = 0
    for (let x = 0, i = y * width; x <= width; x++, i++) {
      let next = current
      if (x < width) {
        const v = drawn[i] ?? 0
        const sides = (drawn[x ? i - 1 : i] ?? 0) + (drawn[x < width - 1 ? i + 1 : i] ?? 0)
        const around = sides + (drawn[i + top] ?? 0) + (drawn[i + under] ?? 0) - 4 * v
        const wanted = v - edge * around
        next = (grid[i] ?? 0) - (wanted < 0 ? 0 : wanted > 255 ? 255 : wanted)
        const cell = (y >> 2) * across + (x >> 2)
        const g = grid[i] ?? 0
        if (g < (low[cell] ?? 0)) low[cell] = g
        if (v < (low[cell] ?? 0)) low[cell] = v
        if (g > (up[cell] ?? 0)) up[cell] = g
        if (v > (up[cell] ?? 0)) up[cell] = v
      }
      if (x) out[x - 1] = previous + current + next
      previous = x ? current : next
      current = next
    }
  }
  const [first, second] = rows
  if (first) rowOf(0, first)
  if (second) second.set(first ?? [])
  // `rows` turns: the row above, this one, and the one below.
  let [above, here, below] = [rows[0], rows[1], rows[2]] as [
    Float32Array,
    Float32Array,
    Float32Array,
  ]
  for (let y = 0; y < height; y++) {
    if (y < height - 1) rowOf(y + 1, below)
    else below.set(here)
    const start = (y >> 2) * across
    for (let x = 0; x < width; x++) {
      const v = Math.abs((above[x] ?? 0) + (here[x] ?? 0) + (below[x] ?? 0)) / 9
      const cell = start + (x >> 2)
      if (v > (light[cell] ?? 0)) light[cell] = v
    }
    ;[above, here, below] = [here, below, above]
  }
}

function colors(
  grid: Planes,
  drawn: Planes,
  tones: readonly [{ gain: number; offset: number }, { gain: number; offset: number }],
  color: Float32Array,
  low: Uint8Array,
  up: Uint8Array,
  tint: Uint8Array,
) {
  const width = half(grid.width)
  const height = half(grid.height)
  const across = Math.ceil(grid.width / cellSide)
  const down = Math.ceil(grid.height / cellSide)
  const sums = [grid.blue, grid.red].map((plane, k) => {
    const other = k ? drawn.red : drawn.blue
    const { gain, offset } = tones[k ? 1 : 0]
    low.fill(255)
    up.fill(0)
    const out = new Int16Array(width * height)
    for (let y = 0, i = 0; y < height; y++)
      for (let x = 0; x < width; x++, i++) {
        const g = plane[i] ?? 0
        const v = clip(128 + ((other[i] ?? 0) - 128) * gain + offset)
        out[i] = Math.round((g - v) * 16)
        const cell = (y >> 1) * across + (x >> 1)
        low[cell] = Math.min(low[cell] ?? 0, g, v)
        up[cell] = Math.max(up[cell] ?? 0, g, v)
      }
    const most = spread(up, across, down, 2, true)
    const least = spread(low, across, down, 2, false)
    for (let i = 0; i < tint.length; i++)
      tint[i] = Math.max(tint[i] ?? 0, (most[i] ?? 0) - (least[i] ?? 0))
    return out
  })
  const [blue, red] = sums
  if (!blue || !red) return
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      let b = 0
      let r = 0
      for (let v = -1; v < 2; v++) {
        const row = Math.max(0, Math.min(height - 1, y + v)) * width
        for (let u = -1; u < 2; u++) {
          const i = row + Math.max(0, Math.min(width - 1, x + u))
          b += blue[i] ?? 0
          r += red[i] ?? 0
        }
      }
      const cell = (y >> 1) * across + (x >> 1)
      color[cell] = Math.max(color[cell] ?? 0, Math.sqrt(b * b + r * r) / 144)
    }
}
