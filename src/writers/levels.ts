import { present, presentWide } from '../blocks/shared/markers.ts'
import type { Samples } from '../engine/types.ts'
import type { WrittenImage } from '../programs/writer.ts'
import {
  allocate,
  bytesOf,
  isFloat,
  isWide,
  missingMarkers,
  type NumberSamples,
  sampleBytes,
} from './tiles.ts'

export interface Size {
  readonly width: number
  readonly height: number
}

/** Every level has half the size of the one before. The last one fits in a tile. */
export function levelSizes({ width, height }: Size, tile: number): readonly Size[] {
  const sizes = [{ width, height }]
  while (Math.max(width, height) > tile) {
    width = Math.ceil(width / 2)
    height = Math.ceil(height / 2)
    sizes.push({ width, height })
  }
  return sizes
}

export interface LevelTile extends Size {
  readonly level: number
  readonly column: number
  readonly row: number
  /** A packed tile of full size. The receiver may change it. */
  readonly data: Samples
}

interface Rows<T> {
  readonly data: T
  readonly start: number
  readonly stride: number
}

type Shrink = (from: Samples, stride: number, size: Size, to: Rows<Samples>) => void

/** Rows of every smaller level that wait for a full row of tiles. */
export const levelBytes = (sizes: readonly Size[], tile: number, pixelBytes: number) =>
  sizes.slice(1).reduce((sum, { width }) => sum + width * tile * pixelBytes, 0)

/**
 * Make the smaller levels of one plane from its tiles. The tiles of each level come out in rows,
 * from top to bottom. Tiles have an even size, so four samples that become one share a tile.
 */
export function levelMaker(
  image: WrittenImage,
  tile: number,
  sizes: readonly Size[],
  emit: (tile: LevelTile) => Promise<void>,
) {
  const { channels, type } = image
  const size = sampleBytes(type)
  const step = tile * channels
  const shrink = shrinker(image)
  const bands = sizes.map(({ width }, level) =>
    allocate(type, level === 0 ? 0 : width * tile * channels),
  )
  const scratch = allocate(type, sizes.length > 1 ? tile * step : 0)

  async function add(from: LevelTile): Promise<void> {
    const { level, column, row, width, height } = from
    const next = sizes[level + 1]
    const band = bands[level + 1]
    const current = sizes[level]
    if (next && band)
      shrink(from.data, step, from, {
        data: band,
        start: ((row % 2) * (tile / 2) * next.width + (column * tile) / 2) * channels,
        stride: next.width * channels,
      })
    await emit(from)
    if (!next || !band || !current || column * tile + width < current.width) return
    if (row % 2 === 0 && row * tile + height < current.height) return
    // The rows below are complete.
    const top = Math.floor(row / 2) * tile
    const rows = Math.min(tile, next.height - top)
    const input = bytesOf(band)
    const output = bytesOf(scratch)
    const stride = next.width * channels * size
    for (let x = 0; x < next.width; x += tile) {
      const wide = Math.min(tile, next.width - x)
      const bytes = wide * channels * size
      if (wide < tile || rows < tile) output.fill(0)
      for (let y = 0; y < rows; y++) {
        const start = y * stride + x * channels * size
        output.set(input.subarray(start, start + bytes), y * step * size)
      }
      await add({
        level: level + 1,
        column: x / tile,
        row: top / tile,
        width: wide,
        height: rows,
        data: scratch,
      })
    }
  }
  return add
}

/** Labels keep the first of four samples. All other images are averaged. */
function shrinker(image: WrittenImage): Shrink {
  const { channels, type, kind } = image
  if (kind === 'labels')
    return (from, stride, size, to) => {
      if (isWide(from) || isWide(to.data)) {
        // Copy a 64-bit sample as two halves.
        const pairs = ({ buffer, byteOffset, length }: Samples) =>
          new Uint32Array(buffer, byteOffset, length * 2)
        const rows = { data: pairs(to.data), start: to.start * 2, stride: to.stride * 2 }
        nearest(pairs(from), stride * 2, size, channels * 2, rows)
      } else nearest(from, stride, size, channels, { ...to, data: to.data })
    }
  const { marker = Number.NaN, others } = missingMarkers(image)
  const markers = [marker, ...others].filter(Number.isFinite)
  const wide =
    type === 'int64' || type === 'uint64'
      ? [...markers.map(BigInt), ...(image.wideMissing ?? [])]
      : []
  const weighted = kind === 'color' && (channels === 2 || channels === 4)
  const whole = !isFloat(type)
  const fill = Number.isNaN(marker) && whole ? 0 : marker
  return (from, stride, size, to) => {
    if (isWide(from) || isWide(to.data)) {
      if (isWide(from) && isWide(to.data))
        averageWide(from, stride, size, channels, { ...to, data: to.data }, marker, wide)
    } else if (weighted && markers.length)
      averageMarkedColor(from, stride, size, channels, { ...to, data: to.data }, whole, markers)
    else if (weighted) averageColor(from, stride, size, channels, { ...to, data: to.data }, whole)
    else
      average(from, stride, size, channels, { ...to, data: to.data }, whole, marker, markers, fill)
  }
}

function nearest(
  from: NumberSamples,
  stride: number,
  { width, height }: Size,
  channels: number,
  { data, start, stride: outStride }: Rows<NumberSamples>,
) {
  for (let y = 0; y < height; y += 2) {
    let to = start + (y / 2) * outStride
    const row = y * stride
    for (let x = 0; x < width; x += 2)
      for (let c = 0; c < channels; c++) data[to++] = from[row + x * channels + c] ?? 0
  }
}

