import type { Area, Samples, SampleType, Tile } from '../engine/types.ts'
import { invalidInput, unsupportedOperation } from '../errors.ts'
import type { Change } from '../programs/types.ts'
import type { SampleWriter, WrittenImage } from '../programs/writer.ts'
import type { ImageRuntime } from '../runtime.ts'
import { littleEndian } from '../sample-bytes.ts'

export interface WriterOptions {
  readonly runtime: ImageRuntime
  /** Width and height of the stored tiles. A multiple of 16. */
  readonly tile?: number
  /** Without compression, a TIFF also goes to a sink that cannot replace earlier bytes. */
  readonly compression?: 'deflate' | 'none'
  /** Compressed tiles that a writer may keep in memory. The default is 64 MiB. */
  readonly holdBytes?: number
}

export const defaultHoldBytes = 64 * 1024 * 1024

export type NumberSamples = Exclude<Samples, BigInt64Array | BigUint64Array>

const arrays = {
  uint8: Uint8Array,
  uint16: Uint16Array,
  uint32: Uint32Array,
  int8: Int8Array,
  int16: Int16Array,
  int32: Int32Array,
  float32: Float32Array,
  float64: Float64Array,
  int64: BigInt64Array,
  uint64: BigUint64Array,
} as const satisfies Record<SampleType, new (length: number) => Samples>

export const allocate = (type: SampleType, length: number): Samples => new arrays[type](length)
export const sampleBytes = (type: SampleType) => arrays[type].BYTES_PER_ELEMENT
export const isFloat = (type: SampleType) => type === 'float32' || type === 'float64'
export const isWide = (data: Samples): data is BigInt64Array | BigUint64Array =>
  data instanceof BigInt64Array || data instanceof BigUint64Array

export const bytesOf = ({ buffer, byteOffset, byteLength }: Samples) =>
  new Uint8Array(buffer, byteOffset, byteLength)

const whole = (value: number) => Number.isSafeInteger(value) && value > 0

export function checkImage({ width, height, channels, type, axes = [] }: WrittenImage) {
  if (!littleEndian) throw unsupportedOperation('Writers need a little-endian computer')
  if (!whole(width) || !whole(height) || !whole(channels) || !(type in arrays))
    throw invalidInput('A writer needs a width, a height, channels and a sample type')
  for (const axis of axes)
    if (!axis.name || !whole(axis.length))
      throw invalidInput('Every axis of a stack needs a name and a length')
}

export function tileSize(size: number) {
  if (!whole(size) || size % 16 !== 0) throw invalidInput('A tile size must be a multiple of 16')
  return [size, size] as const
}

export const planeCount = ({ axes = [] }: WrittenImage) =>
  axes.reduce((count, axis) => count * axis.length, 1)

export interface TilePosition {
  readonly plane: number
  readonly column: number
  readonly row: number
  readonly lastOfRow: boolean
  readonly lastOfPlane: boolean
}

/** Says which tile comes next, and refuses any other. */
export function tileOrder(
  image: WrittenImage,
  [wide, tall]: readonly [number, number],
  passes = 1,
) {
  const { width, height, channels, type } = image
  const across = Math.ceil(width / wide)
  const perPlane = across * Math.ceil(height / tall)
  const total = perPlane * planeCount(image) * passes
  let next = 0
  return {
    take(tile: Tile): TilePosition {
      if (next === total) throw invalidInput('The writer already has every tile')
      const index = next % perPlane
      const column = index % across
      const row = (index - column) / across
      const x = column * wide
      const y = row * tall
      const w = Math.min(wide, width - x)
      const h = Math.min(tall, height - y)
      if (tile.x !== x || tile.y !== y || tile.width !== w || tile.height !== h)
        throw invalidInput(
          `The writer expects the tile at ${x}, ${y} with ${w} x ${h} pixels, and got ${tile.x}, ${tile.y} with ${tile.width} x ${tile.height}`,
        )
      if (
        tile.channels !== channels ||
        !(tile.data instanceof arrays[type]) ||
        tile.stride < w * channels ||
        tile.data.length < (h - 1) * tile.stride + w * channels
      )
        throw invalidInput(`The writer expects ${channels} ${type} samples for each pixel`)
      const plane = Math.floor(next / perPlane)
      next++
      return {
        plane,
        column,
        row,
        lastOfRow: column === across - 1,
        lastOfPlane: index === perPlane - 1,
      }
    },
    finish() {
      if (next !== total) throw invalidInput(`The writer got ${next} of ${total} tiles`)
    },
  }
}

