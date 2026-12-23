import { describe, expect, it } from 'vitest'
import { extract, preview, readPoint } from '../src/inspect/index.ts'
import { openSer } from '../src/scientific/astronomy/ser.ts'
import { openMrc } from '../src/scientific/formats/mrc.ts'
import type { ScientificReader } from '../src/scientific/reader.ts'
import { createNiftiReader } from '../src/scientific/readers/nifti.ts'
import { createNrrdReader } from '../src/scientific/readers/nrrd.ts'
import type { ImageSource } from '../src/source.ts'
import { openTiffDocument } from '../src/tiff/index.ts'

// 1.44 billion float32 samples make 5.76 GB. Only the last two, 1 and 2, are not zero.
const [width, height] = [60_000, 24_000]
const samples = width * height

const text = (value: string) => new TextEncoder().encode(value)
const ends = (littleEndian: boolean) => {
  const bytes = new DataView(new ArrayBuffer(8))
  bytes.setFloat32(0, 1, littleEndian)
  bytes.setFloat32(4, 2, littleEndian)
  return new Uint8Array(bytes.buffer)
}

/** A file that exists only as its header, zeros and its last bytes. */
function hugeFile(header: Uint8Array, dataBytes: number, last: Uint8Array) {
  const size = header.length + dataBytes
  const read = { bytes: 0 }
  const source: ImageSource = {
    size,
    async read(offset, length) {
      const end = Math.min(size, offset + length)
      const result = new Uint8Array(end - offset)
      read.bytes += result.length
      if (offset < header.length) result.set(header.subarray(offset, end))
      const tail = size - last.length
      if (end > tail) {
        const from = Math.max(offset, tail)
        result.set(last.subarray(from - tail, end - tail), from - offset)
      }
      return result
    },
  }
  return { source, read }
}

const header = (bytes: number, set: (view: DataView, data: Uint8Array) => void) => {
  const data = new Uint8Array(bytes)
  set(new DataView(data.buffer), data)
  return data
}

const mrc = header(1024, (view, data) => {
  for (const [index, value] of [width, height, 1, 2].entries())
    view.setInt32(index * 4, value, true)
  for (const [index, value] of [width, height, 1].entries()) {
    view.setInt32(28 + index * 4, value, true)
    view.setFloat32(40 + index * 4, value, true)
    view.setFloat32(52 + index * 4, 90, true)
    view.setInt32(64 + index * 4, index + 1, true)
  }
  view.setInt32(108, 20140, true)
  data.set([...text('MAP '), 0x44, 0x44], 208)
})

const nifti = header(544, (view, data) => {
  view.setInt32(0, 540, true)
  data.set([...text('n+2'), 0, 13, 10, 26, 10], 4)
  view.setInt16(12, 16, true)
  view.setInt16(14, 32, true)
  for (const [index, value] of [2, width, height].entries())
    view.setBigInt64(16 + index * 8, BigInt(value), true)
  for (let index = 0; index < 8; index++) view.setFloat64(104 + index * 8, 1, true)
  view.setBigInt64(168, 544n, true)
  view.setFloat64(176, 1, true)
})

const npyHeader = (type: string, columns: 'True' | 'False', height: number, width: number) => {
  const shape = `{'descr': '${type}', 'fortran_order': ${columns}, 'shape': (${height}, ${width}), }`
  const bytes = text(`\0NUMPY\x01\0\0\0${shape.padEnd(117)}\n`)
  bytes[0] = 0x93
  bytes[8] = 118
  return bytes
}

const gsf = (() => {
  const fields = `Gwyddion Simple Field 1.0\nXRes = ${width}\nYRes = ${height}\n`
  return text(fields + '\0'.repeat(4 - (fields.length % 4)))
})()

