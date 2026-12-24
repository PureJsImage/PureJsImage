import { byte, type Small, side } from './small.ts'

/** Sums over any rectangle of cells, one table for each measurement. */
export class Sums {
  readonly #across: number
  readonly #down: number
  readonly #step: number
  readonly #tables: Float64Array

  constructor(across: number, down: number, fields: number) {
    this.#across = across
    this.#down = down
    this.#step = (across + 1) * (down + 1)
    this.#tables = new Float64Array(this.#step * fields)
  }

  /** Take the products of two lists as one measurement. */
  fill(field: number, a: Float32Array, b: Float32Array) {
    const t = this.#tables
    const wide = this.#across + 1
    for (let y = 0, cell = 0; y < this.#down; y++) {
      let line = 0
      for (let x = 0, i = field * this.#step + (y + 1) * wide + 1; x < this.#across; x++, i++) {
        line += Number(a[cell]) * Number(b[cell])
        cell++
        t[i] = Number(t[i - wide]) + line
      }
    }
  }

  /** The sum of the cells that lie at most `reach` cells away. */
  read(field: number, x: number, y: number, reach: number) {
    const t = this.#tables
    const i = field * this.#step
    const above = i + Math.max(0, y - reach) * (this.#across + 1)
    const below = i + Math.min(this.#down, y + reach + 1) * (this.#across + 1)
    const left = Math.max(0, x - reach)
    const right = Math.min(this.#across, x + reach + 1)
    return (
      Number(t[below + right]) -
      Number(t[above + right]) -
      Number(t[below + left]) +
      Number(t[above + left])
    )
  }
}

/** The value below which a share of the list lies. */
export function middle(values: ArrayLike<number>, share = 0.5) {
  const sorted = Float32Array.from(values).sort()
  return Number(sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * share))] ?? 0)
}

/** Mean brightness of both pictures in each cell. A share of 0 means that a cell is empty. */
export function cellMeans(small: Small, a: Uint8Array, b: Uint8Array) {
  const { width, height, across, down } = small
  const first = new Float32Array(across * down)
  const second = new Float32Array(across * down)
  const share = new Float32Array(across * down)
  for (let y = 0, i = 0; y < height; y++)
    for (let x = 0, line = (y >> 3) * across; x < width; x++, i++) {
      if (!a[i] || !b[i]) continue
      const cell = line + (x >> 3)
      first[cell] = Number(first[cell]) + Number(a[i])
      second[cell] = Number(second[cell]) + Number(b[i])
      share[cell] = Number(share[cell]) + 1
    }
  for (let i = 0; i < share.length; i++) {
    const n = Number(share[i])
    if (!n) continue
    first[i] = Number(first[i]) / n
    second[i] = Number(second[i]) / n
    share[i] = n / (side * side)
  }
  return { first, second, share }
}

/** Brightness of the second picture as `gain * first + offset`, for each cell. */
export interface Light {
  readonly gain: Float32Array
  readonly offset: Float32Array
}
/** The same for the pixels of the whole picture. */
export interface LightMap extends Light {
  /** Side of a cell. */
  readonly side: number
  readonly across: number
  /** What red, green and blue of the paper gain besides that. */
  readonly tint: readonly [number, number, number]
  /** Differences up to this one are left everywhere. */
  readonly rest: number
}

/** Moments of both pictures around each cell, with a weight for each cell. */
class Moments {
  readonly #sums: Sums
  readonly #one: Float32Array
  /** Means of both pictures around one cell. */
  first = 0
  second = 0
  /** How much the first picture varies there, and how much both vary together. */
  spread = 0
  both = 0

  constructor(across: number, down: number) {
    this.#sums = new Sums(across, down, 5)
    this.#one = new Float32Array(across * down).fill(1)
  }

  fill(weight: Float32Array, first: Float32Array, second: Float32Array) {
    const scaled = weight.map((w, i) => w * Number(first[i]))
    this.#sums.fill(0, weight, this.#one)
    this.#sums.fill(1, scaled, this.#one)
    this.#sums.fill(2, weight, second)
    this.#sums.fill(3, scaled, first)
    this.#sums.fill(4, scaled, second)
  }

  /** False when there is nothing around this cell. */
  read(x: number, y: number, reach: number) {
    const sums = this.#sums
    const n = sums.read(0, x, y, reach)
    if (n < 1) return false
    const p = sums.read(1, x, y, reach) / n
    const q = sums.read(2, x, y, reach) / n
    this.first = p
    this.second = q
    this.spread = Math.max(0, sums.read(3, x, y, reach) / n - p * p)
    this.both = sums.read(4, x, y, reach) / n - p * q
    return true
  }
}

