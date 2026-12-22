import type { Samples, SampleType } from '../engine/types.ts'
import { unsupportedOperation } from '../errors.ts'
import type { Change } from '../programs/types.ts'
import type { SampleWriter, WrittenImage } from '../programs/writer.ts'
import type { ImageRuntime } from '../runtime.ts'
import type { ImageSink } from '../sink.ts'
import type { Size } from './levels.ts'
import {
  allocate,
  bytesOf,
  checkImage,
  defaultHoldBytes,
  isFloat,
  isWide,
  type Missing,
  mergedMarkers,
  missingMarkers,
  type NumberSamples,
  packedBound,
  packingBytes,
  packTile,
  planeCount,
  sampleBytes,
  tileOrder,
  tileSize,
  unifyMissing,
  type WriterOptions,
} from './tiles.ts'
import { lengthUnit, pixelScale } from './units.ts'

/** 2 text, 3 short, 4 long, 5 pairs of longs, 12 double, 16 long of 64 bits. */
type FieldType = 2 | 3 | 4 | 5 | 12 | 16
export type Field = readonly [
  tag: number,
  type: FieldType,
  values: Uint8Array | readonly number[] | Float64Array,
]
const itemBytes = { 2: 1, 3: 2, 4: 4, 5: 4, 12: 8, 16: 8 } as const

export const textField = (tag: number, text: string): Field => [
  tag,
  2,
  new TextEncoder().encode(`${text.replaceAll('\0', ' ')}\0`),
]

/** One image in the file. The two tables are filled in while the tiles are written. */
export interface Directory {
  readonly across: number
  readonly offsets: Float64Array
  readonly counts: Float64Array
  readonly fields: readonly Field[]
}

export function createDirectory(
  { channels, type, kind, whiteIsZero }: WrittenImage,
  { width, height }: Size,
  [wide, tall]: readonly [number, number],
  extra: readonly Field[],
  options: { readonly reduced?: boolean; readonly compressed: boolean },
): Directory {
  const across = Math.ceil(width / wide)
  const tiles = across * Math.ceil(height / tall)
  const offsets = new Float64Array(tiles)
  const counts = new Float64Array(tiles)
  const same = (value: number) => Array<number>(channels).fill(value)
  const color = kind === 'color' && channels >= 3
  const others = channels - (color ? 3 : 1)
  // The last channel of a color image with 2 or 4 channels is opacity, not multiplied in.
  const opacity = kind === 'color' && others === 1 ? 2 : 0
  const fields: Field[] = [
    [254, 4, [options.reduced ? 1 : 0]],
    [256, 4, [width]],
    [257, 4, [height]],
    [258, 3, same(8 * sampleBytes(type))],
    [259, 3, [options.compressed ? 8 : 1]],
    [262, 3, [color ? 2 : whiteIsZero ? 0 : 1]],
    [277, 3, [channels]],
    [284, 3, [1]],
    [322, 4, [wide]],
    [323, 4, [tall]],
    [324, 16, offsets],
    [325, 16, counts],
    [339, 3, same(isFloat(type) ? 3 : type.startsWith('u') ? 1 : 2)],
    ...extra,
  ]
  if (options.compressed) fields.push([317, 3, [predictor(type)]])
  if (others > 0) fields.push([338, 3, Array<number>(others).fill(opacity)])
  return { across, offsets, counts, fields: fields.sort((a, b) => a[0] - b[0]) }
}

const align = (bytes: number) => Math.ceil(bytes / 8) * 8

const layout = (big: boolean) =>
  big
    ? ({ entry: 20, count: 8, pointer: 8 } as const)
    : ({ entry: 12, count: 2, pointer: 4 } as const)

// 64-bit positions become 32-bit ones in a classic TIFF.
const stored = (type: FieldType, big: boolean): FieldType => (type === 16 && !big ? 4 : type)

export function directoryBytes(directories: readonly Directory[], big: boolean) {
  const { entry, count, pointer } = layout(big)
  let total = 0
  for (const { fields } of directories) {
    total += align(count + fields.length * entry + pointer)
    for (const [, type, values] of fields) {
      const bytes = values.length * itemBytes[stored(type, big)]
      if (bytes > pointer) total += align(bytes)
    }
  }
  return total
}

