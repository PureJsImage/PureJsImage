import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { inflateSync } from 'node:zlib'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { browserRuntime } from '../src/browser-runtime.ts'
import { zlibDeflate } from '../src/compression/deflate.ts'
import { geoTiffReader } from '../src/geo/readers/geotiff.ts'
import { nodeRuntime } from '../src/node-runtime.ts'
import { FileSink } from '../src/node-sink.ts'
import type { WrittenImage } from '../src/programs/writer.ts'
import { swapSampleBytes } from '../src/sample-bytes.ts'
import {
  normalizeScientificPlaneReadRequest,
  type ScientificDataset,
} from '../src/scientific/dataset.ts'
import { copyNativePlane } from '../src/scientific/native-plane.ts'
import type { ScientificReader } from '../src/scientific/reader.ts'
import { npyReader } from '../src/scientific/readers/npy.ts'
import { omeTiffReader } from '../src/scientific/readers/ome-tiff.ts'
import { omeZarrReader } from '../src/scientific/readers/ome-zarr.ts'
import { tiffReader } from '../src/scientific/readers/tiff.ts'
import { type ImageSink, Uint8ArraySink } from '../src/sink.ts'
import { MemorySource } from '../src/source.ts'
import { webSink } from '../src/streams.ts'
import { mapEntries, zipEntries } from '../src/writers/entries.ts'
import { isGeographicEpsg } from '../src/writers/epsg-geographic.ts'
import { folderEntries } from '../src/writers/folder.ts'
import { createEntryWriter, createSampleWriter, writeTiles } from '../src/writers/index.ts'
import { fraction } from '../src/writers/tiff-file.ts'
import { bytesOf } from '../src/writers/tiles.ts'
import { openZarrZipStore } from '../src/zarr/zip-store.ts'
import {
  cases,
  digest,
  reader,
  samplesOf,
  type WriterCase,
  writeCase,
} from './writers-oracle/cases.ts'
import expected from './writers-oracle/expected.json' with { type: 'json' }

const readers: Record<WriterCase['format'], ScientificReader> = {
  npy: npyReader,
  tiff: tiffReader,
  cog: tiffReader,
  'ome-tiff': omeTiffReader,
  'ome-zarr': omeZarrReader,
}
const caseOf = (name: string) => {
  const found = cases.find((item) => item.name === name)
  if (!found) throw new Error(name)
  return found
}

async function openOurs(files: ReadonlyMap<string, Uint8Array>, format: ScientificReader) {
  const resource = (name: string) => {
    const bytes = files.get(name)
    return bytes && { id: name || 'file', name, source: new MemorySource(bytes) }
  }
  const primary = resource(files.has('') ? '' : 'zarr.json')
  if (!primary) throw new Error('No file')
  const document = await format.open({
    primary,
    companions: {
      resolve: async (request) =>
        resource((request.kind === 'relative-name' ? request.name : request.relativeName) ?? ''),
    },
  })
  return document.openDataset(document.datasets[0]?.id ?? '')
}

/** One plane as little-endian bytes. */
async function planeOf(
  dataset: ScientificDataset,
  { width, height }: { width: number; height: number },
  axes: readonly [string, string],
  fixedIndices: readonly { axisId: string; index: number }[],
  bytes: number,
) {
  const output = new Uint8Array(width * height * bytes)
  const request = { displayAxes: axes, fixedIndices, x: 0, y: 0, width, height }
  await copyNativePlane(
    dataset,
    normalizeScientificPlaneReadRequest(dataset.descriptor, request),
    output,
    width,
  )
  return output
}

