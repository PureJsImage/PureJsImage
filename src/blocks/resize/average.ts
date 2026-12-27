import type { Area, Samples, SampleType, Tile } from '../../engine/types.ts'
import { remainder } from '../../sample-sum.ts'
import { presentColor } from '../shared/markers.ts'
import { difference, type Markers, meanOf, readWindow, scratch } from '../shared/window.ts'
import type { Component } from '../step.ts'

/**
 * The first source sample of each output pixel, and the end of the last one. A sample belongs to the
 * pixel that holds its middle, as in the box filter of Pillow.
 */
export function cellEdges(from: number, to: number): Int32Array {
  const scale = from / to
  return Int32Array.from({ length: to + 1 }, (_, i) => Math.floor(i * scale + 0.5))
}

/** The source sample under the middle of each output pixel. */
export function middles(from: number, to: number): Int32Array {
  const scale = from / to
  return Int32Array.from({ length: to }, (_, i) =>
    Math.min(from - 1, Math.floor((i + 0.5) * scale)),
  )
}

/**
 * Add samples to the sums of the output pixels that they fall into. `cells` are the output pixels
 * that `sums` and `totals` hold. Without `weights`, every sample counts once.
 */
function addSamples(
  { x, y, width, height }: Area,
  samples: Float64Array,
  weights: Float64Array | undefined,
  across: Int32Array,
  down: Int32Array,
  cells: Area,
  sums: Float64Array,
  totals: Float64Array | undefined,
) {
  let first = cells.x
  while (first + 1 < across.length && (across[first + 1] ?? 0) <= x) first++
  let last = first
  while (last < cells.x + cells.width && (across[last] ?? 0) < x + width) last++
  const bottom = cells.y + cells.height
  let row = cells.y
  for (let line = 0; line < height; line++) {
    while (row < bottom && (down[row + 1] ?? 0) <= y + line) row++
    if (row === bottom) return
    if ((down[row] ?? 0) > y + line) continue
    let to = (row - cells.y) * cells.width + first - cells.x
    for (let column = first; column < last; column++, to++) {
      const start = line * width - x
      const end = start + Math.min(x + width, across[column + 1] ?? 0)
      let i = start + Math.max(x, across[column] ?? 0)
      let sum = 0
      let total = 0
      if (weights)
        for (; i < end; i++) {
          const weight = weights[i] ?? 0
          sum += (samples[i] ?? 0) * weight
          total += weight
        }
      else {
        total = end - i
        for (; i < end; i++) sum += samples[i] ?? 0
      }
      sums[to] = (sums[to] ?? 0) + sum
      if (totals) totals[to] = (totals[to] ?? 0) + total
    }
  }
}

/** Weights of 0 for missing samples, which become 0 themselves. */
function weigh(samples: Float64Array, weights: Float64Array) {
  for (let i = 0; i < samples.length; i++) {
    const missing = Number.isNaN(samples[i])
    weights[i] = missing ? 0 : 1
    if (missing) samples[i] = 0
  }
  return weights
}

const count = (samples: Float64Array) => {
  for (let i = 0; i < samples.length; i++) if (samples[i]) samples[i] = 1
}

/** Averages of the source samples in each output pixel. */
export interface Averager {
  /** Float64 numbers for each output pixel. */
  readonly planes: number
  add(tile: Tile, cells: Area, sums: Float64Array): void
  /** Write rows of `cells`. `start` is the first sample in `output`. */
  write(
    cells: Area,
    sums: Float64Array,
    rows: number,
    output: Samples,
    start: number,
    stride: number,
  ): void
}

const never: Markers = []