/** The mean of the samples that are there. At an odd edge there are two of them, or one. */
function average(
  from: NumberSamples,
  stride: number,
  { width, height }: Size,
  channels: number,
  { data, start, stride: outStride }: Rows<NumberSamples>,
  whole: boolean,
  marker: number,
  markers: readonly number[],
  fill: number,
) {
  for (let y = 0; y < height; y += 2) {
    const down = y + 1 < height ? stride : 0
    let to = start + (y / 2) * outStride
    let at = y * stride
    for (let x = 0; x < width; x += 2) {
      const right = x + 1 < width ? channels : 0
      for (let c = 0; c < channels; c++, at++, to++) {
        const a = from[at] ?? 0
        const b = from[at + right] ?? 0
        const d = from[at + down] ?? 0
        const e = from[at + down + right] ?? 0
        let sum = 0
        let count = 0
        if (a !== marker && !Number.isNaN(a)) {
          sum = a
          count = 1
        }
        if (right > 0 && b !== marker && !Number.isNaN(b)) {
          sum += b
          count++
        }
        if (down > 0 && d !== marker && !Number.isNaN(d)) {
          sum += d
          count++
        }
        if (right > 0 && down > 0 && e !== marker && !Number.isNaN(e)) {
          sum += e
          count++
        }
        if (count === 0) data[to] = fill
        else {
          data[to] = whole ? Math.floor(sum / count + 0.5) : sum / count
          if (markers.length) {
            // Keep the writer's rule of preferring the larger neighbor after rounding.
            const rounded = data[to] ?? 0
            data[to] = present(data, rounded, rounded, markers)
          }
        }
      }
      at += channels
    }
  }
}

/** The last channel is opacity. A transparent pixel does not color its neighbors. */
function averageColor(
  from: NumberSamples,
  stride: number,
  { width, height }: Size,
  channels: number,
  { data, start, stride: outStride }: Rows<NumberSamples>,
  whole: boolean,
) {
  const last = channels - 1
  for (let y = 0; y < height; y += 2) {
    const down = y + 1 < height ? stride : 0
    let to = start + (y / 2) * outStride
    let at = y * stride
    for (let x = 0; x < width; x += 2) {
      const right = x + 1 < width ? channels : 0
      const a = from[at + last] ?? 0
      const b = from[at + right + last] ?? 0
      const d = from[at + down + last] ?? 0
      const e = from[at + down + right + last] ?? 0
      const sum = a + b + d + e
      for (let c = 0; c < last; c++) {
        const p = from[at + c] ?? 0
        const q = from[at + right + c] ?? 0
        const r = from[at + down + c] ?? 0
        const s = from[at + down + right + c] ?? 0
        const value = sum > 0 ? (p * a + q * b + r * d + s * e) / sum : (p + q + r + s) / 4
        data[to + c] = whole ? Math.floor(value + 0.5) : value
      }
      data[to + last] = whole ? Math.floor(sum / 4 + 0.5) : sum / 4
      to += channels
      at += 2 * channels
    }
  }
}

/** The writer has already replaced every missing sample with the first marker. */
function averageMarkedColor(
  from: NumberSamples,
  stride: number,
  { width, height }: Size,
  channels: number,
  { data, start, stride: outStride }: Rows<NumberSamples>,
  whole: boolean,
  markers: readonly number[],
) {
  const last = channels - 1
  const marker = markers[0] ?? Number.NaN
  for (let y = 0; y < height; y += 2)
    for (let x = 0; x < width; x += 2)
      for (let c = 0; c < channels; c++) {
        let sum = 0,
          count = 0,
          weighted = 0,
          weight = 0
        for (let row = y; row < Math.min(y + 2, height); row++)
          for (let column = x; column < Math.min(x + 2, width); column++) {
            const at = row * stride + column * channels
            const sample = from[at + c] ?? 0
            const alpha = from[at + last] ?? 0
            if (sample === marker || alpha === marker) continue
            sum += sample
            count++
            weighted += sample * alpha
            weight += alpha
          }
        const to = start + (y / 2) * outStride + (x / 2) * channels + c
        if (!count) data[to] = marker
        else {
          const value = c === last || !weight ? sum / count : weighted / weight
          data[to] = whole ? Math.floor(value + 0.5) : value
          data[to] = present(data, data[to] ?? 0, value, markers)
        }
      }
}

function averageWide(
  from: BigInt64Array | BigUint64Array,
  stride: number,
  { width, height }: Size,
  channels: number,
  { data, start, stride: outStride }: Rows<BigInt64Array | BigUint64Array>,
  marker: number,
  markers: readonly bigint[],
) {
  const missing = Number.isNaN(marker) ? markers[0] : BigInt(marker)
  for (let y = 0; y < height; y += 2)
    for (let x = 0; x < width; x += 2)
      for (let c = 0; c < channels; c++) {
        const at = y * stride + x * channels + c
        const to = start + (y / 2) * outStride + (x / 2) * channels + c
        let sum = 0n
        let count = 0n
        for (let i = 0; i < 4; i++) {
          const right = i % 2 && x + 1 < width ? channels : 0
          const value = from[at + right + (i > 1 && y + 1 < height ? stride : 0)] ?? 0n
          if (value === missing || (markers.length > 1 && markers.includes(value))) continue
          sum += value
          count++
        }
        if (count === 0n) data[to] = missing ?? 0n
        else {
          // Division of bigints cuts toward zero. Round half up as for the smaller types.
          const doubled = 2n * sum + count
          const cut = doubled / (2n * count)
          const value = doubled < 0n && cut * 2n * count !== doubled ? cut - 1n : cut
          data[to] = presentWide(data, value, sum, count, markers)
        }
      }
}
