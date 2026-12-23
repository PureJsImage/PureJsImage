import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import { openImage } from '../src/blocks/index.ts'
import { resolveScientificAxisAtResolutionLevel } from '../src/scientific/dataset.ts'
import {
  numericTileRetainedBytes,
  resolveNumericTileSource,
  resolveNumericTileSourceReadPlan,
} from '../src/scientific/numeric-tile.ts'
import { ScientificReaderRegistry } from '../src/scientific/reader.ts'
import { createNdpiReader, ndpiReader } from '../src/scientific/readers/ndpi.ts'
import { type ImageSource, MemorySource, stableSourceBuffers } from '../src/source.ts'
import { ndpiBlocks, ndpiPyramid } from './fixtures/ndpi.ts'

const sample = (name: string) =>
  Uint8Array.from(readFileSync(`tests/fixtures/scientific-containers/${name}.ndpi`))
const input = (source: ImageSource) => ({ primary: { id: 'slide', name: 'test.ndpi', source } })
const pixels = async (
  source: ImageSource,
  x: number,
  y: number,
  width: number,
  height: number,
  reader = ndpiReader,
) => {
  const doc = await new ScientificReaderRegistry([reader]).open(input(source))
  const image = await doc.openDataset('image')
  const output = new Uint8Array(width * height)
  for await (const block of image.readPlane({
    displayAxes: ['x', 'y'],
    fixedIndices: [],
    x,
    y,
    width,
    height,
  })) {
    expect(block.format).toMatchObject({ channels: 3, sampleType: 'uint8' })
    for (let row = 0; row < block.height; row++) {
      for (let col = 0; col < block.width; col++) {
        const i = row * block.stride + 3 * col
        expect(block.data[i]).toBe(block.data[i + 1])
        expect(block.data[i]).toBe(block.data[i + 2])
        output[(block.y - y + row) * width + block.x - x + col] = block.data[i] ?? 0
      }
    }
    block.release?.()
  }
  return [...output]
}

const field = (bytes: Uint8Array, tag: number, ifd = 0) => {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let dir = Number(view.getBigUint64(4, true))
  for (let i = 0; i < ifd; i++)
    dir = Number(view.getBigUint64(dir + 2 + 12 * view.getUint16(dir, true), true))
  const count = view.getUint16(dir, true)
  for (let i = 0; i < count; i++) {
    const start = dir + 2 + 12 * i
    if (view.getUint16(start, true) === tag)
      return { view, entry: start, high: dir + 2 + 12 * count + 8 + 4 * i }
  }
  throw new Error('Missing fixture tag')
}

