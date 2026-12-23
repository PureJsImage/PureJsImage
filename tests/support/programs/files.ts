import { deflateSync } from 'node:zlib'
import type { ImageSource } from '../../../src/source.ts'

/**
 * Small writers for test files. They share no code with the library, and the large files are never
 * complete in memory: rows are made when they are read.
 */

export const sampleTypes = [
  'uint8',
  'int8',
  'uint16',
  'int16',
  'uint32',
  'int32',
  'int64',
  'float16',
  'float32',
  'float64',
] as const
export type SampleType = (typeof sampleTypes)[number]

export const sampleBytes: Readonly<Record<SampleType, number>> = {
  uint8: 1,
  int8: 1,
  uint16: 2,
  int16: 2,
  float16: 2,
  uint32: 4,
  int32: 4,
  float32: 4,
  int64: 8,
  float64: 8,
}

export interface Raster {
  readonly width: number
  readonly height: number
  readonly channels: number
  readonly type: SampleType
  /** The stored number. It must fit the type. */
  sample(x: number, y: number, channel: number): number
}

/** Half floats without `DataView.setFloat16`, which Node.js 22 does not have. Normal numbers only. */
function half(value: number) {
  if (Number.isNaN(value)) return 0x7e00
  if (!value) return 0
  const sign = value < 0 ? 0x8000 : 0
  const exponent = Math.floor(Math.log2(Math.abs(value)))
  if (exponent < -14 || exponent > 15) throw Error(`${value} does not fit a half float`)
  return sign + ((exponent + 15) << 10) + Math.round((Math.abs(value) / 2 ** exponent - 1) * 1024)
}

const setters: Readonly<
  Record<SampleType, (view: DataView, at: number, value: number, little: boolean) => void>
> = {
  uint8: (view, at, value) => view.setUint8(at, value),
  int8: (view, at, value) => view.setInt8(at, value),
  uint16: (view, at, value, little) => view.setUint16(at, value, little),
  int16: (view, at, value, little) => view.setInt16(at, value, little),
  uint32: (view, at, value, little) => view.setUint32(at, value, little),
  int32: (view, at, value, little) => view.setInt32(at, value, little),
  int64: (view, at, value, little) => view.setBigInt64(at, BigInt(value), little),
  float16: (view, at, value, little) => view.setUint16(at, half(value), little),
  float32: (view, at, value, little) => view.setFloat32(at, value, little),
  float64: (view, at, value, little) => view.setFloat64(at, value, little),
}

/** One row as the file stores it, channel by channel for each pixel. */
export function rowBytes(raster: Raster, y: number, little: boolean): Uint8Array<ArrayBuffer> {
  const { width, channels, type } = raster
  const size = sampleBytes[type]
  const bytes = new Uint8Array(width * channels * size)
  const view = new DataView(bytes.buffer)
  const set = setters[type]
  for (let x = 0, at = 0; x < width; x++)
    for (let c = 0; c < channels; c++, at += size) set(view, at, raster.sample(x, y, c), little)
  return bytes
}

/** Counts what a program reads. */
export interface Counted extends ImageSource {
  reads: number
  bytes: number
  /** Reads of the first pixel bytes. A compressed file has one for each decode, and few more. */
  starts: number
  /** Reading fails above these numbers, so that a test of a wasteful reader ends early. */
  most?: { readonly reads: number; readonly bytes: number }
}

function count(source: Counted, length: number) {
  source.reads++
  source.bytes += length
  const { most, reads, bytes } = source
  if (most && (reads > most.reads || bytes > most.bytes))
    throw Error(`This test allows ${most.reads} reads and ${most.bytes} bytes`)
}

export function counted(data: Uint8Array, pixels = 0): Counted {
  return {
    size: data.length,
    reads: 0,
    bytes: 0,
    starts: 0,
    async read(offset, length) {
      const part = data.slice(offset, offset + length)
      count(this, part.length)
      if (offset <= pixels && offset + part.length > pixels) this.starts++
      return part
    },
  }
}

interface Blocks {
  readonly width: number
  readonly height: number
  /** Size of one stored block. A strip is as wide as the image. */
  readonly across: number
  readonly down: number
}