describe('writers that keep values', () => {
  it('separates EPSG ranges at a gap and includes the last range', () => {
    expect([3818, 3819, 3821, 3822, 3823, 4326, 3857, 20046, 20047].map(isGeographicEpsg)).toEqual([
      false,
      true,
      true,
      false,
      true,
      true,
      false,
      true,
      false,
    ])
  })

  // rasterio, tifffile, zarr and ome-types read these exact bytes: tests/writers-oracle/read.py.
  it.each(cases)('$name has the bytes that other software read back', async (item) => {
    const files = await writeCase(item)
    expect(digest(files)).toBe(Reflect.get(expected, item.name).sha256)
  })

  // Our TIFF reader has no signed 64-bit samples.
  it.each(cases.filter(({ format, image }) => format !== 'npy' && image.type !== 'int64'))(
    '$name keeps its samples in our reader',
    async ({ name, format, image, options }) => {
      const dataset = await openOurs(
        await writeCase({ name, format, image, options }, nodeRuntime),
        readers[format],
      )
      const { descriptor } = dataset
      expect(descriptor.sampleType).toBe(image.type)
      const samples = samplesOf(image)
      const wanted = bytesOf(samples)
      const { width, height, channels, axes = [] } = image
      const size = width * height * channels * samples.BYTES_PER_ELEMENT
      const split = format === 'ome-zarr' && channels > 1
      for (let plane = 0; plane * size < wanted.length; plane++) {
        let rest = plane
        const at: Record<string, number> = {}
        for (const axis of [...axes].reverse()) {
          at[axis.name[0] ?? ''] = rest % axis.length
          rest = Math.floor(rest / axis.length)
        }
        for (let channel = 0; channel < (split ? channels : 1); channel++) {
          const fixed = descriptor.axes
            .filter(({ id }) => id !== 'x' && id !== 'y')
            .map(({ id, length }) => ({
              axisId: id,
              index:
                split && id === 'c'
                  ? (at.c ?? 0) * channels + channel
                  : length === 1
                    ? 0
                    : (at[id[0] ?? ''] ?? plane),
            }))
          const pixel = (split ? 1 : channels) * samples.BYTES_PER_ELEMENT
          const got = await planeOf(dataset, image, ['x', 'y'], fixed, pixel)
          swapSampleBytes64(got, samples.BYTES_PER_ELEMENT)
          const plain = wanted.subarray(plane * size, (plane + 1) * size)
          const want = split
            ? plain.filter(
                (_, i) => Math.floor(i / samples.BYTES_PER_ELEMENT) % channels === channel,
              )
            : plain
          expect(Buffer.compare(got, want)).toBe(0)
        }
      }
    },
  )

  it('keeps a map position, its coordinate system and the marker of missing samples', async () => {
    for (const name of ['tiff-utm-missing', 'tiff-degrees-row', 'tiff-heights-south-up'] as const) {
      const { descriptor } = await openOurs(await writeCase(caseOf(name)), tiffReader)
      const { transform, epsg, nodata } = expected[name]
      const reference = descriptor.spatialReference
      expect(reference?.pixelToModel).toEqual(transform)
      expect(String(reference?.crs.code)).toBe(String(epsg))
      expect(descriptor.noDataValue).toBe(nodata === 'NaN' ? Number.NaN : nodata)
    }
    const file = (await writeCase(caseOf('cog-utm-missing'))).get('') ?? new Uint8Array()
    const document = await geoTiffReader.open({
      primary: { id: 'cog', name: 'a.tif', source: new MemorySource(file) },
    })
    expect(document.datasets).toHaveLength(1)
  })

  it('keeps pixel sizes and axes of a microscope', async () => {
    for (const name of ['ome-tiff-tcz', 'ome-zarr-tcz', 'tiff-micrometers'] as const) {
      const { format } = caseOf(name)
      const { descriptor } = await openOurs(await writeCase(caseOf(name)), readers[format])
      const step = (id: string) => {
        const axis = descriptor.axes.find((axis) => axis.id === id)
        return axis?.coordinates.type === 'linear' ? axis.coordinates.step : undefined
      }
      expect([step('x'), step('y')]).toEqual([0.181, 0.25])
      if (name !== 'tiff-micrometers') expect(step('z')).toBe(0.5)
    }
  })

  it('makes the same COG in one pass and in two', async () => {
    const { image, options } = caseOf('cog-utm-missing')
    const read = reader(image, samplesOf(image))
    const results: Uint8Array[] = []
    // Everything in memory, only the overviews in memory, and nothing in memory.
    for (const [holdBytes, passes] of [
      [2 ** 26, 1],
      [90_000, 2],
      [0, 2],
    ] as const) {
      const sink = new Uint8ArraySink()
      const settings = { ...options, runtime: nodeRuntime, holdBytes }
      const writer = await createSampleWriter('cog', sink, image, settings)
      expect(writer.passes).toBe(passes)
      await writeTiles(writer, image, read)
      results.push(sink.toUint8Array())
    }
    const [whole = new Uint8Array(), ...others] = results
    for (const other of others) expect(Buffer.compare(other, whole)).toBe(0)
  })

  it('refuses a second pass with other samples', async () => {
    const { image, options } = caseOf('cog-utm-missing')
    const first = reader(image, samplesOf(image))
    const second = reader(image, new Int16Array(image.width * image.height))
    const settings = { ...options, runtime: nodeRuntime, holdBytes: 0 }
    const writer = await createSampleWriter('cog', new Uint8ArraySink(), image, settings)
    let calls = 0
    const half = Math.ceil(image.width / 32) * Math.ceil(image.height / 32)
    await expect(
      writeTiles(writer, image, (area, plane) => (calls++ < half ? first : second)(area, plane)),
    ).rejects.toThrow('changed between the two passes')
  })

  const image: WrittenImage = {
    width: 90,
    height: 70,
    channels: 1,
    type: 'uint16',
    kind: 'values',
    place: { space: 'pixels', x: 0, y: 0, stepX: 1, stepY: 1 },
  }
  /** A stream that cannot go back. */
  const forward = () => {
    const sink = new Uint8ArraySink()
    const stream: ImageSink = {
      write: (bytes) => sink.write(bytes),
      close: () => sink.close(),
      abort: (reason) => sink.abort(reason),
    }
    return { sink, stream }
  }

  it('writes to a plain stream when the file is small or not compressed', async () => {
    const samples = samplesOf(image)
    for (const format of ['tiff', 'cog'] as const) {
      const { sink, stream } = forward()
      const settings = { runtime: nodeRuntime, tile: 32 }
      await writeTiles(
        await createSampleWriter(format, stream, image, settings),
        image,
        reader(image, samples),
      )
      const dataset = await openOurs(new Map([['', sink.toUint8Array()]]), tiffReader)
      const got = await planeOf(dataset, image, ['x', 'y'], [], 2)
      swapSampleBytes(got, 2)
      expect(Buffer.compare(got, bytesOf(samples))).toBe(0)
    }
    const { stream } = forward()
    const settings = { runtime: nodeRuntime, tile: 32, holdBytes: 1000 }
    await expect(createSampleWriter('tiff', stream, image, settings)).rejects.toMatchObject({
      code: 'UNSUPPORTED_OPERATION',
      message: expect.stringContaining('cannot replace earlier bytes'),
    })
    await expect(createSampleWriter('cog', stream, image, settings)).rejects.toMatchObject({
      code: 'UNSUPPORTED_OPERATION',
    })
    const plain = { ...settings, compression: 'none' } as const
    expect((await createSampleWriter('tiff', stream, image, plain)).passes).toBe(1)
  })

  it('uses BigTIFF above 4 GiB and states 64-bit positions', async () => {
    const huge = { ...image, width: 100_000, height: 100_000, type: 'uint8' } as const
    const { sink, stream } = forward()
    const writer = await createSampleWriter('tiff', stream, huge, {
      runtime: nodeRuntime,
      tile: 4096,
      compression: 'none',
    })
    const tile = { x: 0, y: 0, width: 4096, height: 4096, channels: 1, stride: 4096 }
    await writer.add({ ...tile, data: new Uint8Array(4096 * 4096) })
    const view = new DataView(sink.toUint8Array().buffer)
    expect([view.getUint16(2, true), view.getUint16(4, true)]).toEqual([43, 8])
    const directory = Number(view.getBigUint64(8, true))
    const fields = Number(view.getBigUint64(directory, true))
    for (let i = 0; i < fields; i++) {
      const at = directory + 8 + i * 20
      if (view.getUint16(at, true) !== 324) continue
      const table = Number(view.getBigUint64(at + 12, true))
      expect(view.getBigUint64(at + 4, true)).toBe(625n)
      const [first, last] = [0, 624].map((tile) =>
        Number(view.getBigUint64(table + 8 * tile, true)),
      )
      expect((last ?? 0) - (first ?? 0)).toBe(624 * 4096 ** 2)
    }
  })

  it('takes tiles only in order, of the right kind, and all of them', async () => {
    const samples = samplesOf(image)
    const read = reader(image, samples)
    const create = () =>
      createSampleWriter('npy', new Uint8ArraySink(), image, { runtime: nodeRuntime, tile: 32 })
    const writer = await create()
    await expect(writer.add(read({ x: 32, y: 0, width: 32, height: 32 }, 0))).rejects.toThrow(
      'expects the tile at 0, 0 with 32 x 32',
    )
    const first = read({ x: 0, y: 0, width: 32, height: 32 }, 0)
    await expect(writer.add({ ...first, data: new Int16Array(samples.length) })).rejects.toThrow(
      '1 uint16 samples',
    )
    await expect(writer.add({ ...first, data: first.data.subarray(9) })).rejects.toThrow('uint16')
    await writer.add(first)
    await expect(writer.finish()).rejects.toThrow('1 of 9 tiles')
  })

  it('says what a file does not carry', async () => {
    const map: WrittenImage = { ...caseOf('tiff-utm-missing').image, missing: [-9999, -32768] }
    const settings = { runtime: nodeRuntime }
    const codes = async (format: 'npy' | 'tiff' | 'ome-tiff', from: WrittenImage) =>
      (await createSampleWriter(format, new Uint8ArraySink(), from, settings)).changes.map(
        ({ code }) => code,
      )
    expect(await codes('npy', map)).toEqual([
      'POSITION_DROPPED',
      'METADATA_DROPPED',
      'METADATA_DROPPED',
    ])
    expect(await codes('tiff', map)).toEqual(['METADATA_DROPPED'])
    expect(await codes('ome-tiff', map)).toEqual(['METADATA_DROPPED', 'POSITION_DROPPED'])
    expect(await codes('tiff', caseOf('tiff-heights-south-up').image)).toEqual(['POSITION_DROPPED'])
    expect(await codes('tiff', caseOf('tiff-wkt-column').image)).toEqual(['POSITION_DROPPED'])
    const named = {
      ...map,
      missing: [],
      coordinateSystem: {},
      place: { ...map.place, space: 'Mine' },
    }
    expect(await codes('tiff', named)).toEqual(['POSITION_DROPPED'])
    const seconds = { ...image, pixelSize: { x: 1, y: 2, unit: 's' } }
    expect(await codes('tiff', seconds)).toEqual(['UNITS_DROPPED'])
    expect(await codes('npy', image)).toEqual([])
    const local = { ...image, place: { space: 'm', x: 8.5, y: 22, stepX: 1, stepY: -1 } }
    expect(await codes('tiff', local)).toEqual(['POSITION_DROPPED', 'POSITION_DROPPED'])
    expect(
      await codes('tiff', {
        ...image,
        place: { space: 'm', x: -0.5, y: -0.5, stepX: 1, stepY: 1 },
      }),
    ).toEqual([])
    const third = { ...image, pixelSize: { x: 1 / 3, y: 1 / 3, unit: 'nm' } }
    const { changes } = await createSampleWriter('npy', new Uint8ArraySink(), third, settings)
    expect(changes[0]?.message).toContain('pixel size of 0.333333 x 0.333333 nm')
  })

  it('states planes that go down as going up in OME-Zarr, and says so', async () => {
    const down = { ...image, axes: [{ name: 'z', length: 3, start: 5, step: -0.5, unit: 'µm' }] }
    const map = mapEntries()
    const writer = await createEntryWriter('ome-zarr', map, down as WrittenImage, {
      runtime: nodeRuntime,
    })
    expect(writer.changes.map(({ message }) => message)).toEqual([
      expect.stringContaining('The planes along z go down.'),
    ])
  })

  it('writes NaN and two other missing markers as one', async () => {
    const small = { ...image, width: 4, height: 1, type: 'float32', missing: [-1, -2] } as const
    const sink = new Uint8ArraySink()
    const samples = Float32Array.of(-1, -2, NaN, 5)
    const writer = await createSampleWriter('tiff', sink, small, { runtime: nodeRuntime })
    await writeTiles(writer, small, reader(small, samples))
    const dataset = await openOurs(new Map([['', sink.toUint8Array()]]), tiffReader)
    const got = await planeOf(dataset, small, ['x', 'y'], [], 4)
    swapSampleBytes(got, 4)
    expect(got).toEqual(bytesOf(Float32Array.of(-1, -1, -1, 5)))
    expect(samples).toEqual(Float32Array.of(-1, -2, NaN, 5))
  })

  it('states pixel sizes as exact fractions', () => {
    expect(fraction(10_000 / 0.181)).toEqual([10_000_000, 181])
    expect(fraction(1e10)).toBeUndefined()
    expect(fraction(0)).toBeUndefined()
    for (const value of [Math.PI, 1e-7, 123456.789, 1 / 3]) {
      const [a = 0, b = 0] = fraction(value) ?? []
      expect(Math.abs(a / b / value - 1)).toBeLessThan(1e-9)
    }
  })
})