describe('Hamamatsu NDPI', () => {
  it.each(['indexed', 'strips'])(
    'bounds short numeric reads across %s JPEG bands',
    async (name) => {
      const doc = await ndpiReader.open(input(new MemorySource(sample(name))))
      const source = resolveNumericTileSource(await doc.openDataset('image'))
      for (const height of [1, 3, 6]) {
        const request = {
          displayAxes: ['x', 'y'],
          fixedIndices: [],
          x: 2,
          y: 6,
          width: 4,
          height,
        } as const
        const plan = resolveNumericTileSourceReadPlan(source, request)
        expect(plan.maximumEmittedTileRetainedBytes).toBe(4 * height * 3)
        const values: number[] = []
        for await (const tile of source.readNumericTiles(request)) {
          try {
            expect(numericTileRetainedBytes(tile)).toBeLessThanOrEqual(
              plan.maximumEmittedTileRetainedBytes,
            )
            for (let row = 0; row < tile.height; row++)
              values.push(Number(tile.data[row * tile.rowStrideElements]))
          } finally {
            tile.release()
          }
        }
        const lower = name === 'indexed' ? 160 : 224
        expect(values).toEqual([32, 32, lower, lower, lower, lower].slice(0, height))
      }
    },
  )

  it('keeps resolution, units and evidence with each directory after sorting levels', async () => {
    const doc = await ndpiReader.open(input(new MemorySource(ndpiPyramid())))
    const { descriptor } = await doc.openDataset('image')
    for (const [id, tag, base, reduced] of [
      ['x', 282, 10000 / 43429, (25400 * 2) / 100000],
      ['y', 283, 10000 / 43422, 25400 / 40000],
    ] as const) {
      const axis = descriptor.axes.find((axis) => axis.id === id)
      expect(axis).toMatchObject({
        unit: 'µm',
        coordinates: { type: 'linear', origin: 0, step: base },
        calibration: { kind: 'derived', resourceId: 'slide', locator: `tiff:ifd:1/tag:${tag},296` },
      })
      expect(resolveScientificAxisAtResolutionLevel(descriptor, id, 0)).toEqual(axis)
      expect(resolveScientificAxisAtResolutionLevel(descriptor, id, 1)).toMatchObject({
        unit: 'µm',
        coordinates: { type: 'linear', origin: 0, step: reduced },
        calibration: { kind: 'derived', resourceId: 'slide', locator: `tiff:ifd:0/tag:${tag},296` },
      })
    }
  })

  it('reads a rational above 4 GiB and rejects a truncated value', async () => {
    const data = ndpiPyramid()
    const { view, entry, high } = field(data, 282, 1)
    const offset = view.getUint32(entry + 8, true)
    const rational = data.slice(offset, offset + 8)
    view.setUint32(high, 1, true)
    view.setUint32(offset, 0, true)
    const address = 2 ** 32 + offset
    const source: ImageSource = {
      size: address + 8,
      async read(start, length) {
        if (start === address && length === 8) return rational
        return data.subarray(start, start + length)
      },
    }
    const doc = await ndpiReader.open(input(source))
    const { descriptor } = await doc.openDataset('image')
    expect(descriptor.axes[0]?.coordinates).toMatchObject({ step: 10000 / 43429 })
    await expect(ndpiReader.open(input({ ...source, size: address + 7 }))).rejects.toMatchObject({
      code: 'TRUNCATED_INPUT',
    })
  })

  it.each(['missing', 'zero', 'zero denominator', 'no unit', 'unitless'])(
    'keeps %s resolution uncalibrated without borrowing another axis or level',
    async (reason) => {
      const data = ndpiPyramid()
      const { view, entry } = field(data, 282)
      const pointer = view.getUint32(entry + 8, true)
      const unit = field(data, 296)
      if (reason === 'missing') view.setUint16(entry, 999, true)
      if (reason === 'zero') view.setUint32(pointer, 0, true)
      if (reason === 'zero denominator') view.setUint32(pointer + 4, 0, true)
      if (reason === 'no unit') view.setUint16(unit.entry, 999, true)
      if (reason === 'unitless') view.setUint16(unit.entry + 8, 1, true)
      // The base level lacks Y, but the reduced level may supply its own Y.
      view.setUint16(field(data, 283, 1).entry, 999, true)
      const doc = await ndpiReader.open(input(new MemorySource(data)))
      const { descriptor } = await doc.openDataset('image')
      const axis = (id: string, level: number) =>
        resolveScientificAxisAtResolutionLevel(descriptor, id, level)
      for (const uncalibrated of [axis('x', 1), axis('y', 0)]) {
        expect(uncalibrated.coordinates).toEqual({ type: 'index' })
        expect(uncalibrated.unit).toBeUndefined()
        expect(uncalibrated.calibration).toBeUndefined()
      }
      expect(axis('x', 0).unit).toBe('µm')
      if (reason === 'no unit' || reason === 'unitless') expect(axis('y', 1).unit).toBeUndefined()
      else expect(axis('y', 1)).toMatchObject({ unit: 'µm', coordinates: { step: 0.635 } })
    },
  )

  it('crops across JPEG strips and decodes only the selected strip', async () => {
    const data = sample('strips')
    expect(await pixels(new MemorySource(data), 3, 7, 2, 3)).toEqual([32, 32, 224, 224, 224, 224])
    const { view, entry } = field(data, 273)
    const pointers = view.getUint32(entry + 8, true)
    const first = view.getUint32(pointers, true)
    const second = view.getUint32(pointers + 4, true)
    const source: ImageSource = {
      size: data.length,
      async read(offset, length) {
        if (offset < second && offset + length > first) throw new Error('Read skipped strip')
        return data.subarray(offset, offset + length)
      },
    }
    expect(await pixels(source, 6, 11, 2, 1)).toEqual([224, 224])
  })

  it('keeps ordinary JPEG decoding when a lone optimization entry has no restart interval', async () => {
    const data = sample('slide')
    const focus = field(data, 65424)
    focus.view.setUint16(focus.entry, 65426, true)
    focus.view.setUint16(focus.entry + 2, 4, true)
    focus.view.setUint32(focus.entry + 8, 607, true)
    expect(await pixels(new MemorySource(data), 0, 0, 2, 1)).toEqual([128, 128])
  })

  it('ignores duplicate encoding tags only for skipped non-image region maps', async () => {
    const data = sample('slide')
    const focus = field(data, 65424)
    const lens = field(data, 65421)
    const dir = Number(lens.view.getBigUint64(4, true))
    const combined = new Uint8Array(data.length * 2 - dir)
    combined.set(data)
    focus.view.setUint16(focus.entry, 262, true)
    await expect(ndpiReader.open(input(new MemorySource(data)))).rejects.toThrow(/Repeated NDPI/)
    lens.view.setFloat32(lens.entry + 8, -2, true)
    combined.set(data.subarray(dir), data.length)
    new DataView(combined.buffer).setBigUint64(data.length - 8, BigInt(data.length), true)
    expect(await pixels(new MemorySource(combined), 2, 3, 1, 1)).toEqual([128])
  })

  it('requires distinct focus positions for images at the same resolution', async () => {
    const data = sample('slide')
    const focus = field(data, 65424)
    const directory = Number(focus.view.getBigUint64(4, true))
    const combined = new Uint8Array(data.length * 2 - directory)
    combined.set(data)
    combined.set(data.subarray(directory), data.length)
    const view = new DataView(combined.buffer)
    view.setBigUint64(data.length - 8, BigInt(data.length), true)
    const open = () => ndpiReader.open(input(new MemorySource(combined)))
    await expect(open()).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    view.setInt32(data.length + focus.entry - directory + 8, -250, true)
    const doc = await open()
    expect(doc.datasets.map(({ id }) => id)).toEqual(['image', 'focus--250'])
    await doc.close?.()
  })

  it('clips indexed rows at horizontal and vertical RST boundaries without changing source bytes', async () => {
    const data = sample('indexed')
    expect(await pixels(new MemorySource(data), 7, 7, 2, 2)).toEqual([32, 96, 160, 224])
    expect(await pixels(new MemorySource(data), 15, 15, 1, 1)).toEqual([224])
    expect(data).toEqual(sample('indexed'))
  })

  it.each(['strips', 'indexed'])(
    'checks TIFF orientation before reading %s crops',
    async (name) => {
      const data = sample(name)
      // Replace the optional zero focus offset with an explicit Orientation tag.
      const { view, entry } = field(data, 65424)
      view.setUint16(entry, 274, true)
      view.setUint16(entry + 2, 3, true)
      view.setUint32(entry + 8, 1, true)
      expect(await pixels(new MemorySource(data), 0, 0, 1, 1)).toEqual([32])
      // Bottom-left storage would map this same crop to the opposite strip or MCU row.
      view.setUint32(entry + 8, 4, true)
      await expect(ndpiReader.open(input(new MemorySource(data)))).rejects.toMatchObject({
        code: 'UNSUPPORTED_OPERATION',
      })
    },
  )

  it('reads an oversized level using 64-bit directory, strip, length, and restart offsets', async () => {
    // A sparse 8 GiB source holds only the header, last interval and referenced index words.
    const data = sample('indexed')
    const high = 2 ** 32
    const view = new DataView(data.buffer)
    const dir = Number(view.getBigUint64(4, true))
    const put = (tag: number, value: number, count = 1) => {
      const f = field(data, tag)
      view.setUint32(f.entry + 4, count, true)
      view.setUint32(f.entry + 8, value % high, true)
      view.setUint32(f.high, Math.floor(value / high), true)
    }
    put(256, 65536)
    put(257, 8)
    put(278, 8)
    put(273, high + 12)
    put(279, high + 638)
    const lowTable = 2 * high + 1024
    const highTable = 2 * high + 35000
    const ifd = 2 * high + 100000
    put(65426, lowTable, 8192)
    put(65432, highTable, 8192)
    view.setBigUint64(4, BigInt(ifd), true)
    const frame = data.findIndex((v, i) => v === 255 && data[i + 1] === 192)
    view.setUint16(frame + 5, 8)
    view.setUint16(frame + 7, 0)
    data[12 + 632 - 1] = 0xd6
    const word = (n: number) => {
      const a = new Uint8Array(4)
      new DataView(a.buffer).setUint32(0, n, true)
      return a
    }
    const ranges = new Map([
      [0, data.subarray(0, 12)],
      [ifd, data.subarray(dir)],
      [high + 12, data.subarray(12, 12 + 613)],
      [lowTable, word(613)],
      [highTable, word(0)],
      [lowTable + 8191 * 4, word(632)],
      [highTable + 8191 * 4, word(1)],
      [2 * high + 12 + 630, data.subarray(12 + 630, 12 + 638)],
    ])
    let bytes = 0
    const source: ImageSource = {
      size: ifd + data.length - dir,
      async read(offset, length) {
        bytes += length
        for (const [pos, chunk] of ranges) {
          if (offset >= pos && offset + length <= pos + chunk.length)
            return chunk.subarray(offset - pos, offset - pos + length)
        }
        throw new Error(`Unexpected slide range ${offset}+${length}`)
      },
    }
    expect(await pixels(source, 65534, 5, 2, 1)).toEqual([224, 224])
    expect(bytes).toBeLessThan(2048)
  })

  it('rejects inconsistent strip shapes and out-of-range byte counts', async () => {
    const data = sample('strips')
    const rows = field(data, 278)
    rows.view.setUint32(rows.entry + 8, 4, true)
    await expect(ndpiReader.open(input(new MemorySource(data)))).rejects.toThrow(/strip count/)
    rows.view.setUint32(rows.entry + 8, 8, true)
    const sizes = field(data, 279)
    sizes.view.setUint32(sizes.view.getUint32(sizes.entry + 8, true) + 4, 9999, true)
    await expect(ndpiReader.open(input(new MemorySource(data)))).rejects.toThrow(/cut off/)
  })

  it('rejects mismatched indexes, bad restart markers and unsupported interval geometry', async () => {
    const data = sample('indexed')
    const low = field(data, 65426)
    low.view.setUint32(low.entry + 4, 3, true)
    await expect(ndpiReader.open(input(new MemorySource(data)))).rejects.toThrow(/restart counts/)
    low.view.setUint32(low.entry + 4, 4, true)
    const boundary = low.view.getUint32(low.view.getUint32(low.entry + 8, true) + 4, true)
    data[12 + boundary - 1] = 0xd7
    await expect(pixels(new MemorySource(data), 8, 0, 1, 1)).rejects.toThrow(
      /leading restart marker/,
    )
    const dri = data.findIndex((v, i) => v === 255 && data[i + 1] === 221)
    data[dri + 5] = 3
    await expect(pixels(new MemorySource(data), 8, 0, 1, 1)).rejects.toMatchObject({
      code: 'UNSUPPORTED_OPERATION',
    })
  })

  it('enforces JPEG input and decoded limits for both data layouts', async () => {
    for (const name of ['indexed', 'strips']) {
      const source = new MemorySource(sample(name))
      await expect(
        pixels(source, 0, 0, 1, 1, createNdpiReader({ maxInputBytes: 600 })),
      ).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
      await expect(
        pixels(source, 0, 0, 1, 1, createNdpiReader({ maxDecodedBytes: 100 })),
      ).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
    }
  })
})

