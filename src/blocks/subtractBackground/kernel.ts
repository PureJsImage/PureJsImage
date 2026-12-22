import type { Scan, Tile } from '../../engine/types.ts'
import { invalidInput } from '../../errors.ts'
import type { OperationJsonObject } from '../../operations/descriptor.ts'
import { digitsNote, measured } from '../shared/measured.ts'
import { skippedNote } from '../shared/reach.ts'
import { type Reading, readWindow, scratch } from '../shared/window.ts'
import {
  type Context,
  given,
  type NumberSamples,
  oneComponent,
  ownValue,
  pixelImage,
  type Step,
  stepKey,
} from '../step.ts'

/** The background at the middle of evenly spaced cells that cover the whole image. */
class Mesh {
  readonly columns: number
  readonly rows: number
  readonly values: Float64Array
  constructor(columns: number, rows: number, values: Float64Array) {
    this.columns = columns
    this.rows = rows
    this.values = values
  }
}

/** Coefficients of x^i y^j, where both run from -1 to 1 over the image. Rows of j hold every i. */
class Surface {
  readonly order: number
  readonly factors: Float64Array
  constructor(order: number, factors: Float64Array) {
    this.order = order
    this.factors = factors
  }
}

/** Move the number with this rank to its sorted place. Smaller numbers end up before it. */
function select(list: Float64Array, length: number, rank: number) {
  let low = 0
  let high = length - 1
  while (low < high) {
    const pivot = list[(low + high) >> 1] ?? 0
    let i = low
    let j = high
    while (i <= j) {
      while ((list[i] ?? 0) < pivot) i++
      while ((list[j] ?? 0) > pivot) j--
      if (i > j) break
      const swap = list[i] ?? 0
      list[i++] = list[j] ?? 0
      list[j--] = swap
    }
    if (rank <= j) high = j
    else if (rank >= i) low = i
    else break
  }
  return list[rank] ?? 0
}

/** The percentile with straight lines between samples, as NumPy has it. */
export function percentileOf(list: Float64Array, length: number, percent: number) {
  if (!length) return Number.NaN
  const place = ((length - 1) * percent) / 100
  const rank = Math.floor(place)
  const low = select(list, length, rank)
  if (rank === place) return low
  let next = Number.POSITIVE_INFINITY
  for (let i = rank + 1; i < length; i++) next = Math.min(next, list[i] ?? 0)
  return low + (next - low) * (place - rank)
}

/** Change each cell to something made from the 3 by 3 cells around it that have a value. */
function nearCells(
  { columns, rows, values }: Mesh,
  make: (list: Float64Array, length: number, old: number) => number,
) {
  const list = new Float64Array(9)
  return values.map((old, at) => {
    const x = at % columns
    const y = Math.floor(at / columns)
    let found = 0
    for (let j = Math.max(0, y - 1); j <= Math.min(rows - 1, y + 1); j++)
      for (let i = Math.max(0, x - 1); i <= Math.min(columns - 1, x + 1); i++) {
        const value = values[j * columns + i] ?? 0
        if (!Number.isNaN(value)) list[found++] = value
      }
    return make(list, found, old)
  })
}

/** A cell without samples gets the mean of its neighbours, so that lines to it have an end. */
function filled(mesh: Mesh) {
  let current = mesh
  while (current.values.some(Number.isNaN) && !current.values.every(Number.isNaN)) {
    const values = nearCells(current, (list, length, old) => {
      if (!Number.isNaN(old) || !length) return old
      let sum = 0
      for (let i = 0; i < length; i++) sum += list[i] ?? 0
      return sum / length
    })
    current = new Mesh(mesh.columns, mesh.rows, values)
  }
  return current
}

interface Cells {
  readonly width: number
  readonly height: number
  readonly columns: number
  readonly rows: number
}
const pass = 256
const tallest = ({ height, rows }: Cells) => Math.ceil(height / rows)

/** Read whole rows of cells and take a percentile of each cell. */
function cellScan(cells: Cells, reading: Reading, percent: number, narrow: boolean): Scan<Mesh> {
  const { width, height, columns, rows } = cells
  const lines = (tallest(cells) + pass) * width
  // The samples from the first unfinished row of cells down to the last row that was read.
  const strip = narrow ? new Float32Array(lines) : new Float64Array(lines)
  const list = new Float64Array(tallest(cells) * Math.ceil(width / columns))
  const values = new Float64Array(columns * rows)
  const buffer = scratch()
  const top = (row: number) => Math.floor((row * height) / rows)
  let row = 0
  return {
    add(tile) {
      const { samples } = readWindow(tile, tile, reading, 0, 0, buffer)
      const first = top(row)
      for (let y = 0; y < tile.height; y++)
        strip.set(
          samples.subarray(y * tile.width, (y + 1) * tile.width),
          (tile.y + y - first) * width + tile.x,
        )
      const bottom = tile.y + tile.height
      if (tile.x + tile.width < width) return
      for (; row < rows && top(row + 1) <= bottom; row++)
        for (let column = 0; column < columns; column++) {
          const left = Math.floor((column * width) / columns)
          const right = Math.floor(((column + 1) * width) / columns)
          let found = 0
          for (let y = top(row) - first; y < top(row + 1) - first; y++)
            for (let i = y * width + left; i < y * width + right; i++) {
              const sample = strip[i] ?? 0
              if (!Number.isNaN(sample)) list[found++] = sample
            }
          values[row * columns + column] = percentileOf(list, found, percent)
        }
      strip.copyWithin(0, (top(row) - first) * width, (bottom - first) * width)
    },
    finish: () => {
      const mesh = new Mesh(columns, rows, values)
      const smooth = nearCells(mesh, (list, length) => percentileOf(list, length, 50))
      return filled(new Mesh(columns, rows, smooth))
    },
  }
}