type Means = ReturnType<typeof cellMeans>
type Size = Pick<Small, 'across' | 'down'>

/** Contrast of the second picture as a share of the first one, in most small parts with detail. */
export function contrastOf({ across, down }: Size, { first, second, share }: Means) {
  const near = new Moments(across, down)
  near.fill(share, first, second)
  const slopes: number[] = []
  for (let y = 0; y < down; y += 3)
    for (let x = 0; x < across; x += 3)
      if (near.read(x, y, 3) && near.spread > 60) slopes.push(near.both / near.spread)
  return slopes.length ? middle(slopes) : 1
}

/**
 * Follow the light in ever smaller parts of the picture. A cell that differs from the others
 * around it counts less in each round.
 */
export function lightOf({ across, down }: Size, means: Means, contrast: number): Light {
  const { first, second, share } = means
  const cells = across * down
  const gain = new Float32Array(cells).fill(1)
  const offset = new Float32Array(cells)
  const weight = share.slice()
  const apart = new Float32Array(cells)
  const near = new Moments(across, down)
  for (const reach of [32, 16, 10, 10]) {
    near.fill(weight, first, second)
    for (let y = 0, i = 0; y < down; y++)
      for (let x = 0; x < across; x++, i++) {
        if (!near.read(x, y, reach)) continue
        // Empty paper says nothing about contrast. There the usual one counts.
        const slope = (near.both + 60 * contrast) / (near.spread + 60)
        gain[i] = Math.max(0.1, Math.min(4, slope))
        offset[i] = near.second - Number(gain[i]) * near.first
      }
    for (let i = 0; i < cells; i++)
      apart[i] = share[i]
        ? Math.abs(Number(second[i]) - Number(gain[i]) * Number(first[i]) - Number(offset[i]))
        : 0
    const limit = 3 + 4 * middle(apart)
    for (let i = 0; i < cells; i++)
      weight[i] = Number(share[i]) / (1 + (Number(apart[i]) / limit) ** 2) ** 2
  }
  return { gain, offset }
}

/**
 * Take out what is left of the light. `group` numbers areas of one strong color, because a lamp
 * or a camera changes the brightness of a strong color in its own way.
 */
export function evenRest(small: Small, a: Uint8Array, b: Uint8Array, group: Uint32Array) {
  const { width, height, across, down } = small
  const { first, second, share } = cellMeans(small, a, b)
  const cells = across * down
  const rest = new Float32Array(cells)
  const apart = new Float32Array(cells)
  const weight = new Float32Array(cells)
  const one = new Float32Array(cells).fill(1)
  const sums = new Sums(across, down, 2)
  for (let i = 0; i < cells; i++) second[i] = Number(second[i]) - Number(first[i])
  for (const reach of [16, 8, 8]) {
    for (let i = 0; i < cells; i++)
      apart[i] = share[i] ? Math.abs(Number(second[i]) - Number(rest[i])) : 0
    const limit = 3 + 3 * middle(apart)
    for (let i = 0; i < cells; i++)
      weight[i] = share[i] ? (group[i] ? 0.2 : 1) / (1 + (Number(apart[i]) / limit) ** 2) ** 2 : 0
    sums.fill(0, weight, one)
    sums.fill(1, weight, second)
    for (let y = 0, i = 0; y < down; y++)
      for (let x = 0; x < across; x++, i++)
        rest[i] = sums.read(1, x, y, reach) / (sums.read(0, x, y, reach) + 0.5)
  }
  const groups = new Map<number, number[]>()
  for (let i = 0; i < cells; i++) {
    const color = Number(group[i])
    if (!color || !share[i]) continue
    // Colored text has no brightness of its own for a cell. Only areas do.
    let same = 0
    for (let v = -1; v <= 1; v++)
      for (let u = -1; u <= 1; u++) if (group[i + v * across + u] === color) same++
    if (same < 5) continue
    const list = groups.get(color)
    if (list) list.push(i)
    else groups.set(color, [i])
  }
  for (const list of groups.values()) {
    if (list.length < 30) continue
    const usual = middle(list.map((i) => Number(second[i]) - Number(rest[i])))
    for (const i of list) rest[i] = Number(rest[i]) + Math.max(-30, Math.min(30, usual))
  }
  for (let y = 0, i = 0; y < height; y++)
    for (let x = 0, line = (y >> 3) * across; x < width; x++, i++)
      if (a[i]) a[i] = byte(Number(a[i]) + Number(rest[line + (x >> 3)]))
}