/** Uncompressed blocks in reading order. Tiles past the edge are filled with zeros. */
function uncompressed(
  head: Uint8Array,
  { width, height, across, down }: Blocks,
  pixelBytes: number,
  row: (y: number) => Uint8Array,
  tail = 0,
): Counted {
  const columns = Math.ceil(width / across)
  const stride = across * pixelBytes
  const blockBytes = stride * down
  const pixels = blockBytes * columns * Math.ceil(height / down)
  return {
    size: head.length + pixels + tail,
    reads: 0,
    bytes: 0,
    starts: 0,
    async read(offset, length) {
      const end = Math.min(this.size, offset + length)
      const output = new Uint8Array(end - offset)
      count(this, output.length)
      if (offset <= head.length && end > head.length) this.starts++
      if (offset < head.length) output.set(head.subarray(offset, end))
      const last = Math.min(end, head.length + pixels)
      let at = Math.max(offset, head.length)
      while (at < last) {
        const inside = at - head.length
        const block = Math.floor(inside / blockBytes)
        const line = Math.floor((inside % blockBytes) / stride)
        const from = inside % stride
        const count = Math.min(stride - from, last - at)
        const y = Math.floor(block / columns) * down + line
        // The last strip of a TIFF is shorter, and nothing points past it.
        if (y < height) {
          const start = (block % columns) * stride + from
          output.set(row(y).subarray(start, start + count), at - offset)
        }
        at += count
      }
      return output
    },
  }
}

const ascii = (text: string) => new TextEncoder().encode(text)
const concat = (...parts: readonly Uint8Array[]) => {
  const result = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0))
  let at = 0
  for (const part of parts) {
    result.set(part, at)
    at += part.length
  }
  return result
}

const numpyTypes: Readonly<Record<SampleType, string>> = {
  uint8: '|u1',
  int8: '|i1',
  uint16: '<u2',
  int16: '<i2',
  uint32: '<u4',
  int32: '<i4',
  int64: '<i8',
  float16: '<f2',
  float32: '<f4',
  float64: '<f8',
}

/** `planes` repeats the image along a first axis. */
function npyHead({ width, height, channels, type }: Raster, planes: number) {
  const shape = [
    ...(planes > 1 ? [planes] : []),
    height,
    width,
    ...(channels > 1 ? [channels] : []),
  ]
  const text = `{'descr': '${numpyTypes[type]}', 'fortran_order': False, 'shape': (${shape.join(', ')}), }`
  const length = Math.ceil((10 + text.length + 1) / 64) * 64 - 10
  return concat(
    Uint8Array.of(0x93, ...ascii('NUMPY'), 1, 0, length & 255, length >> 8),
    ascii(`${text.padEnd(length - 1)}\n`),
  )
}

const fitsBits = { uint8: 8, int16: 16, int32: 32, int64: 64, float32: -32, float64: -64 } as const
export type FitsType = keyof typeof fitsBits
export const isFitsType = (type: SampleType): type is FitsType => Object.hasOwn(fitsBits, type)

function fitsHead({ width, height, type }: Raster) {
  if (!isFitsType(type)) throw Error(`FITS has no plain ${type}`)
  const card = (key: string, value: string) => `${key.padEnd(8)}= ${value.padStart(20)}`.padEnd(80)
  const cards = [
    card('SIMPLE', 'T'),
    card('BITPIX', String(fitsBits[type])),
    card('NAXIS', '2'),
    card('NAXIS1', String(width)),
    card('NAXIS2', String(height)),
    'END'.padEnd(80),
  ]
  return ascii(cards.join('').padEnd(2880))
}

export interface TiffOptions {
  /** Tile side, or rows in a strip. One strip when both are left out. */
  readonly tile?: number
  readonly rows?: number
  readonly deflate?: boolean
  /** The EXIF orientation. */
  readonly orientation?: number
  readonly missing?: number
  /** Adds a second, half-size image, averaged over 2 x 2 samples. */
  readonly half?: boolean
  /** 0 is white. For one channel. */
  readonly whiteIsZero?: boolean
  /** The colors were multiplied by the alpha of the last channel. */
  readonly premultiplied?: boolean
}