/** Take the mesh away, with straight lines between the middles of the cells. */
function subtractMesh(
  tile: Tile,
  reading: Reading,
  { columns, rows, values }: Mesh,
  { width, height }: Cells,
  output: NumberSamples,
  buffer: ReturnType<typeof scratch>,
) {
  const { samples } = readWindow(tile, tile, reading, 0, 0, buffer)
  const left = new Int32Array(tile.width)
  const share = new Float64Array(tile.width)
  for (let x = 0; x < tile.width; x++) {
    const place = ((tile.x + x + 0.5) * columns) / width - 0.5
    const at = Math.min(columns - 1, Math.max(0, place))
    left[x] = Math.floor(at)
    share[x] = at - Math.floor(at)
  }
  // The mesh at the height of one row of pixels.
  const line = new Float64Array(columns + 1)
  for (let y = 0, i = 0; y < tile.height; y++) {
    const place = ((tile.y + y + 0.5) * rows) / height - 0.5
    const at = Math.min(rows - 1, Math.max(0, place))
    const above = Math.floor(at) * columns
    const below = Math.min(rows - 1, Math.floor(at) + 1) * columns
    const down = at - Math.floor(at)
    for (let c = 0; c < columns; c++)
      line[c] = (values[above + c] ?? 0) * (1 - down) + (values[below + c] ?? 0) * down
    line[columns] = line[columns - 1] ?? 0
    for (let x = 0; x < tile.width; x++, i++) {
      const c = left[x] ?? 0
      const t = share[x] ?? 0
      output[i] = (samples[i] ?? 0) - ((line[c] ?? 0) * (1 - t) + (line[c + 1] ?? 0) * t)
    }
  }
}

/** Solve for the terms. A term that the samples cannot tell from the others is zero. */
function solve(matrix: Float64Array, right: Float64Array) {
  const n = right.length
  const order = Array.from({ length: n }, (_, i) => i)
  const at = (row: number, column: number) => matrix[row * n + column] ?? 0
  const limit = 1e-13 * at(0, 0)
  const used: number[] = []
  // Eliminate with the largest pivot on the diagonal. The matrix is symmetric.
  while (order.length) {
    const best = order.reduce((a, b) => (at(b, b) > at(a, a) ? b : a))
    if (at(best, best) <= limit) break
    order.splice(order.indexOf(best), 1)
    used.push(best)
    for (const row of order) {
      const factor = at(row, best) / at(best, best)
      for (let column = 0; column < n; column++)
        matrix[row * n + column] = at(row, column) - factor * at(best, column)
      right[row] = (right[row] ?? 0) - factor * (right[best] ?? 0)
    }
  }
  const found = new Float64Array(n)
  for (const row of used.reverse()) {
    let sum = right[row] ?? 0
    for (const column of used) if (column !== row) sum -= at(row, column) * (found[column] ?? 0)
    found[row] = sum / at(row, row)
  }
  return found
}

/** Add up powers of the position and the samples, in tiles whose size never changes. */
function surfaceScan(
  { width, height }: { readonly width: number; readonly height: number },
  reading: Reading,
  order: number,
): Scan<Surface> {
  const powers = 2 * order + 1
  const side = order + 1
  // Sums over present samples of x^i y^j, and of the sample times x^i y^j.
  const places = new Float64Array(powers * powers)
  const samplesAt = new Float64Array(side * side)
  const rowPlaces = new Float64Array(powers)
  const rowSamples = new Float64Array(side)
  const buffer = scratch()
  // Sums stay small when samples count from the first one.
  let zero = Number.NaN
  return {
    add(tile) {
      const { samples } = readWindow(tile, tile, reading, 0, 0, buffer)
      for (let y = 0, i = 0; y < tile.height; y++) {
        rowPlaces.fill(0)
        rowSamples.fill(0)
        for (let x = 0; x < tile.width; x++, i++) {
          const sample = samples[i] ?? 0
          if (Number.isNaN(sample)) continue
          if (Number.isNaN(zero)) zero = sample
          const across = (2 * (tile.x + x) + 1) / width - 1
          let power = 1
          for (let p = 0; p < powers; p++) {
            rowPlaces[p] = (rowPlaces[p] ?? 0) + power
            if (p < side) rowSamples[p] = (rowSamples[p] ?? 0) + power * (sample - zero)
            power *= across
          }
        }
        const down = (2 * (tile.y + y) + 1) / height - 1
        let power = 1
        for (let q = 0; q < powers; q++) {
          for (let p = 0; p < powers; p++)
            places[q * powers + p] = (places[q * powers + p] ?? 0) + power * (rowPlaces[p] ?? 0)
          if (q < side)
            for (let p = 0; p < side; p++)
              samplesAt[q * side + p] =
                (samplesAt[q * side + p] ?? 0) + power * (rowSamples[p] ?? 0)
          power *= down
        }
      }
    },
    finish() {
      const terms: { readonly i: number; readonly j: number }[] = []
      for (let j = 0; j <= order; j++) for (let i = 0; i + j <= order; i++) terms.push({ i, j })
      const matrix = Float64Array.from(
        terms.flatMap((a) => terms.map((b) => places[(a.j + b.j) * powers + a.i + b.i] ?? 0)),
      )
      const right = Float64Array.from(terms, ({ i, j }) => samplesAt[j * side + i] ?? 0)
      const factors = new Float64Array(side * side)
      solve(matrix, right).forEach((factor, t) => {
        const term = terms[t]
        if (term) factors[term.j * side + term.i] = factor
      })
      factors[0] = (factors[0] ?? 0) + (Number.isNaN(zero) ? 0 : zero)
      return new Surface(order, factors)
    },
  }
}

