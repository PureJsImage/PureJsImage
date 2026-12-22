import { deflateSync } from 'node:zlib'
import jpeg from 'jpeg-js'
import { PNG } from 'pngjs'
import sharp from 'sharp'
import { describe, expect, it } from 'vitest'
import { openSource } from '../src/blocks/source.ts'
import { xyAxes } from '../src/inspect/describe-dataset.ts'
import { discover } from '../src/inspect/discover.ts'
import { type Session, withInput } from '../src/inspect/inspect.ts'
import { localInput } from '../src/inspect/node-input.ts'
import { selectedDataset } from '../src/inspect/selection.ts'
import { nodePlatform } from '../src/node-platform.ts'
import type { ScientificDataset } from '../src/scientific/dataset.ts'
import type { ScientificReader } from '../src/scientific/reader.ts'
import { jpegReader } from '../src/scientific/readers/jpeg.ts'
import { npyReader } from '../src/scientific/readers/npy.ts'
import { pngReader } from '../src/scientific/readers/png.ts'
import { tiffReader } from '../src/scientific/readers/tiff.ts'
import { MemorySource } from '../src/source.ts'
import { type SmallTiff, smallTiff } from './helpers/small-tiff.ts'
import { middlePlane, readArea, readStoredTiles } from './helpers/stored-tiles.ts'

const fixtures = new URL('fixtures/', import.meta.url).pathname

async function withDataset<T>(
  file: string,
  dataset: number,
  use: (dataset: ScientificDataset) => Promise<T>,
) {
  const { input, options } = await localInput(fixtures + file, {})
  const execute = async (session: Session) =>
    use(await selectedDataset(session, { ...options, dataset }))
  return withInput(input, options, execute, discover)
}

async function openBytes(reader: ScientificReader, name: string, bytes: Uint8Array) {
  const document = await reader.open({
    primary: { id: 'file', name, source: new MemorySource(bytes) },
  })
  return document.openDataset(document.datasets[0]?.id ?? '')
}

const containers = 'scientific-containers'
type Axes = readonly [string, string]

type Case = readonly [
  file: string,
  dataset: number,
  level: number,
  tile: readonly [number, number],
  axes?: Axes,
]
const files: readonly Case[] = [
  ['cog/bigtiff-lzw-rgba.tif', 0, 0, [4, 4]],
  ['cog/classic-jpeg-rgb-nir.tif', 0, 1, [8, 8]],
  ['cog/subifd-deflate-rotated.tif', 0, 0, [8, 8]],
  ['geo/synthetic-hfa-uint8.img', 0, 0, [32, 32]],
  ['cdf5-records.nc', 0, 0, [3, 1]],
  ['earth-observation/abi.nc', 0, 0, [3, 2], ['axis1', 'axis0']],
  ['earth-observation/abi.nc', 0, 0, [2, 3], ['axis0', 'axis1']],
  [`${containers}/indexed.ndpi`, 0, 0, [8, 8]],
  [`${containers}/strips.ndpi`, 0, 0, [8, 8]],
  [`${containers}/areas.scn`, 0, 0, [16, 16]],
  [`${containers}/channels.lif`, 0, 0, [3, 1]],
  [`${containers}/coordinates.h5`, 2, 0, [7, 1], ['axis1', 'axis0']],
  [`${containers}/eiger_data_000001.h5`, 0, 0, [5, 4], ['axis2', 'axis1']],
  [`${containers}/signal.nxs`, 0, 0, [2, 3], ['axis2', 'axis1']],
  [`${containers}/climate.nc`, 0, 0, [4, 1], ['axis1', 'axis0']],
  [`${containers}/fibtof.h5`, 0, 0, [2, 2]],
  [`${containers}/image06.ozx`, 0, 0, [2, 2], ['x', 'y']],
  [`${containers}/image06.ozx`, 0, 0, [2, 2], ['y', 'x']],
  [`${containers}/sample.precomputed/info`, 0, 0, [3, 3]],
  [`${containers}/lzw.lsm`, 0, 0, [29, 13]],
  [`${containers}/float.lsm`, 0, 0, [4, 1]],
  [`${containers}/mosaic.czi`, 0, 1, [3, 1]],
  [`${containers}/density.ccp4`, 0, 0, [10, 1]],
  [`${containers}/frames.edf`, 0, 0, [3, 1]],
  [`${containers}/grid.vti`, 0, 0, [4, 1]],
  [`${containers}/philips.tiff`, 0, 1, [16, 16]],
  [`${containers}/tiled-slide.dcm`, 0, 0, [3, 2]],
  [`${containers}/slice-a.dcm`, 0, 0, [3, 1]],
  ['scientific-surface/nanonis-afm-generic4.sxm', 0, 0, [128, 1]],
]