/** Eight bytes at once. The shared helper stops at four. */
function swapSampleBytes64(bytes: Uint8Array, size: number) {
  if (size < 8) return swapSampleBytes(bytes, size)
  for (let i = 0; i < bytes.length; i += 8) bytes.subarray(i, i + 8).reverse()
}

describe('outputs of several files', () => {
  let folder: string | undefined
  afterEach(async () => {
    if (folder) await rm(folder, { recursive: true, force: true })
    folder = undefined
  })
  const item = caseOf('ome-zarr-tcz')
  const settings = { ...item.options, runtime: nodeRuntime }
  const read = reader(item.image, samplesOf(item.image))

  it('fills a folder, a map and a ZIP file with the same entries', async () => {
    folder = await mkdtemp(join(tmpdir(), 'purejsimage-writers-'))
    const target = join(folder, 'new', 'image.ome.zarr')
    const zip = new Uint8ArraySink()
    const map = mapEntries()
    for (const entries of [folderEntries(target), zipEntries(zip), map]) {
      await writeTiles(
        await createEntryWriter('ome-zarr', entries, item.image, settings),
        item.image,
        read,
      )
      await entries.close()
    }
    const names = await readdir(target, { recursive: true, withFileTypes: true })
    expect(names.filter((entry) => entry.isFile())).toHaveLength(map.files.size)
    for (const [name, bytes] of map.files)
      expect(Buffer.compare(await readFile(join(target, name)), bytes)).toBe(0)
    // The group comes last, so an unfinished folder is not an image.
    expect([...map.files.keys()].at(-1)).toBe('zarr.json')

    const limits = {
      maxMetadataBytes: 2 ** 20,
      maxDimensions: 8,
      maxChunkBytes: 2 ** 20,
      maxDecodedChunkBytes: 2 ** 20,
      maxOpenSources: 100,
      maxCachedChunkBytes: 2 ** 20,
      maxStoreResolutions: 1000,
    }
    const { store } = await openZarrZipStore(new MemorySource(zip.toUint8Array()), { limits })
    const array = await store.openArray('1')
    expect(array.shape).toEqual([2, 2, 3, 23, 36])
    const direct = await openOurs(map.files, omeZarrReader)
    expect(direct.descriptor.axes.map(({ length }) => length)).toEqual([2, 2, 3, 45, 71])

    await expect(folderEntries(target).put('a', new Uint8Array(1))).rejects.toThrow(
      'already exists',
    )
  })

  it('refuses names outside the output, and removes an unfinished folder', async () => {
    folder = await mkdtemp(join(tmpdir(), 'purejsimage-writers-'))
    const target = join(folder, 'image.zarr')
    const zip = new Uint8ArraySink()
    for (const entries of [folderEntries(target), zipEntries(zip), mapEntries()]) {
      for (const name of ['../a', '/a', 'a//b', 'a/..', 'C:a', 'a\\b', ''])
        await expect(entries.put(name, new Uint8Array(1))).rejects.toMatchObject({
          code: 'INVALID_INPUT',
        })
      await entries.put('a/b', new Uint8Array(1))
      await expect(entries.put('a/b', new Uint8Array(1))).rejects.toThrow()
      await entries.abort(new Error('stop'))
    }
    expect(await readdir(folder)).toEqual([])
  })
})

