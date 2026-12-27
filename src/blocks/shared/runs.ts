import { is64Bit } from '../../engine/tile.ts'
import type { Area, Scan, Tile } from '../../engine/types.ts'
import { invalidInput } from '../../errors.ts'
import { type Reading, readWindow, scratch } from './window.ts'

/**
 * Marked pixels as parts of rows. Run `i` covers columns `from[i]` up to `to[i]`. The runs of row
 * `y` are `first[y]` up to `first[y + 1]`.
 */
export class Rows {
  readonly width: number
  readonly height: number
  readonly first: Uint32Array
  readonly from: Uint32Array
  readonly to: Uint32Array
  constructor(
    { width, height }: { readonly width: number; readonly height: number },
    { first, from, to }: Pick<Rows, 'first' | 'from' | 'to'>,
  ) {
    this.width = width
    this.height = height
    this.first = first
    this.from = from
    this.to = to
  }
}

/** Numbered objects. Touching runs of one row belong to different objects. */
export class Runs extends Rows {
  /** The object of each run. Counts from 1. */
  readonly object: Uint32Array
  readonly count: number
  /** The number that the image stores for each object. Omitted when objects count from 1. */
  readonly numbers?: Uint32Array | BigUint64Array | BigInt64Array
  constructor(
    size: { readonly width: number; readonly height: number },
    rows: Pick<Rows, 'first' | 'from' | 'to'>,
    object: Uint32Array,
    count: number,
    numbers?: Uint32Array | BigUint64Array | BigInt64Array,
  ) {
    super(size, rows)
    this.object = object
    this.count = count
    if (numbers) this.numbers = numbers
  }
}

/** Memory for runs that most masks do not exceed. */
export const runBytes = (width: number, height: number) =>
  Math.ceil(width * height * 0.25) + width * 256 * 4 + height * 4

/** A list of numbers that says how much memory it takes. */
export class Numbers {
  data = new Uint32Array(4096)
  length = 0
  readonly #more: (bytes: number) => void
  constructor(more: (bytes: number) => void) {
    this.#more = more
  }
  push(value: number) {
    if (this.length === this.data.length) {
      this.#more(this.data.byteLength * 2)
      const data = new Uint32Array(this.length * 2)
      data.set(this.data)
      this.#more(-this.data.byteLength)
      this.data = data
    }
    this.data[this.length++] = value
  }
  get used() {
    return this.data.subarray(0, this.length)
  }
}

/**
 * Collect the marked pixels of a mask, or the objects of a label image, in one pass. Stored labels
 * keep their numbers and stay apart, even where two of them touch.
 */
export function collectRuns(
  { width, height }: { readonly width: number; readonly height: number },
  reading: Reading,
  labels: boolean,
  grow: (bytes: number) => void,
): Scan<Rows> {
  const first = new Uint32Array(height + 1)
  const line = labels ? new Uint32Array(width * 256) : new Uint8Array(width * 256)
  let used = line.byteLength + first.byteLength
  let reserved = runBytes(width, height)
  const more = (bytes: number) => {
    used += bytes
    if (used <= reserved) return
    grow(used - reserved)
    reserved = used
  }
  const from = new Numbers(more)
  const to = new Numbers(more)
  const value = new Numbers(more)
  const buffer = scratch()
  // Use dense IDs in the row buffer. The keys stay in the type stored in the file.
  let ids: Map<bigint, number> | undefined
  let signed = false
  const plain = !labels && reading.channel === 0 && !reading.missing.length

  function add(tile: Tile) {
    const { data, stride } = tile
    if (labels && is64Bit(data)) {
      ids ??= new Map()
      signed = data instanceof BigInt64Array
      for (let row = 0; row < tile.height; row++) {
        let at = row * stride + reading.channel
        for (let x = 0, i = row * width + tile.x; x < tile.width; x++, at += tile.channels, i++) {
          const sample = data[at] ?? 0n
          if (!sample || reading.missing.includes(sample)) {
            line[i] = 0
            continue
          }
          let id = ids.get(sample)
          if (id === undefined) {
            more(80)
            id = ids.size + 1
            ids.set(sample, id)
          }
          line[i] = id
        }
      }
    } else if (plain && data instanceof Uint8Array && tile.channels === 1)
      for (let row = 0; row < tile.height; row++)
        line.set(data.subarray(row * stride, row * stride + tile.width), row * width + tile.x)
    else {
      const { samples } = readWindow(tile, tile, reading, 0, 0, buffer)
      for (let row = 0, i = 0; row < tile.height; row++)
        for (let x = 0, at = row * width + tile.x; x < tile.width; x++, i++) {
          const sample = samples[i] ?? 0
          const number = labels ? (Number.isNaN(sample) ? 0 : sample) : sample ? 1 : 0
          if (number < 0 || number > 0xffffffff || !Number.isInteger(number))
            throw invalidInput('Numbered objects need whole numbers from 0 to 4,294,967,295.')
          line[at + x] = Number.isNaN(sample) ? 0 : number
        }
    }
    if (tile.x + tile.width < width) return
    for (let row = 0; row < tile.height; row++) {
      const start = row * width
      const end = start + width
      first[tile.y + row] = from.length
      for (let i = start; i < end; ) {
        const number = line[i] ?? 0
        const left = i++
        if (!number) continue
        while (i < end && (labels ? line[i] === number : line[i])) i++
        from.push(left - start)
        to.push(i - start)
        if (labels) value.push(number)
      }
    }
  }

  return {
    add,
    finish() {
      first[height] = from.length
      const rows = { first, from: from.used, to: to.used }
      if (!labels) return new Rows({ width, height }, rows)
      more(4 * from.length)
      if (ids) {
        const Type = signed ? BigInt64Array : BigUint64Array
        const numbers = Type.from(ids.keys()).sort()
        const order = new Uint32Array(numbers.length + 1)
        for (let i = 0; i < numbers.length; i++) order[ids.get(numbers[i] ?? 0n) ?? 0] = i + 1
        return new Runs(
          { width, height },
          rows,
          value.used.map((id) => order[id] ?? 0),
          numbers.length,
          numbers,
        )
      }
      return numbered({ width, height }, rows, value.used)
    },
  }
}