/** Copy a tile into a packed array of full size. Samples outside the image are zero. */
export function packTile(tile: Tile, to: Samples, width: number) {
  if (tile.width !== width || tile.height * width * tile.channels !== to.length) bytesOf(to).fill(0)
  copyRows(tile, to, width)
}

/** Copy a tile to the start of an array with rows of this many pixels. */
export function copyRows(tile: Tile, to: Samples, width: number) {
  const size = to.BYTES_PER_ELEMENT
  const from = bytesOf(tile.data)
  const out = bytesOf(to)
  const row = tile.width * tile.channels * size
  const step = width * tile.channels * size
  const stride = tile.stride * size
  if (row === step && stride === step) out.set(from.subarray(0, tile.height * step))
  else
    for (let y = 0; y < tile.height; y++)
      out.set(from.subarray(y * stride, y * stride + row), y * step)
}

export interface Missing {
  /** The one marker that the file declares to readers such as GDAL. */
  readonly marker?: number
  /** Other markers of the image. They are written as `marker`. */
  readonly others: readonly number[]
}

/** Formats hold one marker. Leave out values that the sample type cannot hold. */
export function missingMarkers({ missing = [], type }: WrittenImage): Missing {
  const probe = allocate(type, 1)
  const found = new Set<number>()
  for (const value of missing) {
    if (Number.isNaN(value)) continue
    if (isWide(probe)) {
      if (!Number.isInteger(value)) continue
      probe[0] = BigInt(value)
      if (Number(probe[0]) === value) found.add(value)
    } else {
      // A marker of 0.1 is stored as the nearest float32.
      const stored = type === 'float32' ? Math.fround(value) : value
      probe[0] = stored
      if (probe[0] === stored) found.add(stored)
    }
  }
  const [marker = isFloat(type) && missing.some(Number.isNaN) ? Number.NaN : undefined, ...others] =
    found
  return { ...(marker !== undefined && { marker }), others }
}

/** Replace the other markers in place. */
export function unifyMissing(data: Samples, { marker, others }: Missing) {
  if (marker === undefined) return
  // GDAL masks only the declared marker. A floating-point tile may also have NaN holes.
  if (!Number.isNaN(marker) && (data instanceof Float32Array || data instanceof Float64Array)) {
    for (let i = 0; i < data.length; i++) if (Number.isNaN(data[i])) data[i] = marker
  }
  for (const other of others) {
    if (isWide(data)) {
      const from = BigInt(other)
      const to = BigInt(marker)
      for (let i = 0; i < data.length; i++) if (data[i] === from) data[i] = to
    } else for (let i = 0; i < data.length; i++) if (data[i] === other) data[i] = marker
  }
}

export const mergedMarkers = (marker: number | undefined, others: readonly number[]): Change => ({
  code: 'METADATA_DROPPED',
  message: `Missing samples marked ${others.join(', ')} are now marked ${marker}. The file holds one marker.`,
})

/** Room for a tile that does not get smaller. */
export const packedBound = (bytes: number) => bytes + Math.ceil(bytes / 1024) + 64

/** A tile, its differences, the compressed bytes with a copy, and the state of the compressor. */
export const packingBytes = (tileBytes: number) =>
  2 * tileBytes + 2 * packedBound(tileBytes) + 300_000

/** Send all planes to a writer, as often as it asks. */
export async function writeTiles(
  writer: SampleWriter,
  image: WrittenImage,
  read: (area: Area, plane: number) => Tile | Promise<Tile>,
  signal?: AbortSignal,
) {
  const [wide, tall] = writer.tile
  const { width, height } = image
  for (let pass = 0; pass < writer.passes; pass++)
    for (let plane = 0; plane < planeCount(image); plane++)
      for (let y = 0; y < height; y += tall)
        for (let x = 0; x < width; x += wide) {
          signal?.throwIfAborted()
          const area = {
            x,
            y,
            width: Math.min(wide, width - x),
            height: Math.min(tall, height - y),
          }
          await writer.add(await read(area, plane))
        }
  await writer.finish()
}