const pad = (size: number) => size + (size % 2)

/** A TIFF file whose first pixels follow the directory. `next` is the offset of the next one. */
function tiffHead(
  raster: Raster,
  options: TiffOptions,
  { across, down }: Blocks,
  base: number,
  sizes: readonly number[],
  reduced: boolean,
  next: (end: number) => number,
) {
  const { width, height, channels, type } = raster
  const bits = sampleBytes[type] * 8
  const format = type.startsWith('u') ? 1 : type.startsWith('i') ? 2 : 3
  const color = channels === 3 || channels === 4
  const extra = channels - (color ? 3 : 1)
  const same = (value: number, count: number) => Array.from({ length: count }, () => value)
  const tiled = options.tile !== undefined
  type Tag = readonly [tag: number, type: 2 | 3 | 4, values: readonly number[]]
  const missing = options.missing === undefined ? [] : [...ascii(`${options.missing}\0`)]
  const tags: Tag[] = [
    ...(reduced ? [[254, 4, [1]] satisfies Tag] : []),
    [256, 4, [width]],
    [257, 4, [height]],
    [258, 3, same(bits, channels)],
    [259, 3, [options.deflate ? 8 : 1]],
    [262, 3, [color ? 2 : options.whiteIsZero ? 0 : 1]],
    ...(tiled ? [] : [[273, 4, same(0, sizes.length)] satisfies Tag]),
    ...(options.orientation ? [[274, 3, [options.orientation]] satisfies Tag] : []),
    [277, 3, [channels]],
    ...(tiled
      ? []
      : ([
          [278, 4, [down]],
          [279, 4, sizes],
        ] satisfies Tag[])),
    [284, 3, [1]],
    ...(tiled
      ? ([
          [322, 4, [across]],
          [323, 4, [down]],
          [324, 4, same(0, sizes.length)],
          [325, 4, sizes],
        ] satisfies Tag[])
      : []),
    // One extra channel is alpha that was not multiplied into the colors. More have no meaning.
    ...(extra
      ? [[338, 3, same(options.premultiplied ? 1 : extra === 1 ? 2 : 0, extra)] satisfies Tag]
      : []),
    [339, 3, same(format, channels)],
    ...(missing.length ? [[42113, 2, missing] satisfies Tag] : []),
  ]
  const unit = { 2: 1, 3: 2, 4: 4 } as const
  const directory = 2 + tags.length * 12 + 4
  const long = tags.map(([, kind, values]) => pad(values.length * unit[kind]))
  const outside = long.reduce((sum, bytes) => sum + (bytes > 4 ? bytes : 0), 0)
  const end = base + directory + outside
  let offset = end
  const offsets = sizes.map((bytes) => {
    const at = offset
    offset += pad(bytes)
    return at
  })
  const bytes = new Uint8Array(directory + outside)
  const view = new DataView(bytes.buffer)
  view.setUint16(0, tags.length, true)
  let free = directory
  tags.forEach(([tag, kind, values], index) => {
    const entry = 2 + index * 12
    view.setUint16(entry, tag, true)
    view.setUint16(entry + 2, kind, true)
    view.setUint32(entry + 4, values.length, true)
    let at = entry + 8
    if ((long[index] ?? 0) > 4) {
      view.setUint32(at, base + free, true)
      at = free
      free += long[index] ?? 0
    }
    for (const value of tag === 273 || tag === 324 ? offsets : values) {
      if (kind === 2) view.setUint8(at, value)
      else if (kind === 3) view.setUint16(at, value, true)
      else view.setUint32(at, value, true)
      at += unit[kind]
    }
  })
  view.setUint32(directory - 4, next(offset), true)
  return { bytes, end: offset }
}

const signature = Uint8Array.of(0x49, 0x49, 42, 0, 8, 0, 0, 0)

function blocksOf({ width, height }: Raster, { tile, rows }: TiffOptions): Blocks {
  return { width, height, across: tile ?? width, down: tile ?? Math.min(rows ?? height, height) }
}