describe('replacing bytes in a sink', () => {
  const steps = async (sink: ImageSink) => {
    await sink.write(Uint8Array.of(1, 2, 3))
    await sink.write(Uint8Array.of(4, 5))
    await sink.patch?.(1, Uint8Array.of(7, 8, 9))
    await expect(sink.patch?.(4, Uint8Array.of(1, 1))).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    })
    await sink.write(Uint8Array.of(6))
    await sink.close()
  }
  const wanted = Uint8Array.of(1, 7, 8, 9, 5, 6)

  it('works in memory and in a file', async () => {
    const memory = new Uint8ArraySink()
    await steps(memory)
    expect(memory.toUint8Array()).toEqual(wanted)
    const folder = await mkdtemp(join(tmpdir(), 'purejsimage-patch-'))
    try {
      await steps(new FileSink(join(folder, 'a')))
      expect(Uint8Array.from(await readFile(join(folder, 'a')))).toEqual(wanted)
    } finally {
      await rm(folder, { recursive: true })
    }
  })

  it('works in a file stream of a browser, and not in other streams', async () => {
    const bytes: number[] = []
    let at = 0
    class FileStream extends WritableStream<Uint8Array | WriteParams> {
      constructor() {
        super({
          write(chunk) {
            const command = chunk instanceof Uint8Array ? { type: 'write', data: chunk } : chunk
            if ('position' in command && typeof command.position === 'number') at = command.position
            if (!('data' in command) || !(command.data instanceof Uint8Array)) return
            for (const byte of command.data) bytes[at++] = byte
          },
        })
      }
    }
    vi.stubGlobal('FileSystemWritableFileStream', FileStream)
    try {
      await steps(webSink(new FileStream()))
      expect(bytes).toEqual([...wanted])
      expect(webSink(new WritableStream()).patch).toBeUndefined()
    } finally {
      vi.unstubAllGlobals()
    }
  })
})