/** All directories in one piece, for this position in the file. A multiple of 8. */
export function encodeDirectories(directories: readonly Directory[], start: number, big: boolean) {
  const { entry, count, pointer } = layout(big)
  const output = new Uint8Array(directoryBytes(directories, big))
  const view = new DataView(output.buffer)
  const put = (at: number, type: FieldType, value: number) => {
    if (type === 3) view.setUint16(at, value, true)
    else if (type === 12) view.setFloat64(at, value, true)
    else if (type === 16) view.setBigUint64(at, BigInt(value), true)
    else view.setUint32(at, value, true)
  }
  const position = big ? 16 : 4
  let at = 0
  directories.forEach(({ fields }, index) => {
    put(at, big ? 16 : 3, fields.length)
    let slot = at + count
    let outside = at + align(count + fields.length * entry + pointer)
    for (const [tag, wanted, values] of fields) {
      const type = stored(wanted, big)
      const bytes = values.length * itemBytes[type]
      put(slot, 3, tag)
      put(slot + 2, 3, type)
      put(slot + 4, position, type === 5 ? values.length / 2 : values.length)
      let to = slot + 4 + pointer
      if (bytes > pointer) {
        put(to, position, start + outside)
        to = outside
        outside += align(bytes)
      }
      if (values instanceof Uint8Array) output.set(values, to)
      else
        for (let i = 0; i < values.length; i++) put(to + i * itemBytes[type], type, values[i] ?? 0)
      slot += entry
    }
    put(slot, position, index + 1 < directories.length ? start + outside : 0)
    at = outside
  })
  return output
}

/** 16 bytes, so that the kind of TIFF can be decided when the size of the file is known. */
export function fileHeader(firstDirectory: number, big: boolean) {
  const output = new Uint8Array(16)
  const view = new DataView(output.buffer)
  output.set([0x49, 0x49, big ? 43 : 42, 0])
  if (big) {
    view.setUint16(4, 8, true)
    view.setBigUint64(8, BigInt(firstDirectory), true)
  } else view.setUint32(4, firstDirectory, true)
  return output
}

export const needsBigTiff = (bytes: number) => bytes > 0xffff_ffff

/** Differences of 64-bit integers cost more time than they save space. */
const predictor = (type: SampleType) => (isFloat(type) ? 3 : sampleBytes(type) === 8 ? 1 : 2)

/** Store each sample as the difference from its left neighbor. Changes `data`. */
function subtractLeft(data: NumberSamples, row: number, channels: number) {
  for (let end = data.length; end > 0; end -= row)
    for (let i = end - 1; i >= end - row + channels; i--)
      data[i] = (data[i] ?? 0) - (data[i - channels] ?? 0)
}

/** The same for floating point: all first bytes of a row, then all second bytes, and so on. */
function splitBytes(
  input: Uint8Array,
  output: Uint8Array,
  size: number,
  row: number,
  channels: number,
) {
  const stride = row * size
  for (let start = 0; start < input.length; start += stride) {
    for (let b = 0; b < size; b++) {
      let from = start + size - 1 - b
      const to = start + b * row
      for (let i = 0; i < row; i++, from += size) output[to + i] = input[from] ?? 0
    }
    for (let i = start + stride - 1; i >= start + channels; i--)
      output[i] = (output[i] ?? 0) - (output[i - channels] ?? 0)
  }
}

/** Compresses tiles of one size, and changes them on the way. */
export function tilePacker(
  { type, channels }: WrittenImage,
  width: number,
  tileBytes: number,
  runtime: ImageRuntime,
) {
  const mode = predictor(type)
  const row = width * channels
  const split = new Uint8Array(mode === 3 ? tileBytes : 0)
  return (data: Samples) => {
    let bytes = bytesOf(data)
    if (mode === 3) {
      splitBytes(bytes, split, sampleBytes(type), row, channels)
      bytes = split
    } else if (mode === 2 && !isWide(data)) subtractLeft(data, row, channels)
    return runtime.deflate(bytes, { level: 6, strategy: 'default' })
  }
}

/** The closest fraction of two 32-bit numbers, if there is one. */
export function fraction(value: number): readonly [number, number] | undefined {
  if (!(value > 2 ** -32 && value < 2 ** 32)) return undefined
  let [low, lowParts, high, highParts] = [0, 1, 1, 0]
  let rest = value
  for (let i = 0; i < 64; i++) {
    const part = Math.floor(rest)
    const next = part * high + low
    const nextParts = part * highParts + lowParts
    if (next > 0xffff_ffff || nextParts > 0xffff_ffff) break
    ;[low, lowParts, high, highParts] = [high, highParts, next, nextParts]
    if (rest === part || high / highParts === value) break
    rest = 1 / (rest - part)
  }
  return [high, highParts]
}

