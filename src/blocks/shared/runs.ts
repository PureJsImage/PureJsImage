import type { Area, Scan, Tile } from '../../engine/types.ts'
import { invalidInput } from '../../errors.ts'
import { type Reading, readWindow, scratch } from './window.ts'

/**
 * Objects as parts of rows. Run `i` covers columns `from[i]` up to `to[i]`. The runs of row `y` are
 * `first[y]` up to `first[y + 1]`.
 */
export class Runs {
  readonly width: number
  readonly height: number
  readonly first: Uint32Array
  readonly from: Uint32Array
  readonly to: Uint32Array
  /** The object of each run. Counts from 1. */
  readonly object: Uint32Array
  readonly count: number
  /** The number that the image stores for each object. Omitted when objects count from 1. */
  readonly numbers?: Uint32Array
  constructor(
    { width, height }: { readonly width: number; readonly height: number },
    { first, from, to }: Pick<Runs, 'first' | 'from' | 'to'>,
    object: Uint32Array,
    count: number,
    numbers?: Uint32Array,
  ) {
    this.width = width
    this.height = height
    this.first = first
    this.from = from
    this.to = to
    this.object = object
    this.count = count
    if (numbers) this.numbers = numbers
  }
}

/** Memory for runs that most masks do not exceed. */
export const runBytes = (width: number, height: number) =>
  Math.ceil(width * height * 0.25) + width * 256 * 4 + height * 4

class Numbers {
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
 * Collect the objects of a mask or a label image in one pass. In a mask, touching pixels are one
 * object, and objects are numbered in reading order. Stored labels keep their numbers and stay
 * apart, even where two of them touch.
 */
export function collectRuns(
  width: number,
  height: number,
  reading: Reading,
  { stored, corners }: { readonly stored: boolean; readonly corners: boolean },
  grow: (bytes: number) => void,
): Scan<Runs> {
  const first = new Uint32Array(height + 1)
  const line = new Uint32Array(width * 256)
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

  function add(tile: Tile) {
    const { samples } = readWindow(tile, tile, reading, 0, 0, buffer)
    for (let row = 0, i = 0; row < tile.height; row++)
      for (let x = 0, at = row * width + tile.x; x < tile.width; x++, i++) {
        const sample = samples[i] ?? 0
        const number = stored ? (Number.isNaN(sample) ? 0 : sample) : sample ? 1 : 0
        if (number < 0 || number > 0xffffffff || !Number.isInteger(number))
          throw invalidInput('Numbered objects need whole numbers from 0 to 4,294,967,295.')
        line[at + x] = number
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
        while (i < end && line[i] === number) i++
        from.push(left - start)
        to.push(i - start)
        value.push(number)
      }
    }
  }

  return {
    add,
    finish() {
      first[height] = from.length
      const runs = { first, from: from.used, to: to.used }
      more(4 * from.length)
      return stored
        ? numbered({ width, height }, runs, value.used)
        : joined({ width, height }, runs, corners)
    },
  }
}

type Rows = Pick<Runs, 'first' | 'from' | 'to'>
type Size = Pick<Runs, 'width' | 'height'>

function numbered(size: Size, runs: Rows, values: Uint32Array) {
  const numbers = Uint32Array.from(new Set(values)).sort()
  const order = new Map<number, number>()
  numbers.forEach((number, i) => {
    order.set(number, i + 1)
  })
  const object = values.map((number) => order.get(number) ?? 0)
  return new Runs(size, runs, object, numbers.length, numbers)
}

/** Join runs of neighbouring rows that touch. */
function joined(size: Size, runs: Rows, corners: boolean) {
  const { first, from, to } = runs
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
  for (let y = 1; y < size.height; y++) {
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
  return new Runs(size, runs, object, count)
}

/** Draw the objects with their numbers. */
export function drawRuns(
  { first, from, to, object, numbers }: Runs,
  { x, y, width, height }: Area,
  output: Uint32Array,
) {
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
      const number = object[i] ?? 0
      const value = numbers ? (numbers[number - 1] ?? 0) : number
      output.fill(value, at + Math.max(x, from[i] ?? 0), at + Math.min(right, to[i] ?? 0))
    }
  }
}