it('detects a slide with its first directory above 4 GiB alongside OME-TIFF', async () => {
  const { omeTiffReader } = await import('../src/scientific/readers/ome-tiff.ts')
  const data = sample('slide')
  const view = new DataView(data.buffer)
  const low = view.getUint32(4, true)
  const high = 2 ** 32 + low
  view.setBigUint64(4, BigInt(high), true)
  const count = view.getUint16(low, true)
  const directory = new Uint8Array(2 + count * 16 + 8)
  directory.set(data.subarray(low, low + 2 + count * 12 + 8))
  const source: ImageSource = {
    size: high + directory.length,
    async read(offset, length) {
      if (offset === low) return Uint8Array.of(255, 255)
      if (offset >= high) return directory.slice(offset - high, offset - high + length)
      return data.slice(offset, offset + length)
    },
  }
  const result = await new ScientificReaderRegistry([ndpiReader, omeTiffReader]).detect(
    input(source),
  )
  expect(result.reader.id).toBe('purejsimage/ndpi')
})

it.each([false, true])('reads two restart rows once (stable buffers: %s)', async (stable) => {
  const data = sample('indexed')
  const buffer = new Uint8Array(data.length)
  let reads = 0
  const source: ImageSource = {
    size: data.length,
    async read(offset, length) {
      reads++
      await Promise.resolve()
      const part = data.subarray(offset, offset + length)
      if (stable) return part.slice()
      // This source fills the same buffer for every read.
      buffer.set(part)
      return buffer.subarray(0, part.length)
    },
  }
  const document = await ndpiReader.open(
    input(stable ? ({ ...source, [stableSourceBuffers]: true } as ImageSource) : source),
  )
  const image = await document.openDataset('image')
  const column = async (x: number) => {
    const rows: number[] = []
    const area = {
      displayAxes: ['x', 'y'],
      fixedIndices: [],
      x,
      y: 0,
      width: 8,
      height: 16,
    } as const
    for await (const block of image.readPlane(area))
      for (let row = 0; row < block.height; row++)
        rows[block.y + row] = block.data[row * block.stride] ?? 0
    return rows
  }
  await column(0)
  reads = 0
  expect(await column(0)).toEqual(Array.from({ length: 16 }, (_, y) => (y < 8 ? 32 : 160)))
  expect(await column(8)).toEqual(Array.from({ length: 16 }, (_, y) => (y < 8 ? 96 : 224)))
  expect(reads).toBe(0)
})