describe('own compressor', () => {
  it('makes streams that zlib reads, for runs, noise and text', () => {
    let seed = 5
    const noise = (length: number, range: number) =>
      Uint8Array.from({ length }, () => {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
        return ((seed >>> 8) / 2 ** 24) ** 3 * range
      })
    for (const data of [
      new Uint8Array(0),
      Uint8Array.of(1),
      new Uint8Array(200_000),
      noise(100_000, 256),
      noise(70_000, 3),
      new TextEncoder().encode('to be or not to be, '.repeat(300)),
    ]) {
      const packed = zlibDeflate(data)
      expect(Buffer.compare(inflateSync(packed), data)).toBe(0)
      expect(packed.length).toBeLessThanOrEqual(
        data.length + 5 * Math.ceil(data.length / 32768) + 16,
      )
    }
  })

  it('stands in for CompressionStream', async () => {
    const data = new Uint8Array(5000)
    vi.stubGlobal('CompressionStream', undefined)
    try {
      const packed = await browserRuntime.deflate(data, { level: 6, strategy: 'default' })
      expect(inflateSync(packed)).toHaveLength(5000)
    } finally {
      vi.unstubAllGlobals()
    }
  })
})

it('keeps a 64-bit overview mean distinct from a large marker', async () => {
  const { levelMaker } = await import('../src/writers/levels.ts')
  const marker = 2 ** 54
  const image: WrittenImage = {
    ...caseOf('cog-utm-missing').image,
    width: 2,
    height: 2,
    channels: 1,
    type: 'int64',
    missing: [marker],
  }
  const values: (bigint | number)[] = []
  const add = levelMaker(image, 2, [image, { width: 1, height: 1 }], async (t) => {
    if (t.level === 1) values.push(t.data[0] ?? 0)
  })
  const m = BigInt(marker)
  await add({
    level: 0,
    column: 0,
    row: 0,
    width: 2,
    height: 2,
    data: BigInt64Array.of(m - 1n, m + 1n, m, m),
  })
  expect(values).toEqual([m + 1n])
})

it('keeps a weighted overview mean away from its missing markers', async () => {
  const { levelMaker } = await import('../src/writers/levels.ts')
  const image: WrittenImage = {
    ...caseOf('cog-utm-missing').image,
    width: 2,
    height: 2,
    channels: 4,
    kind: 'color',
    type: 'uint8',
    missing: [101, 100, 102],
  }
  const add = levelMaker(image, 2, [image, { width: 1, height: 1 }], async (t) => {
    if (t.level === 1) expect([...t.data.slice(0, 4)]).toEqual([103, 103, 103, 103])
  })
  await add({
    level: 0,
    column: 0,
    row: 0,
    width: 2,
    height: 2,
    data: Uint8Array.of(99, 99, 99, 99, 103, 103, 103, 103, 101, 101, 101, 101, 101, 101, 101, 101),
  })
})
