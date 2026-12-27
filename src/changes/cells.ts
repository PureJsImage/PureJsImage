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
  /** Mean change of the two color planes, as one distance. */
  readonly tinted: number
  readonly tone: Tone
  /** The source on the pixels of the grid, with the light of the grid. */
  readonly drawn: Planes
}

/** The largest value in the five by five cells around each one. */
function largest(values: Uint8Array, across: number, down: number) {
  const reach = 2
  const flat = new Uint8Array(values.length)
  const out = new Uint8Array(values.length)
  for (let y = 0; y < down; y++)
    for (let x = 0, i = y * across; x < across; x++, i++) {
      let v = 0
      const end = i + Math.min(across - 1 - x, reach)
      for (let u = i - Math.min(x, reach); u <= end; u++) {
        const other = values[u] ?? 0
        if (other > v) v = other
      }
      flat[i] = v
    }
  for (let y = 0; y < down; y++) {
    const top = Math.max(0, y - reach)
    const bottom = Math.min(down - 1, y + reach)
    for (let x = 0; x < across; x++) {
      let v = 0
      for (let u = top * across + x; u <= bottom * across + x; u += across) {
        const other = flat[u] ?? 0
        if (other > v) v = other
      }
      out[y * across + x] = v
    }
  }
  return out
}

/** The range of the values in the cells around each one, from the lowest and highest of each cell. */
function ranges(low: Uint8Array, high: Uint8Array, across: number, down: number) {
  const most = largest(high, across, down)
  const least = largest(
    low.map((v) => 255 - v),
    across,
    down,
  )
  for (let i = 0; i < most.length; i++) most[i] = (most[i] ?? 0) + (least[i] ?? 0) - 255
  return most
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
  const shift = (one: Uint8Array, two: Uint8Array) => {
    let sum = 0
    for (let i = 0; i < one.length; i++) sum += (one[i] ?? 0) - (two[i] ?? 0)
    return sum / one.length
  }
  const tinted = Math.hypot(shift(grid.blue, drawn.blue), shift(grid.red, drawn.red))
  const tones = [balance(grid.blue, drawn.blue), balance(grid.red, drawn.red)] as const
  const [left, right] = [new Uint8Array(cells).fill(255), new Uint8Array(cells)]
  const tint = new Uint8Array(cells)
  colors(grid, drawn, tones, color, left, right, tint)
  const contrast = ranges(low, up, across, down)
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
    tinted,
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
  const last = width - 1
  // One more value on each side repeats the first and the last one.
  const apart = new Float32Array(width + 2)
  const rowOf = (y: number, out: Float32Array) => {
    const start = y * width
    const top = y ? -width : 0
    const under = y < height - 1 ? width : 0
    for (let x = 0, i = start; x < width; x++, i++) {
      const v = drawn[i] ?? 0
      const sides = (drawn[x ? i - 1 : i] ?? 0) + (drawn[x < last ? i + 1 : i] ?? 0)
      const around = sides + (drawn[i + top] ?? 0) + (drawn[i + under] ?? 0) - 4 * v
      const wanted = v - edge * around
      apart[x + 1] = (grid[i] ?? 0) - (wanted < 0 ? 0 : wanted > 255 ? 255 : wanted)
    }
    apart[0] = apart[1] ?? 0
    apart[width + 1] = apart[width] ?? 0
    let before = apart[0] ?? 0
    let here = apart[1] ?? 0
    for (let x = 0; x < width; x++) {
      const next = apart[x + 2] ?? 0
      out[x] = before + here + next
      before = here
      here = next
    }
    for (let x = 0, i = start, cell = (y >> 2) * across; x < width; cell++) {
      let least = low[cell] ?? 0
      let most = up[cell] ?? 0
      for (const end = Math.min(width, x + cellSide); x < end; x++, i++) {
        const v = drawn[i] ?? 0
        const g = grid[i] ?? 0
        if (g < least) least = g
        if (v < least) least = v
        if (g > most) most = g
        if (v > most) most = v
      }
      low[cell] = least
      up[cell] = most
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
    for (let x = 0, cell = (y >> 2) * across; x < width; cell++) {
      let most = light[cell] ?? 0
      for (const end = Math.min(width, x + cellSide); x < end; x++) {
        const v = Math.abs((above[x] ?? 0) + (here[x] ?? 0) + (below[x] ?? 0)) / 9
        if (v > most) most = v
      }
      light[cell] = most
    }
    ;[above, here, below] = [here, below, above]
  }
}

/** Difference of one color plane in steps of a sixteenth, and its range in each cell. */
function colorsLeft(
  plane: Uint8Array,
  other: Uint8Array,
  { gain, offset }: { gain: number; offset: number },
  [width, across]: readonly [number, number],
  out: Int16Array,
  low: Uint8Array,
  up: Uint8Array,
) {
  const shift = 128 - 128 * gain + offset
  for (let i = 0, y = 0; i < out.length; y++)
    for (let x = 0; x < width; x++, i++) {
      const g = plane[i] ?? 0
      const v = clip((other[i] ?? 0) * gain + shift)
      out[i] = Math.floor((g - v) * 16 + 0.5)
      const cell = (y >> 1) * across + (x >> 1)
      const least = g < v ? g : v
      const most = g < v ? v : g
      if (least < (low[cell] ?? 0)) low[cell] = least
      if (most > (up[cell] ?? 0)) up[cell] = most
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
    low.fill(255)
    up.fill(0)
    const out = new Int16Array(width * height)
    colorsLeft(plane, k ? drawn.red : drawn.blue, tones[k ? 1 : 0], [width, across], out, low, up)
    const around = ranges(low, up, across, down)
    for (let i = 0; i < tint.length; i++) tint[i] = Math.max(tint[i] ?? 0, around[i] ?? 0)
    return out
  })
  const [blue, red] = sums
  if (!blue || !red) return
  // Sums of three rows, then of three columns. One more value on each side repeats the last one.
  const [blues, reds] = [new Int32Array(width + 2), new Int32Array(width + 2)]
  for (let y = 0; y < height; y++) {
    const here = y * width
    const above = y ? here - width : here
    const below = y < height - 1 ? here + width : here
    for (let x = 0; x < width; x++) {
      blues[x + 1] = (blue[above + x] ?? 0) + (blue[here + x] ?? 0) + (blue[below + x] ?? 0)
      reds[x + 1] = (red[above + x] ?? 0) + (red[here + x] ?? 0) + (red[below + x] ?? 0)
    }
    blues[0] = blues[1] ?? 0
    reds[0] = reds[1] ?? 0
    blues[width + 1] = blues[width] ?? 0
    reds[width + 1] = reds[width] ?? 0
    for (let x = 0; x < width; x++) {
      const b = (blues[x] ?? 0) + (blues[x + 1] ?? 0) + (blues[x + 2] ?? 0)
      const r = (reds[x] ?? 0) + (reds[x + 1] ?? 0) + (reds[x + 2] ?? 0)
      const cell = (y >> 1) * across + (x >> 1)
      const v = Math.sqrt(b * b + r * r) / 144
      if (v > (color[cell] ?? 0)) color[cell] = v
    }
  }
}