it('reads a whole slide in a browser with few reads', async () => {
  const [columns, rows] = [1000, 64]
  // Two white blocks in every second row and column of a coarse grid.
  const slide = ndpiBlocks(columns, rows, (x, y) => x % 100 === 50 && y % 32 === 16)
  const slices = vi.spyOn(Blob.prototype, 'slice')
  try {
    const image = openImage(new File([slide], 'slide.ndpi'))
    await image
    slices.mockClear()
    const table = await image.blur({ sigma: 1 }).threshold({ above: 128 }).objects().table()
    expect(table.rowCount).toBe(20)
    const read = slices.mock.calls.map(([start = 0, end = 0]) => end - start)
    // It was read in 2,175 parts with 8 MB before. Now each part of the file is read once.
    expect(read.length).toBe(10)
    expect(read.reduce((sum, bytes) => sum + bytes)).toBeLessThan(1.01 * slide.length)
  } finally {
    slices.mockRestore()
  }
})

it('stops before requesting another JPEG row after cancellation', async () => {
  const jpeg = await import('../src/codecs/jpeg-baseline.ts')
  const decode = jpeg.decodeBaselineJpeg
  let decoded = 0
  const spy = vi.spyOn(jpeg, 'decodeBaselineJpeg').mockImplementation(async function* (...args) {
    for await (const block of decode(...args)) {
      decoded++
      yield block
    }
  })
  try {
    const doc = await ndpiReader.open(input(new MemorySource(ndpiBlocks(4, 16, () => false))))
    const image = await doc.openDataset('image')
    const stop = new AbortController()
    const stream = image
      .readPlane({
        displayAxes: ['x', 'y'],
        fixedIndices: [],
        x: 0,
        y: 0,
        width: 8,
        height: 128,
        signal: stop.signal,
      })
      [Symbol.asyncIterator]()
    expect((await stream.next()).done).toBe(false)
    expect(decoded).toBe(1)
    stop.abort(new Error('gone'))
    await expect(stream.next()).rejects.toThrow()
    expect(decoded).toBe(1)
  } finally {
    spy.mockRestore()
  }
})
