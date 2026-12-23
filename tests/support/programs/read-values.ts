import { inflateSync } from 'node:zlib'
import { type SampleType, sampleBytes } from './files.ts'

/** Readers for the files that keep values. They share no code with the library. */
export interface Values {
  readonly width: number
  readonly height: number
  readonly channels: number
  readonly type: string
  /** Whole numbers of 64 bits must stay below 2 ** 53. */
  readonly data: ArrayLike<number>
}

type Get = (view: DataView, at: number) => number
const readers: Readonly<Record<Exclude<SampleType, 'float16'>, (little: boolean) => Get>> = {
  uint8: () => (view, at) => view.getUint8(at),
  int8: () => (view, at) => view.getInt8(at),
  uint16: (little) => (view, at) => view.getUint16(at, little),
  int16: (little) => (view, at) => view.getInt16(at, little),
  uint32: (little) => (view, at) => view.getUint32(at, little),
  int32: (little) => (view, at) => view.getInt32(at, little),
  int64: (little) => (view, at) => Number(view.getBigInt64(at, little)),
  float32: (little) => (view, at) => view.getFloat32(at, little),
  float64: (little) => (view, at) => view.getFloat64(at, little),
}
const viewOf = ({ buffer, byteOffset, byteLength }: Uint8Array) =>
  new DataView(buffer, byteOffset, byteLength)

const npyTypes: Readonly<Record<string, keyof typeof readers>> = {
  u1: 'uint8',
  i1: 'int8',
  u2: 'uint16',
  i2: 'int16',
  u4: 'uint32',
  i4: 'int32',
  i8: 'int64',
  f4: 'float32',
  f8: 'float64',
}

/** One plane of y and x, with the channels last. */
export function readNpy(bytes: Uint8Array): Values {
  const text = new TextDecoder('latin1').decode(bytes.subarray(0, 512))
  // TextDecoder reads latin1 as windows-1252, which has another character for the first byte.
  if (bytes[0] !== 0x93 || text.slice(1, 8) !== 'NUMPY\x01\x00')
    throw Error('This is not an NPY file')
  const [, order, name = ''] = /'descr': *'([<>|])(\w\d)'/u.exec(text) ?? []
  const type = npyTypes[name]
  if (!type) throw Error(`The NPY header names an unknown type: ${text.slice(10, 90)}`)
  if (!/'fortran_order': *False/u.test(text)) throw Error('The NPY file stores columns')
  const shape = (/'shape': *\(([^)]*)\)/u.exec(text)?.[1] ?? '')
    .split(',')
    .filter((part) => part.trim())
    .map(Number)
  // Axes of length one in front are planes.
  while (shape.length > 2 && shape[0] === 1 && shape.length > 3) shape.shift()
  const [height = 0, width = 0, channels = 1] = shape
  const start = 10 + viewOf(bytes).getUint16(8, true)
  const get = readers[type](order !== '>')
  const count = width * height * channels
  if (bytes.length !== start + count * sampleBytes[type])
    throw Error(`The NPY file has ${bytes.length} bytes, which does not fit shape (${shape})`)
  const view = viewOf(bytes)
  const data = Float64Array.from({ length: count }, (_, i) =>
    get(view, start + i * sampleBytes[type]),
  )
  return { width, height, channels, type, data }
}