function subtractSurface(
  tile: Tile,
  reading: Reading,
  { order, factors }: Surface,
  { width, height }: { readonly width: number; readonly height: number },
  output: NumberSamples,
  buffer: ReturnType<typeof scratch>,
) {
  const { samples } = readWindow(tile, tile, reading, 0, 0, buffer)
  const side = order + 1
  const line = new Float64Array(4)
  for (let y = 0, i = 0; y < tile.height; y++) {
    const down = (2 * (tile.y + y) + 1) / height - 1
    for (let p = 0; p < side; p++) {
      let sum = 0
      for (let q = order; q >= 0; q--) sum = sum * down + (factors[q * side + p] ?? 0)
      line[p] = sum
    }
    const [a = 0, b = 0, c = 0, d = 0] = line
    for (let x = 0; x < tile.width; x++, i++) {
      const across = (2 * (tile.x + x) + 1) / width - 1
      output[i] = (samples[i] ?? 0) - (((d * across + c) * across + b) * across + a)
    }
  }
}

const small = /^u?int(?:8|16)$/u

export function connect(input: Step, values: OperationJsonObject, context: Context): Step {
  const { size, surface, percentile = 50 } = values
  if (surface !== undefined && values.percentile !== undefined)
    throw invalidInput('"percentile" belongs to "size". A surface uses every sample.')
  const chosen = measured(input, values, context)
  const { image, channel, missing, component, step: from } = chosen
  const { factorX, factorY } = input.layout
  const cell = Number(size)
  const skipped = size !== undefined && Math.max(cell / factorX, cell / factorY) < 0.5
  const notes = skipped ? [skippedNote(context, 'size', cell)] : digitsNote(image, context)
  if (skipped && from.components.length === 1) return { ...from, notes: [...from.notes, ...notes] }
  const { width, height } = image
  const narrow = small.test(image.type) || image.type === 'float32'
  const reading = { channel, missing }
  const key = stepKey(input, context, values)
  const buffer = scratch()
  const scan = { key: `${key}:background`, needs: [], image, block: pass }
  const type = narrow ? 'float32' : 'float64'
  const shape = { type, kind: 'values', scratch: 8 } as const
  const make = () => {
    if (skipped)
      return pixelImage(context, image, { ...shape, key }, (tile, _, output) =>
        output.set(readWindow(tile, tile, reading, 0, 0, buffer).samples),
      )
    if (surface !== undefined) {
      const value = ownValue(context, {
        ...scan,
        bytes: 8 * pass * pass,
        begin: () => surfaceScan(image, reading, Number(surface)),
      })
      return pixelImage(
        context,
        image,
        { ...shape, key, values: [value] },
        (tile, _, output, [made]) =>
          subtractSurface(tile, reading, given(made, Surface), image, output, buffer),
      )
    }
    const count = (length: number, factor: number) =>
      Math.min(length, Math.max(1, Math.round((length * factor) / cell)))
    const cells = { width, height, columns: count(width, factorX), rows: count(height, factorY) }
    const { columns, rows } = cells
    const value = ownValue(context, {
      ...scan,
      bytes:
        (tallest(cells) + pass) * width * (narrow ? 4 : 8) +
        8 * (tallest(cells) * Math.ceil(width / columns) + 3 * columns * rows + pass * pass),
      begin: () => cellScan(cells, reading, Number(percentile), narrow),
    })
    return pixelImage(
      context,
      image,
      { ...shape, key, values: [value] },
      (tile, _, output, [made]) =>
        subtractMesh(tile, reading, given(made, Mesh), cells, output, buffer),
    )
  }
  // The difference has the unit of the input, and its black and white are not known.
  const { conversion } = component
  const result = oneComponent(from, make(), {
    ...component,
    missing: [],
    ...(conversion ? { conversion: { ...conversion, offset: 0 } } : {}),
  })
  return { ...result, notes: [...result.notes, ...notes] }
}
