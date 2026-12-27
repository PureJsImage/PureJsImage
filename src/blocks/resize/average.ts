import type { Area, Samples, SampleType, Tile } from '../../engine/types.ts'
import { invalidInput } from '../../errors.ts'
import { remainder } from '../../sample-sum.ts'
import { presentColor } from '../shared/markers.ts'
import { difference, type Markers, meanOf } from '../shared/window.ts'
import type { Component } from '../step.ts'

/**
 * The first source sample of each output pixel, and the end of the last one. A sample belongs to the
 * pixel that holds its middle. Round a boundary exactly halfway up to the next index.
 */
export function cellEdges(from: number, to: number): Int32Array {
  return Int32Array.from({ length: to + 1 }, (_, i) => Math.floor((2 * i * from + to) / (2 * to)))
}

/** Multiply before dividing so an exact middle cannot fall one sample short. */
export function middle(i: number, from: number, to: number) {
  return Math.floor(((2 * i + 1) * from) / (2 * to))
}

export function middles(from: number, to: number): Int32Array {
  return Int32Array.from({ length: to }, (_, i) => middle(i, from, to))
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

function checkedMean(sum: number, count: number) {
  const mean = sum / count
  if (!Number.isFinite(mean) || !Number.isFinite(count))
    throw invalidInput(
      'The sum exceeds the range of float64. Rescale the samples before measuring.',
    )
  return mean
}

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
            } else if (n) {
              output[at] =
                typeof base === 'number' ? checkedMean(sum + base, n) : meanOf(base, sum, n)
            } else if (alpha && sums[refs.length + (3 * height + y) * width + x]) output[at] = 0
            else output[at] = color ? Number(components[c]?.missing[0] ?? NaN) : Number.NaN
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
  return {
    planes: 3 * channels,
    add({ x, y, width, height, data, stride }, cells, sums) {
      const size = cells.width * cells.height
      let first = cells.x
      const right = first + cells.width
      while (first < right && (across[first + 1] ?? 0) <= x) first++
      const bottom = cells.y + cells.height
      for (let channel = 0; channel < channels; channel++) {
        const missing = components[channel]?.missing ?? never
        let row = cells.y
        for (let line = 0; line < height; line++) {
          while (row < bottom && (down[row + 1] ?? 0) <= y + line) row++
          if (row === bottom) break
          if ((down[row] ?? 0) > y + line) continue
          let at = line * stride + channel
          let cell = (3 * channel * cells.height + row - cells.y) * cells.width + first - cells.x
          for (let col = first; col < right && (across[col] ?? 0) < x + width; col++, cell++) {
            const end = line * stride + Math.min(width, (across[col + 1] ?? 0) - x) * channels
            let sum = sums[cell] ?? 0
            let total = sums[cell + size] ?? 0
            let low = sums[cell + 2 * size] ?? 0
            for (; at < end; at += channels) {
              const raw = data[at] ?? 0
              const sample = Number(raw)
              if (!Number.isFinite(sample) || (missing.length && missing.includes(raw))) continue
              const value = marked ? Number(sample !== 0) : sample
              const next = sum + value
              low += remainder(sum, value, next)
              sum = next
              total++
            }
            sums[cell] = sum
            sums[cell + size] = total
            sums[cell + 2 * size] = low
          }
        }
      }
    },
    write({ width, height }, sums, rows, output, start, stride) {
      const to: { [index: number]: number | bigint } = output
      const size = width * height
      for (let channel = 0; channel < channels; channel++)
        for (let row = 0, i = 3 * channel * size; row < rows; row++)
          for (
            let x = 0, at = start + row * stride + channel;
            x < width;
            x++, i++, at += channels
          ) {
            const total = sums[i + size] ?? 0
            to[at] = total
              ? checkedMean((sums[i] ?? 0) + (sums[i + 2 * size] ?? 0), total)
              : Number.NaN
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
): Averager {
  const channels = components.length
  const missing = components.slice(0, 3).map((component) => component.missing)
  const marked = missing.some((markers) => markers.length)
  const alpha = channels === 4
  const fill = components.map((component) => Number(component.missing[0] ?? 0))

  return {
    // Three colors, their combined weight and, for alpha, the count of present pixels.
    planes: alpha ? 5 : 4,
    add({ x, y, width, height, data, stride }, cells, sums) {
      const size = cells.width * cells.height
      const right = cells.x + cells.width
      const bottom = cells.y + cells.height
      let first = cells.x
      while (first < right && (across[first + 1] ?? 0) <= x) first++
      let row = cells.y
      for (let line = 0; line < height; line++) {
        while (row < bottom && (down[row + 1] ?? 0) <= y + line) row++
        if (row === bottom) break
        if ((down[row] ?? 0) > y + line) continue
        let at = line * stride
        let cell = (row - cells.y) * cells.width + first - cells.x
        for (let col = first; col < right && (across[col] ?? 0) < x + width; col++, cell++) {
          const end = line * stride + Math.min(width, (across[col + 1] ?? 0) - x) * channels
          let red = 0
          let green = 0
          let blue = 0
          let weight = 0
          let pixels = 0
          for (; at < end; at += channels) {
            const r = data[at] ?? 0
            const g = data[at + 1] ?? 0
            const b = data[at + 2] ?? 0
            if (
              marked &&
              missing[0]?.includes(r) &&
              missing[1]?.includes(g) &&
              missing[2]?.includes(b)
            )
              continue
            const opacity = alpha ? Number(data[at + 3]) : 1
            red += Number(r) * opacity
            green += Number(g) * opacity
            blue += Number(b) * opacity
            weight += opacity
            pixels++
          }
          sums[cell] = (sums[cell] ?? 0) + red
          sums[cell + size] = (sums[cell + size] ?? 0) + green
          sums[cell + 2 * size] = (sums[cell + 2 * size] ?? 0) + blue
          sums[cell + 3 * size] = (sums[cell + 3 * size] ?? 0) + weight
          if (alpha) {
            sums[cell + 4 * size] = (sums[cell + 4 * size] ?? 0) + pixels
          }
        }
      }
    },
    write({ width, height }, sums, rows, output, start, stride) {
      const to: { [index: number]: number | bigint } = output
      const size = width * height
      const round = (value: number) => Math.floor(value + 0.5)
      for (let row = 0, i = 0; row < rows; row++)
        for (let x = 0, at = start + row * stride; x < width; x++, i++, at += channels) {
          const total = sums[3 * size + i] ?? 0
          const pixels = alpha ? (sums[4 * size + i] ?? 0) : total
          for (let c = 0; c < 3; c++)
            to[at + c] = total
              ? round((sums[c * size + i] ?? 0) / total)
              : pixels
                ? 0
                : (fill[c] ?? 0)
          if (marked && total) presentColor(output, at, missing, (sums[i] ?? 0) / total)
          if (alpha) to[at + 3] = pixels ? round(total / pixels) : 0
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