/** A sum, a count and a correction or integer origin per output cell, even across input tiles. */
export function average64(
  components: readonly Component[],
  across: Int32Array,
  down: Int32Array,
  type: SampleType,
  color: boolean,
): Averager {
  const channels = components.length
  const alpha = color && channels === 4
  const markers =
    color && components.some((c) => c.missing.length) ? components.map((c) => c.missing) : undefined
  const visible = (data: Samples, at: number) => {
    let present = false
    for (let c = 0; c < channels; c++) {
      const value = data[at + c] ?? 0
      if (!Number.isFinite(Number(value))) return false
      if (c < 3 && !components[c]?.missing.includes(value)) present = true
    }
    return present
  }
  const references = (sums: Float64Array) => {
    const count = sums.length / 3
    const start = sums.byteOffset + 16 * count
    if (type === 'uint64') return new BigUint64Array(sums.buffer, start, count)
    if (type === 'int64') return new BigInt64Array(sums.buffer, start, count)
    return sums.subarray(2 * count)
  }
  return {
    planes: 3 * channels,
    add(tile, cells, sums) {
      const refs = references(sums)
      const count = refs.length
      const right = cells.x + cells.width
      const bottom = cells.y + cells.height
      let first = cells.x
      while (first < right && (across[first + 1] ?? 0) <= tile.x) first++
      let row = cells.y
      for (let y = 0; y < tile.height; y++) {
        while (row < bottom && (down[row + 1] ?? 0) <= tile.y + y) row++
        if (row === bottom) break
        if ((down[row] ?? 0) > tile.y + y) continue
        for (let x = 0, col = first, at = y * tile.stride; x < tile.width; x++, at += channels) {
          while (col < right && (across[col + 1] ?? 0) <= tile.x + x) col++
          if (col === right) break
          const cell = (row - cells.y) * cells.width + col - cells.x
          if (color && !visible(tile.data, at)) continue
          const opacity = alpha ? Number(tile.data[at + 3]) : 1
          for (let c = 0; c < channels; c++) {
            const value = tile.data[at + c] ?? 0
            if (
              !color &&
              (!Number.isFinite(Number(value)) || components[c]?.missing.includes(value))
            )
              continue
            const weight = c === 3 ? 1 : opacity
            if (!weight) continue
            const i = cell + c * cells.width * cells.height
            const n = sums[count + i] ?? 0
            const sum = sums[i] ?? 0
            if (typeof value === 'number') {
              const term = weight * value
              const next = sum + term
              refs[i] = Number(refs[i]) + remainder(sum, term, next)
              sums[i] = next
            } else {
              if (!n) refs[i] = value
              sums[i] = sum + weight * difference(value, refs[i] ?? 0)
            }
            sums[count + i] = n + weight
          }
        }
      }
    },
    write({ width, height }, sums, rows, output, start, stride) {
      const refs = references(sums)
      for (let c = 0; c < channels; c++)
        for (let y = 0, i = c * width * height; y < rows; y++)
          for (let x = 0; x < width; x++, i++) {
            const n = sums[refs.length + i] ?? 0
            const at = start + y * stride + x * channels + c
            const base = refs[i] ?? 0
            const sum = sums[i] ?? 0
            if (typeof base === 'bigint' && color) {
              output[at] = n ? base + BigInt(Math.round(sum / n)) : 0n
            } else if (n)
              output[at] = typeof base === 'number' ? (sum + base) / n : meanOf(base, sum, n)
            else if (alpha && sums[refs.length + (3 * height + y) * width + x]) output[at] = 0
            else output[at] = color ? Number(components[c]?.missing[0] ?? 0) : Number.NaN
            if (markers && c === 2 && n)
              presentColor(output, at - 2, markers, Number(output[at - 2]))
          }
    },
  }
}

/** Every component on its own. A pixel without any sample is missing, which is NaN. */
export function averageValues(
  components: readonly Component[],
  across: Int32Array,
  down: Int32Array,
  marked: boolean,
): Averager {
  const channels = components.length
  const read = scratch()
  const work = scratch()
  return {
    planes: 2 * channels,
    add(tile, cells, sums) {
      const size = cells.width * cells.height
      for (let channel = 0; channel < channels; channel++) {
        const missing = components[channel]?.missing ?? never
        const { samples, holes } = readWindow(tile, tile, { channel, missing }, 0, 0, read)
        const weights = holes ? weigh(samples, work(samples.length)) : undefined
        if (marked) count(samples)
        const plane = (i: number) => sums.subarray(i * size, (i + 1) * size)
        const totals = plane(2 * channel + 1)
        addSamples(tile, samples, weights, across, down, cells, plane(2 * channel), totals)
      }
    },
    write({ width, height }, sums, rows, output, start, stride) {
      const to: { [index: number]: number | bigint } = output
      const size = width * height
      for (let channel = 0; channel < channels; channel++)
        for (let row = 0, i = 2 * channel * size; row < rows; row++)
          for (
            let x = 0, at = start + row * stride + channel;
            x < width;
            x++, i++, at += channels
          ) {
            const total = sums[i + size] ?? 0
            to[at] = total ? (sums[i] ?? 0) / total : Number.NaN
          }
    },
  }
}

