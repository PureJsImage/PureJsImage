import type { Area, Samples, Tile } from '../../engine/types.ts'

/** Samples that mean "nothing was measured here", in the type of the samples. */
export type Markers = readonly (number | bigint)[]

/** One component of an area as float64 samples, with its neighbours. A missing sample is NaN. */
export interface Window {
  readonly width: number
  readonly height: number
  readonly samples: Float64Array
  /** Samples from one row to the next. `start` is the first sample of the area. */
  readonly stride: number
  readonly start: number
  /** Some sample is missing. */
  readonly holes: boolean
}

const isMissing = (value: number | bigint, markers: Markers) => {
  for (let i = 0; i < markers.length; i++) if (value === markers[i]) return true
  return false
}

const isFloat = (data: Samples) => data instanceof Float32Array || data instanceof Float64Array

/** A buffer that a kernel uses again for every tile. It grows when a tile is larger. */
export function scratch() {
  let buffer = new Float64Array(0)
  return (length: number) => {
    if (buffer.length < length) buffer = new Float64Array(length)
    return buffer.subarray(0, length)
  }
}

export interface Reading {
  readonly channel: number
  readonly missing: Markers
}

/**
 * Read `area` and the neighbours that `tile` holds. Outside the image, the nearest edge sample
 * repeats. Infinite samples count as missing.
 */
export function readWindow(
  tile: Tile,
  { x, y, width, height }: Area,
  { channel, missing }: Reading,
  reachX: number,
  reachY: number,
  buffer: (length: number) => Float64Array,
): Window {
  const stride = width + 2 * reachX
  const rows = height + 2 * reachY
  const samples = buffer(stride * rows)
  const { data, channels } = tile
  const exact = data instanceof BigInt64Array || data instanceof BigUint64Array
  const plain = !missing.length && !exact && !isFloat(data)
  const left = tile.x - x + reachX
  const right = left + tile.width
  let holes = false
  for (let row = 0; row < rows; row++) {
    const line = Math.min(tile.height - 1, Math.max(0, y - reachY + row - tile.y))
    const to = row * stride
    let from = line * tile.stride + channel
    if (plain)
      for (let i = to + left; i < to + right; i++, from += channels) samples[i] = Number(data[from])
    else
      for (let i = to + left; i < to + right; i++, from += channels) {
        const sample = data[from] ?? 0
        const value = Number(sample)
        if (value - value === 0 && !isMissing(sample, missing)) samples[i] = value
        else {
          samples[i] = Number.NaN
          holes = true
        }
      }
    if (left) samples.fill(samples[to + left] ?? 0, to, to + left)
    if (right < stride) samples.fill(samples[to + right - 1] ?? 0, to + right, to + stride)
  }
  return { width, height, samples, stride, start: reachY * stride + reachX, holes }
}