describe('stated storage of a plane', () => {
  it.each(files.map(([file, index, level, tile, axes]) => ({ file, index, level, tile, axes })))(
    '$file, dataset $index, level $level: $tile',
    async ({ file, index, level, tile, axes }) => {
      await withDataset(file, index, async (dataset) => {
        const plane = middlePlane(dataset, axes ?? xyAxes(dataset.descriptor) ?? ['x', 'y'], level)
        const read = await readStoredTiles(dataset, plane)
        expect(read).toMatchObject({ tile, forward: false, same: true, starts: 0 })
        expect(read?.tiles).toBe(read?.stored)
      })
    },
  )

  const tiff = { width: 19, height: 41, bytesPerSample: 2 } as const
  it.each<[string, Omit<SmallTiff, 'width' | 'height' | 'bytesPerSample'>, object]>([
    ['raw rows', {}, { tile: [19, 1], forward: false, tiles: 41, starts: 0 }],
    ['raw strips', { rowsPerStrip: 6, gap: 5 }, { tile: [19, 1], forward: false, tiles: 41 }],
    ['one deflated strip', { deflate: true }, { tile: [19, 1], forward: true, starts: 1 }],
    ['deflated strips', { deflate: true, rowsPerStrip: 6 }, { tile: [19, 6], tiles: 7 }],
    ['tiles', { tile: [16, 16] }, { tile: [16, 16], forward: false, tiles: 6 }],
    [
      'planar tiles',
      { tile: [16, 16], planar: true, channels: 3, deflate: true },
      { tile: [16, 16], forward: false, tiles: 6 },
    ],
  ])('TIFF with %s', async (_, layout, expected) => {
    const dataset = await openBytes(tiffReader, 'a.tif', smallTiff({ ...tiff, ...layout }))
    const read = await readStoredTiles(dataset, middlePlane(dataset, ['x', 'y']))
    expect(read).toMatchObject({ ...expected, same: true })
    if (read?.tile[1] === 1) expect(read.tiles).toBe(41)
  })

  it('a TIFF whose strips are read with gaps decodes no strip in between', async () => {
    const file = smallTiff({ ...tiff, deflate: true, rowsPerStrip: 6 })
    const dataset = await openBytes(tiffReader, 'a.tif', file)
    const { plane } = middlePlane(dataset, ['x', 'y'])
    for (const y of [6, 0, 12, 36])
      await readArea(dataset, plane, { x: 0, y, width: 19, height: Math.min(6, 41 - y) })
    expect(dataset.storage?.counts).toEqual({ tiles: 4, starts: 0 })
  })

  it('an NPY array and its transposed view', async () => {
    const header = "{'descr': '<u2', 'fortran_order': False, 'shape': (9, 7), }".padEnd(117)
    const bytes = Buffer.concat([
      Buffer.from('\x93NUMPY\x01\x00\x76\x00', 'latin1'),
      Buffer.from(`${header}\n`),
      Buffer.from(Uint8Array.from({ length: 126 }, (_, i) => i)),
    ])
    const dataset = await openBytes(npyReader, 'a.npy', bytes)
    const [x, y] = ['axis1', 'axis0'] as const
    expect(await readStoredTiles(dataset, middlePlane(dataset, [x, y]))).toMatchObject({
      tile: [7, 1],
      tiles: 9,
      same: true,
    })
    // The stored rows are the columns of this view.
    expect(await readStoredTiles(dataset, middlePlane(dataset, [y, x]))).toMatchObject({
      tile: [1, 7],
      tiles: 9,
      same: true,
    })
  })

  it.each(['grid-compressed.vti', 'lossless.nd2', 'joints.bif', 'mosaic.czi'])(
    '%s does not claim a shape that it cannot keep',
    async (file) => {
      await withDataset(`${containers}/${file}`, 0, async (dataset) => {
        const { plane } = middlePlane(dataset, ['x', 'y'])
        expect(await dataset.storage?.plane(plane)).toBeUndefined()
      })
    },
  )
})

const [width, height] = [90, 70]
const colors = Uint8Array.from({ length: width * height * 4 }, (_, i) =>
  i % 4 === 3 ? 255 : (i * 7) & 255,
)