/** Marker of missing samples and size of a pixel. */
export function valueFields(image: WrittenImage, { marker, others }: Missing) {
  const fields: Field[] = []
  const changes: Change[] = []
  if (marker !== undefined)
    fields.push(
      textField(42113, Number.isNaN(marker) ? 'nan' : String(marker).replace('Infinity', 'inf')),
    )
  if (others.length > 0) changes.push(mergedMarkers(marker, others))
  const scale = pixelScale(image)
  const unit = lengthUnit(scale?.unit)
  const [x, y] = [scale?.x, scale?.y].map(
    (size = 0) => unit && fraction(0.01 / (Math.abs(size) * unit.size)),
  )
  if (x && y) fields.push([282, 5, x], [283, 5, y], [296, 3, [3]])
  else if (scale)
    changes.push({
      code: 'UNITS_DROPPED',
      message: `TIFF states pixels per centimeter, which does not work for a pixel of ${scale.x} x ${scale.y} ${scale.unit}.`,
    })
  return { fields, changes }
}

/** A plain TIFF: one directory for each plane, tiles in the order in which they arrive. */
export function pagesWriter(
  sink: ImageSink,
  image: WrittenImage,
  fields: (plane: number) => readonly Field[],
  changes: readonly Change[],
  options: WriterOptions,
): SampleWriter {
  const { runtime, tile = 256, compression = 'deflate', holdBytes = defaultHoldBytes } = options
  checkImage(image)
  const grid = tileSize(tile)
  const { width, height, channels, type } = image
  // Small images have small tiles. The tiles that arrive are the same.
  const small = (size: number) => Math.min(tile, Math.ceil(size / 16) * 16)
  const wide = small(width)
  const shape = [wide, small(height)] as const
  const compressed = compression === 'deflate'
  const missing = missingMarkers(image)
  const directories = Array.from({ length: planeCount(image) }, (_, plane) =>
    createDirectory(image, image, shape, fields(plane), { compressed }),
  )
  const scratch = allocate(type, shape[0] * shape[1] * channels)
  const tileBytes = scratch.byteLength
  const pack = tilePacker(image, wide, tileBytes, runtime)
  const tiles = directories.reduce((sum, { offsets }) => sum + offsets.length, 0)
  const bound = tiles * packedBound(tileBytes)
  // Three ways to know where a tile is before the directories are written. All sizes are known
  // without compression. Otherwise finish the header last, or keep a small file in memory.
  const mode = !compressed ? 'known' : sink.patch ? 'patch' : 'hold'
  if (mode === 'hold' && bound > holdBytes)
    throw unsupportedOperation(
      'This sink cannot replace earlier bytes, which a compressed TIFF of this size needs. Write to a file or to memory, or set compression to none.',
    )
  const order = tileOrder(image, grid)
  const held: Uint8Array[] = []
  let position = 16

  const place = (directory: Directory, index: number, bytes: number) => {
    directory.offsets[index] = position
    directory.counts[index] = bytes
    position += bytes
  }
  /** Header and directories in front of the tiles. */
  const front = () => {
    const sizes = directories.flatMap(({ counts }) => [...counts])
    const total = sizes.reduce((sum, bytes) => sum + bytes, 16 + directoryBytes(directories, true))
    const big = needsBigTiff(total)
    position = 16 + directoryBytes(directories, big)
    for (const directory of directories)
      for (const [index, bytes] of directory.counts.entries()) place(directory, index, bytes)
    return [fileHeader(16, big), encodeDirectories(directories, 16, big)]
  }
  let started = false
  async function start() {
    started = true
    if (mode === 'patch') await sink.write(new Uint8Array(16))
    if (mode !== 'known') return
    for (const { counts } of directories) counts.fill(tileBytes)
    for (const bytes of front()) await sink.write(bytes)
  }

  return {
    tile: grid,
    workingBytes:
      packingBytes(tileBytes) +
      tiles * 16 +
      2 * directoryBytes(directories, true) +
      (mode === 'hold' ? bound : 0),
    passes: 1,
    changes,
    async add(from) {
      const { plane, column, row } = order.take(from)
      if (!started) await start()
      packTile(from, scratch, wide)
      unifyMissing(scratch, missing)
      if (mode === 'known') return sink.write(bytesOf(scratch))
      const data = await pack(scratch)
      const directory = directories[plane]
      if (!directory) return
      place(directory, row * directory.across + column, data.length)
      if (mode === 'hold') held.push(data)
      else await sink.write(data)
    },
    async finish() {
      order.finish()
      if (mode === 'hold') {
        for (const bytes of front()) await sink.write(bytes)
        for (const data of held) await sink.write(data)
        held.length = 0
      } else if (mode === 'patch') {
        const from = align(position)
        const big = needsBigTiff(from + directoryBytes(directories, false))
        await sink.write(new Uint8Array(from - position))
        await sink.write(encodeDirectories(directories, from, big))
        await sink.patch?.(0, fileHeader(from, big))
      }
    },
  }
}