const halved = (raster: Raster): Raster => ({
  ...raster,
  width: Math.ceil(raster.width / 2),
  height: Math.ceil(raster.height / 2),
  sample(x, y, c) {
    const right = Math.min(raster.width - 1, 2 * x + 1)
    const below = Math.min(raster.height - 1, 2 * y + 1)
    const sum =
      raster.sample(2 * x, 2 * y, c) +
      raster.sample(right, 2 * y, c) +
      raster.sample(2 * x, below, c) +
      raster.sample(right, below, c)
    return raster.type.includes('int') ? Math.round(sum / 4) : sum / 4
  },
})

/** A complete TIFF in memory. */
export function tiff(raster: Raster, options: TiffOptions = {}): Uint8Array {
  const pixelBytes = raster.channels * sampleBytes[raster.type]
  const images = options.half ? [raster, halved(raster)] : [raster]
  let file: Uint8Array = signature
  images.forEach((image, index) => {
    const blocks = blocksOf(image, options)
    const { width, height, across, down } = blocks
    const stored: Uint8Array[] = []
    for (let top = 0; top < height; top += down) {
      const lines = options.tile ? down : Math.min(down, height - top)
      const row = Array.from(
        { length: Math.ceil(width / across) },
        () => new Uint8Array(across * lines * pixelBytes),
      )
      for (let line = 0; line < lines && top + line < height; line++) {
        const bytes = rowBytes(image, top + line, true)
        const size = across * pixelBytes
        for (const [column, block] of row.entries())
          block.set(bytes.subarray(column * size, (column + 1) * size), line * size)
      }
      for (const block of row)
        stored.push(options.deflate ? new Uint8Array(deflateSync(block)) : block)
    }
    const sizes = stored.map(({ length }) => length)
    const last = index === images.length - 1
    const next = (end: number) => (last ? 0 : end)
    const { bytes } = tiffHead(image, options, blocks, file.length, sizes, index > 0, next)
    file = concat(
      file,
      bytes,
      ...stored.map((part) => (part.length % 2 ? concat(part, new Uint8Array(1)) : part)),
    )
  })
  return file
}

/** A complete NPY file in memory. */
export function npy(raster: Raster, planes: readonly Raster[] = [raster]): Uint8Array {
  const rows = planes.flatMap((plane) =>
    Array.from({ length: plane.height }, (_, y) => rowBytes(plane, y, true)),
  )
  return concat(npyHead(raster, planes.length), ...rows)
}

/** A complete FITS file in memory. */
export function fits(raster: Raster): Uint8Array {
  const rows = Array.from({ length: raster.height }, (_, y) => rowBytes(raster, y, false))
  const pixels = concat(...rows)
  return concat(fitsHead(raster), pixels, new Uint8Array((2880 - (pixels.length % 2880)) % 2880))
}

const crcTable = Uint32Array.from({ length: 256 }, (_, n) => {
  let value = n
  for (let bit = 0; bit < 8; bit++) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1
  return value
})
function chunk(name: string, data: Uint8Array) {
  const body = concat(ascii(name), data)
  let crc = 0xffffffff
  for (const byte of body) crc = (crcTable[(crc ^ byte) & 255] ?? 0) ^ (crc >>> 8)
  const result = new Uint8Array(body.length + 8)
  const view = new DataView(result.buffer)
  view.setUint32(0, data.length)
  result.set(body, 4)
  view.setUint32(body.length + 4, (crc ^ 0xffffffff) >>> 0)
  return result
}

/** A PNG with 8 or 16 bits. Each row is stored as the difference from the pixel to its left. */
export function png(raster: Raster, part = 65536): { bytes: Uint8Array; pixels: number } {
  const { width, height, channels, type } = raster
  if (type !== 'uint8' && type !== 'uint16') throw Error(`PNG has no ${type}`)
  const colorType = [0, 0, 4, 2, 6][channels]
  if (colorType === undefined) throw Error(`PNG has no ${channels} channels`)
  const size = sampleBytes[type]
  const step = channels * size
  const stride = width * step
  const raw = new Uint8Array((stride + 1) * height)
  for (let y = 0; y < height; y++) {
    const row = rowBytes(raster, y, false)
    const at = y * (stride + 1)
    raw[at] = 1
    for (let i = 0; i < stride; i++)
      raw[at + 1 + i] = (row[i] ?? 0) - (i < step ? 0 : (row[i - step] ?? 0))
  }
  const packed = new Uint8Array(deflateSync(raw, { level: 1 }))
  const header = new Uint8Array(13)
  const view = new DataView(header.buffer)
  view.setUint32(0, width)
  view.setUint32(4, height)
  header.set([size * 8, colorType], 8)
  const start = concat(Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10), chunk('IHDR', header))
  const parts = Array.from({ length: Math.ceil(packed.length / part) }, (_, i) =>
    chunk('IDAT', packed.subarray(i * part, (i + 1) * part)),
  )
  return {
    bytes: concat(start, ...parts, chunk('IEND', new Uint8Array())),
    pixels: start.length + 8,
  }
}