describe('decoders that only move down', () => {
  const png = new PNG({ width, height })
  png.data.set(colors)
  it.each([
    ['JPEG', jpegReader, () => jpeg.encode({ width, height, data: colors }, 90).data, 8],
    ['PNG', pngReader, () => PNG.sync.write(png), 1],
    [
      'TIFF strip',
      tiffReader,
      () => smallTiff({ width, height, bytesPerSample: 1, channels: 3, deflate: true }),
      1,
    ],
  ] as const)(
    '%s: one start for a pass, and one more to go back',
    async (_, reader, bytes, rows) => {
      const dataset = await openBytes(reader, 'a', bytes())
      const plane = middlePlane(dataset, ['x', 'y'])
      const read = await readStoredTiles(dataset, plane)
      expect(read).toMatchObject({ forward: true, starts: 1, same: true })
      expect(read?.tile[1] ?? 0).toBeGreaterThanOrEqual(rows)
      expect(read?.tiles).toBe(read?.stored)
      const counts = dataset.storage?.counts
      const starts = counts?.starts ?? 0
      const area = { x: 0, width, height: 5 }
      await readArea(dataset, plane.plane, { ...area, y: 40 })
      await readArea(dataset, plane.plane, { ...area, y: 45 })
      expect(counts?.starts).toBe(starts + 1)
      await readArea(dataset, plane.plane, { ...area, y: 44 })
      expect(counts?.starts).toBe(starts + 2)
      // A narrow window is cut out inside the decoder, which starts for it alone.
      await readArea(dataset, plane.plane, { x: 3, y: 49, width: 40, height: 5 })
      expect(counts?.starts).toBe(starts + 3)
    },
  )

  it.each([
    [1, false],
    [2, false],
    [3, true],
    [6, true],
    [8, true],
  ] as const)('a photo with EXIF orientation %i', async (orientation, turned) => {
    const input = await sharp(colors, { raw: { width, height, channels: 4 } })
      .jpeg({ chromaSubsampling: '4:4:4' })
      .withMetadata({ orientation })
      .toBuffer()
    const execute = async (session: Session) => {
      const settings = {
        platform: async () => nodePlatform,
        file: 0,
        keyOf: () => 'photo',
        count: 1,
      }
      const source = await openSource(session, {}, settings)
      const { image } = source.step(1)
      // A mirrored or turned photo is a view of the pixels as they are decoded.
      const decoded = image.inputs[0] ?? image
      const shown = orientation > 4 ? [height, width] : [width, height]
      expect([image.width, image.height, source.turned]).toEqual([...shown, turned])
      expect(decoded).toMatchObject({ tile: [width, 8], forward: true })
      // One tile of a turned photo needs every decoded row, so the file is decoded once.
      if (turned) expect(image.tile).toEqual(shown)
      for (let y = 0; y + 16 <= decoded.height; y += 16)
        await decoded.compute({ x: 0, y, width: 16, height: 16 }, [], [])
      // The decoder is one row of blocks ahead.
      expect(source.counts).toEqual({ tiles: 9, starts: 1 })
      await source.close()
    }
    await withInput(input, {}, execute, discover)
  })
})

it('the same Zarr chunk is decoded once for all rows of a read', async () => {
  // 64 rows in one chunk are given out in two blocks.
  const files = new Map([
    [
      '.zarray',
      Buffer.from(
        JSON.stringify({
          zarr_format: 2,
          shape: [64, 5],
          chunks: [64, 4],
          dtype: '|u1',
          compressor: { id: 'zlib', level: 1 },
          fill_value: 0,
          order: 'C',
          filters: null,
        }),
      ),
    ],
    ['0.0', deflateSync(Uint8Array.from({ length: 256 }, (_, i) => i))],
    ['0.1', deflateSync(Uint8Array.from({ length: 256 }, (_, i) => 255 - i))],
  ])
  const { zarrReader } = await import('../src/scientific/readers/zarr.ts')
  const resource = (name: string) => {
    const bytes = files.get(name)
    return bytes && { id: name, name, source: new MemorySource(bytes) }
  }
  const primary = resource('.zarray')
  if (!primary) throw new Error('Missing test array')
  const document = await zarrReader.open({
    primary,
    companions: { resolve: async (request) => resource('name' in request ? request.name : '') },
  })
  const dataset = await document.openDataset(document.datasets[0]?.id ?? '')
  const [y, x] = dataset.descriptor.axes.map(({ id }) => id) as [string, string]
  for (const axes of [
    [x, y],
    [y, x],
  ] as const) {
    const read = await readStoredTiles(dataset, middlePlane(dataset, axes))
    expect(read).toMatchObject({ forward: false, tiles: 2, stored: 2, same: true })
    const { tiles } = dataset.storage?.counts ?? { tiles: 0 }
    await readArea(dataset, middlePlane(dataset, [x, y]).plane, {
      x: 0,
      y: 0,
      width: 5,
      height: 64,
    })
    expect(dataset.storage?.counts.tiles).toBe(tiles + 2)
  }
})