const nrrd = `NRRD0004\ntype: float\ndimension: 2\nsizes: ${width} ${height}\nencoding: raw\nendian: little\n\n`
const metaImage = `ObjectType = Image\nNDims = 2\nBinaryData = True\nBinaryDataByteOrderMSB = False\nDimSize = ${width} ${height}\nElementType = MET_FLOAT\nElementDataFile = LOCAL\n`
const envi = `ENVI\nsamples = ${width}\nlines = ${height}\nbands = 1\nheader offset = 0\nfile type = ENVI Standard\ndata type = 4\ninterleave = bsq\nbyte order = 0\n`
const rpl = `key\tvalue\nwidth\t${width}\nheight\t${height}\ndepth\t1\noffset\t0\ndata-length\t4\ndata-type\tfloat\nbyte-order\tlittle-endian\nrecord-by\timage\n`

const netcdf = (() => {
  const words: number[] = []
  const name = (value: string) => {
    const bytes = [...text(value)]
    words.push(0, 0, 0, bytes.length, ...bytes, ...Array(-bytes.length & 3).fill(0))
  }
  const numbers = (...values: readonly number[]) => {
    for (const value of values)
      words.push(value >>> 24, (value >>> 16) & 255, (value >>> 8) & 255, value & 255)
  }
  words.push(...text('CDF'), 2)
  numbers(0, 10, 2)
  name('y')
  numbers(height)
  name('x')
  numbers(width)
  numbers(0, 0, 11, 1)
  name('v')
  // The size of a variable of 4 GiB or more does not fit, so all bits are set.
  numbers(2, 0, 1, 0, 0, 5, 0xffff_ffff, 0, words.length + 36)
  return Uint8Array.from(words)
})()

const tiff = (bits: number, channels: number) =>
  header(256, (view, data) => {
    data.set([...text('II'), 43, 0, 8, 0, 0, 0, 16])
    const tags: readonly (readonly [number, number])[] = [
      [256, width],
      [257, height],
      [258, bits],
      [259, 1],
      [262, channels === 1 ? 1 : 2],
      [273, data.length],
      [277, channels],
      [278, height],
      [279, (samples * bits * channels) / 8],
      [339, bits === 32 ? 3 : 1],
    ]
    view.setBigUint64(16, BigInt(tags.length), true)
    for (const [index, [tag, value]] of tags.entries()) {
      const at = 24 + index * 20
      view.setUint16(at, tag, true)
      // One BitsPerSample and SampleFormat value counts for each channel.
      const each = tag === 258 || tag === 339
      view.setUint16(at + 2, each ? 3 : 16, true)
      view.setBigUint64(at + 4, BigInt(each ? channels : 1), true)
      if (each) for (let c = 0; c < channels; c++) view.setUint16(at + 12 + c * 2, value, true)
      else view.setBigUint64(at + 12, BigInt(value), true)
    }
  })

const none = new Uint8Array()
interface Case {
  readonly name: string
  readonly head: Uint8Array
  readonly bigEndian?: true
  readonly pair?: string
  readonly axes?: readonly [string, string]
}
const cases: readonly Case[] = [
  { name: 'a.mrc', head: mrc },
  { name: 'a.nii', head: nifti },
  { name: 'a.npy', head: npyHeader('<f4', 'False', height, width), axes: ['axis1', 'axis0'] },
  { name: 'columns.npy', head: npyHeader('<f4', 'True', height, width), axes: ['axis1', 'axis0'] },
  { name: 'a.gsf', head: gsf },
  { name: 'a.nrrd', head: text(nrrd), axes: ['axis0', 'axis1'] },
  { name: 'a.mha', head: text(metaImage) },
  { name: 'a.tif', head: tiff(32, 1) },
  { name: 'a.nc', head: netcdf, bigEndian: true },
  { name: 'a.hdr', head: none, pair: envi },
  { name: 'a.rpl', head: none, pair: rpl },
]