/** Repeats a few rows, so that reading a large file costs little more than copying. */
function repeatedRows(raster: Raster, little: boolean, count = 512) {
  const rows = Array.from({ length: Math.min(count, raster.height) }, (_, y) =>
    rowBytes(raster, y, little),
  )
  return (y: number) => rows[y % rows.length] ?? new Uint8Array()
}

export type LargeLayout = 'fits' | 'npy' | 'one strip' | 'tiles'

/** An uncompressed file of any size. Only rows 0 to 511 of the raster are used, again and again. */
export function largeFile(raster: Raster, layout: LargeLayout): Counted {
  const pixelBytes = raster.channels * sampleBytes[raster.type]
  const row = repeatedRows(raster, layout !== 'fits')
  const strip = { ...raster, across: raster.width, down: raster.height }
  const total = raster.width * raster.height * pixelBytes
  if (layout === 'fits')
    return uncompressed(fitsHead(raster), strip, pixelBytes, row, (2880 - (total % 2880)) % 2880)
  if (layout === 'npy') return uncompressed(npyHead(raster, 1), strip, pixelBytes, row)
  const options = layout === 'tiles' ? { tile: 256 } : {}
  const blocks = blocksOf(raster, options)
  const count = Math.ceil(raster.width / blocks.across) * Math.ceil(raster.height / blocks.down)
  const sizes = Array.from({ length: count }, () => blocks.across * blocks.down * pixelBytes)
  const { bytes } = tiffHead(raster, options, blocks, signature.length, sizes, false, () => 0)
  return uncompressed(concat(signature, bytes), blocks, pixelBytes, row)
}

const ranges: Readonly<Record<SampleType, readonly [number, number]>> = {
  uint8: [0, 255],
  int8: [-128, 127],
  uint16: [0, 65535],
  int16: [-12000, 32000],
  uint32: [1e9, 4.2e9],
  int32: [-2.1e9, 2.1e9],
  // Still exact as a JavaScript number.
  int64: [-(2 ** 45), 2 ** 45],
  float16: [1, 900],
  float32: [-40, 1500],
  float64: [1e-3, 1e6],
}

/** The scene below in the usual range of a type. `turn` gives other numbers for another plane. */
export function sceneRaster(
  type: SampleType,
  width: number,
  height: number,
  channels = 1,
  turn = 0,
): Raster {
  const [low, high] = ranges[type]
  const whole = type.includes('int')
  return {
    width,
    height,
    channels,
    type,
    sample(x, y, c) {
      const value = low + scene(x + 97 * turn, y, c) * (high - low)
      if (whole) return Math.round(value)
      // Eleven bits fit every float type. float64 keeps all digits.
      if (type === 'float64') return value
      const step = 2 ** (Math.floor(Math.log2(Math.abs(value) || 1)) - 9)
      return Math.round(value / step) * step
    },
  }
}

/** Waves, spots and a little noise from 0 to 1. The same numbers every time. */
export function scene(x: number, y: number, channel = 0): number {
  const noise = Math.imul(x * 374761393 + y * 668265263 + channel * 974711, 1274126177) >>> 0
  const wave = Math.sin((x + 7 * channel) / 9) * Math.cos(y / 13) + Math.sin((x + 2 * y) / 31)
  const value = 0.5 + 0.2 * wave + 0.08 * (noise / 2 ** 32 - 0.5)
  return Math.max(0, Math.min(1, value))
}