/**
 * Colors together. A transparent pixel does not color its neighbours, and a pixel is missing only
 * when all of its colors are.
 */
export function averageColors(
  components: readonly Component[],
  across: Int32Array,
  down: Int32Array,
  whole: boolean,
): Averager {
  const channels = components.length
  const missing = components.slice(0, 3).map((component) => component.missing)
  const marked = missing.some((markers) => markers.length)
  const alpha = channels === 4
  const read = scratch()
  const work = scratch()
  const fill = components.map((component) => Number(component.missing[0] ?? 0))

  /** 1 for a pixel that is present and 0 for a missing one. */
  function presence({ data, stride, width, height }: Tile, weights: Float64Array) {
    for (let row = 0, i = 0; row < height; row++)
      for (let x = 0, at = row * stride; x < width; x++, i++, at += channels) {
        let present = 0
        for (let c = 0; c < 3 && !present; c++)
          present = missing[c]?.includes(data[at + c] ?? 0) ? 0 : 1
        weights[i] = present
      }
  }

  return {
    // Three colors with their weight, and then the opacity with its own.
    planes: alpha ? 6 : 4,
    add(tile, cells, sums) {
      const { width, height } = tile
      const pixels = width * height
      const size = cells.width * cells.height
      const plane = (i: number) => sums.subarray(i * size, (i + 1) * size)
      const all = marked || alpha || !whole ? work(2 * pixels) : undefined
      const present = all?.subarray(0, pixels).fill(1)
      const weights = all?.subarray(pixels)
      if (present && marked) presence(tile, present)
      const samples = (channel: number) =>
        readWindow(tile, tile, { channel, missing: never }, 0, 0, read).samples
      // A color that is not a number would spoil the whole average.
      if (present && !whole)
        for (let c = 0; c < channels; c++) {
          const found = samples(c)
          for (let i = 0; i < pixels; i++) if (Number.isNaN(found[i])) present[i] = 0
        }
      if (weights && present) {
        if (alpha) {
          const opacity = samples(3)
          for (let i = 0; i < pixels; i++) weights[i] = present[i] ? (opacity[i] ?? 0) : 0
          for (let i = 0; i < pixels; i++) if (!present[i]) opacity[i] = 0
          addSamples(tile, opacity, present, across, down, cells, plane(4), plane(5))
        } else weights.set(present)
      }
      for (let c = 0; c < 3; c++) {
        const found = samples(c)
        if (present && !whole) for (let i = 0; i < pixels; i++) if (!present[i]) found[i] = 0
        addSamples(tile, found, weights, across, down, cells, plane(c), c ? undefined : plane(3))
      }
    },
    write({ width, height }, sums, rows, output, start, stride) {
      const to: { [index: number]: number | bigint } = output
      const size = width * height
      const round = (value: number) => (whole ? Math.floor(value + 0.5) : value)
      for (let row = 0, i = 0; row < rows; row++)
        for (let x = 0, at = start + row * stride; x < width; x++, i++, at += channels) {
          const total = sums[3 * size + i] ?? 0
          const pixels = alpha ? (sums[5 * size + i] ?? 0) : total
          for (let c = 0; c < 3; c++)
            to[at + c] = total
              ? round((sums[c * size + i] ?? 0) / total)
              : pixels
                ? 0
                : (fill[c] ?? 0)
          if (marked && total) presentColor(output, at, missing, (sums[i] ?? 0) / total)
          if (alpha) to[at + 3] = pixels ? round((sums[4 * size + i] ?? 0) / pixels) : 0
        }
    },
  }
}

/** Copy the sample under the middle of each output pixel, for the ones that lie in the tile. */
export function pickMiddles(
  { x, y, width, height, stride, channels, data }: Tile,
  across: Int32Array,
  down: Int32Array,
  cells: Area,
  output: Samples,
  start: number,
  outputStride: number,
) {
  const to: { [index: number]: number | bigint } = output
  for (let row = 0; row < cells.height; row++) {
    const line = (down[cells.y + row] ?? 0) - y
    if (line < 0 || line >= height) continue
    for (let column = 0; column < cells.width; column++) {
      const from = (across[cells.x + column] ?? 0) - x
      if (from >= 0 && from < width)
        to[start + row * outputStride + column] = data[line * stride + from * channels] ?? 0
    }
  }
}