type Parts = Pick<Rows, 'first' | 'from' | 'to'>
type Size = Pick<Rows, 'width' | 'height'>

function numbered(size: Size, runs: Parts, values: Uint32Array) {
  const numbers = Uint32Array.from(new Set(values)).sort()
  const order = new Map<number, number>()
  numbers.forEach((number, i) => {
    order.set(number, i + 1)
  })
  const object = values.map((number) => order.get(number) ?? 0)
  return new Runs(size, runs, object, numbers.length, numbers)
}

/** Join runs of neighbouring rows that touch, and number the objects in reading order. */
export function joinRuns(runs: Rows, corners: boolean): Runs {
  const { height, first, from, to } = runs
  const parent = new Uint32Array(from.length)
  for (let i = 0; i < parent.length; i++) parent[i] = i
  const root = (run: number) => {
    let i = run
    while (parent[i] !== i) {
      parent[i] = parent[parent[i] ?? 0] ?? 0
      i = parent[i] ?? 0
    }
    return i
  }
  const reach = corners ? 1 : 0
  for (let y = 1; y < height; y++) {
    const start = first[y] ?? 0
    const end = first[y + 1] ?? 0
    let above = first[y - 1] ?? 0
    for (let run = start; run < end; run++) {
      const left = from[run] ?? 0
      const right = (to[run] ?? 0) + reach
      while (above < start && (to[above] ?? 0) + reach <= left) above++
      for (let other = above; other < start && (from[other] ?? 0) < right; other++) {
        const a = root(other)
        const b = root(run)
        if (a < b) parent[b] = a
        else parent[a] = b
      }
    }
  }
  // The root is the first run of an object, so the numbers follow the reading order.
  let count = 0
  const object = parent
  for (let i = 0; i < object.length; i++) {
    const up = object[i] ?? 0
    object[i] = up === i ? ++count : (object[up] ?? 0)
  }
  return new Runs(runs, runs, object, count)
}

/** Draw a mask as ones, or objects with their numbers. */
export function drawRuns(
  runs: Rows,
  { x, y, width, height }: Area,
  output: Uint8Array | Uint32Array | BigInt64Array | BigUint64Array,
) {
  const { first, from, to } = runs
  const { object, numbers } = runs instanceof Runs ? runs : {}
  const right = x + width
  for (let row = 0; row < height; row++) {
    const end = first[y + row + 1] ?? 0
    // Find the first run that ends behind the left edge.
    let low = first[y + row] ?? 0
    let high = end
    while (low < high) {
      const middle = (low + high) >> 1
      if ((to[middle] ?? 0) <= x) low = middle + 1
      else high = middle
    }
    const at = row * width - x
    for (let i = low; i < end && (from[i] ?? 0) < right; i++) {
      const number = object ? (object[i] ?? 0) : 1
      const value = numbers ? (numbers[number - 1] ?? 0) : number
      const left = at + Math.max(x, from[i] ?? 0)
      const end = at + Math.min(right, to[i] ?? 0)
      if (is64Bit(output)) output.fill(BigInt(value), left, end)
      else output.fill(Number(value), left, end)
    }
  }
}