describe('arrays in files larger than memory', () => {
  it.each(cases)('are read by region in $name', async ({ name, head, bigEndian, pair, axes }) => {
    const { source, read } = hugeFile(head, samples * 4, ends(!bigEndian))
    const data = name === 'a.rpl' ? 'a.raw' : 'a.img'
    const at = { name, x: width - 1, y: height - 1, ...(axes ? { axes } : {}) }
    const point =
      pair === undefined
        ? readPoint(source, at)
        : readPoint(text(pair), { ...at, companions: [{ name: data, input: source }] })
    expect(await point).toMatchObject({ value: 2 })
    expect(read.bytes).toBeLessThan(2 ** 21)
  })

  it.each([
    // Above 4 million pixels, a preview reads single columns.
    { w: 2300, h: 1900, type: '|u1', bytes: 230 * 1900 },
    // Smaller planes are drawn whole. Their columns come in tiles of more than 8 MiB in total.
    { w: 1100, h: 960, type: '<f8', bytes: 3 * 1100 * 960 * 8 },
  ])('are drawn alike in row and column order, $w x $h', async ({ w, h, type, bytes }) => {
    const value = (x: number, y: number) => (x >> 4) * 3 + (y >> 5) * 7
    const stored = (columns: boolean) => {
      const samples = new (type === '|u1' ? Uint8Array : Float64Array)(w * h)
      for (let i = 0; i < samples.length; i++)
        samples[i] = columns ? value(Math.floor(i / h), i % h) : value(i % w, Math.floor(i / w))
      const data = new Uint8Array(samples.buffer)
      return hugeFile(npyHeader(type, columns ? 'True' : 'False', h, w), data.length, data)
    }
    const options = { name: 'a.npy', axes: ['axis1', 'axis0'], width: 230, height: 190 } as const
    const [rows, columns] = [stored(false), stored(true)]
    const picture = await preview(columns.source, options)
    expect(picture.bytes).toEqual((await preview(rows.source, options)).bytes)
    expect(columns.read.bytes).toBeLessThan(bytes + 2 ** 17)
  })

  it('shows a plain RGB photo of 4 GB from one uncompressed strip', async () => {
    const { source, read } = hugeFile(tiff(8, 3), samples * 3, Uint8Array.of(7, 8, 9))
    const region = { x: width - 1, y: height - 1, width: 1, height: 1 }
    const { npy } = await extract(source, { name: 'a.tif', region })
    expect([...npy.subarray(-3)]).toEqual([7, 8, 9])
    expect(read.bytes).toBeLessThan(2 ** 21)
  })

  it('still obey a limit that the caller sets', async () => {
    const limited = { code: 'LIMIT_EXCEEDED' }
    const open = (reader: ScientificReader, head: Uint8Array) => {
      const { source } = hugeFile(head, samples * 4, ends(true))
      return reader.open({ primary: { id: 'a', source } })
    }
    const maxInputBytes = 2 ** 32
    const limits = { maxInputBytes, maxDecodedBytes: maxInputBytes }
    await expect(open(createNiftiReader({ limits }), nifti)).rejects.toMatchObject(limited)
    await expect(open(createNrrdReader({ limits }), text(nrrd))).rejects.toMatchObject(limited)
    const { source } = hugeFile(mrc, samples * 4, ends(true))
    await expect(openMrc(source, { maxInputBytes })).rejects.toMatchObject(limited)
    await expect(openMrc(source, { maxPixels: 1e9 })).rejects.toMatchObject(limited)
    await expect(openTiffDocument(source, { maxInputBytes })).rejects.toMatchObject(limited)
  })

  it('open a long SER video and return one frame', async () => {
    const [w, h, frames] = [2000, 1000, 3000]
    const head = header(178, (view, data) => {
      data.set(text('LUCAM-RECORDER'))
      for (const [index, value] of [0, 0, 0, w, h, 16, frames].entries())
        view.setInt32(14 + index * 4, value, true)
    })
    const { source, read } = hugeFile(head, w * h * 2 * frames, Uint8Array.of(1, 0, 2, 0))
    const video = await openSer(source)
    const region = { x: w - 2, y: h - 1, width: 2, height: 1 }
    const { data } = await video.readFrame(frames - 1, { region })
    expect([...data]).toEqual([1, 2])
    expect(read.bytes).toBeLessThan(1000)
    await expect(openSer(source, { maxFrames: 100 })).rejects.toThrow('maxFrames')
  })
})