/** The first image of a TIFF, classic or big, plain or with Deflate. */
export function readTiff(bytes: Uint8Array): Values {
  const view = viewOf(bytes)
  const little = view.getUint16(0) === 0x4949
  const u16 = (at: number) => view.getUint16(at, little)
  const u32 = (at: number) => view.getUint32(at, little)
  const u64 = (at: number) => Number(view.getBigUint64(at, little))
  const big = u16(2) === 43
  if (!big && u16(2) !== 42) throw Error('This is not a TIFF file')
  const directory = big ? u64(8) : u32(4)
  const count = big ? u64(directory) : u16(directory)
  const fields = new Map<number, number[]>()
  for (let i = 0; i < count; i++) {
    const at = directory + (big ? 8 + 20 * i : 2 + 12 * i)
    const kind = u16(at + 2)
    const size = { 1: 1, 2: 1, 3: 2, 4: 4, 16: 8 }[kind]
    if (!size) continue
    const length = big ? u64(at + 4) : u32(at + 4)
    const inside = at + (big ? 12 : 8)
    const from = size * length <= (big ? 8 : 4) ? inside : big ? u64(inside) : u32(inside)
    const read =
      size === 1 ? (p: number) => view.getUint8(p) : size === 2 ? u16 : size === 4 ? u32 : u64
    fields.set(
      u16(at),
      Array.from({ length }, (_, n) => read(from + n * size)),
    )
  }
  const one = (tag: number, missing = 0) => fields.get(tag)?.[0] ?? missing
  const [width, height, channels, bits] = [one(256), one(257), one(277, 1), one(258, 1)]
  const type = `${['', 'uint', 'int', 'float'][one(339, 1)]}${bits}`
  const found = Object.entries(readers).find(([name]) => name === type)
  if (!found) throw Error(`The TIFF file has samples of ${type}`)
  const compression = one(259, 1)
  if (![1, 8, 32946].includes(compression))
    throw Error(`The TIFF file has compression ${compression}`)
  if (one(284, 1) !== 1) throw Error('The TIFF file stores its channels apart')
  const tiled = fields.has(322)
  const across = tiled ? one(322) : width
  const down = tiled ? one(323) : Math.min(height, one(278, height))
  const offsets = fields.get(tiled ? 324 : 273) ?? []
  const lengths = fields.get(tiled ? 325 : 279) ?? []
  const size = bits / 8
  const data = new Float64Array(width * height * channels)
  const columns = Math.ceil(width / across)
  offsets.forEach((offset, index) => {
    const stored = bytes.subarray(offset, offset + (lengths[index] ?? 0))
    const block = compression === 1 ? stored.slice() : new Uint8Array(inflateSync(stored))
    const [left, top] = [(index % columns) * across, Math.floor(index / columns) * down]
    const rows = Math.min(down, height - top)
    const stride = across * channels * size
    const floating = one(317, 1) === 3
    if (one(317, 1) === 2) addLeft(block, stride, rows, channels, size, little)
    else if (floating) joinBytes(block, stride, rows, channels, size)
    const get = found[1](floating ? false : little)
    const samples = viewOf(block)
    for (let y = 0; y < rows; y++)
      for (let i = 0; i < Math.min(across, width - left) * channels; i++)
        data[((top + y) * width + left) * channels + i] = get(samples, y * stride + i * size)
  })
  return { width, height, channels, type, data }
}

/** Undo predictor 2: each sample is stored as the difference from the pixel to its left. */
function addLeft(
  block: Uint8Array,
  stride: number,
  rows: number,
  channels: number,
  size: number,
  little: boolean,
) {
  const view = viewOf(block)
  const step = channels * size
  for (let y = 0; y < rows; y++)
    for (let at = y * stride + step; at < (y + 1) * stride; at += size) {
      if (size === 1) view.setUint8(at, view.getUint8(at) + view.getUint8(at - step))
      else if (size === 2)
        view.setUint16(at, view.getUint16(at, little) + view.getUint16(at - step, little), little)
      else if (size === 4)
        view.setUint32(at, view.getUint32(at, little) + view.getUint32(at - step, little), little)
      else throw Error('The TIFF file uses predictor 2 on 64-bit samples')
    }
}

/** Undo predictor 3: the first bytes of all samples in a row come first. The result is big-endian. */
function joinBytes(
  block: Uint8Array,
  stride: number,
  rows: number,
  channels: number,
  size: number,
) {
  const count = stride / size
  for (let y = 0; y < rows; y++) {
    const row = block.subarray(y * stride, (y + 1) * stride)
    for (let i = channels; i < stride; i++) row[i] = (row[i] ?? 0) + (row[i - channels] ?? 0)
    const parts = row.slice()
    for (let i = 0; i < count; i++)
      for (let byte = 0; byte < size; byte++) row[i * size + byte] = parts[byte * count + i] ?? 0
  }
}
