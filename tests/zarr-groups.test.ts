import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { extract, inspect, readPoint, scanDirectory } from '../src/inspect/node.ts'
import { ScientificReaderRegistry } from '../src/scientific/reader.ts'
import { createZarrReader } from '../src/scientific/readers/zarr.ts'
import { directoryContext, directoryPlane } from './helpers/scientific-directory.ts'
import { readNpy } from './support/programs/read-values.ts'

let folder = ''
beforeAll(async () => {
  folder = await mkdtemp(join(tmpdir(), 'purejsimage-zarr-'))
})
afterAll(() => rm(folder, { recursive: true }))

type Files = Readonly<Record<string, object>>

/** Objects are written as JSON, typed arrays as they are. */
async function store(name: string, files: Files) {
  for (const [path, value] of Object.entries(files)) {
    const file = join(folder, name, path)
    await mkdir(dirname(file), { recursive: true })
    await writeFile(
      file,
      ArrayBuffer.isView(value) ? new Uint8Array(value.buffer) : JSON.stringify(value),
    )
  }
  return join(folder, name)
}

const array = (type: string, shape: number[], names: string[], attributes = {}, fill = 0) => ({
  zarr_format: 3,
  node_type: 'array',
  shape,
  data_type: type,
  chunk_grid: { name: 'regular', configuration: { chunk_shape: shape } },
  chunk_key_encoding: { name: 'default' },
  codecs: [{ name: 'bytes', configuration: { endian: 'little' } }],
  fill_value: fill,
  dimension_names: names,
  attributes,
})
const group = (attributes = {}, metadata?: object) => ({
  zarr_format: 3,
  node_type: 'group',
  attributes,
  ...(metadata
    ? { consolidated_metadata: { kind: 'inline', must_understand: false, metadata } }
    : {}),
})

/** A map of 2 rows and 3 columns, whose first row is the southern one. */
const rows = {
  'day/lat': array('float64', [2], ['lat'], { units: 'degrees_north', standard_name: 'latitude' }),
  'day/lon': array('float64', [3], ['lon'], { units: 'degrees_east', standard_name: 'longitude' }),
  'day/crs': array('int32', [], [], { grid_mapping_name: 'latitude_longitude' }),
  'day/heat': array('int16', [2, 3], ['lat', 'lon'], {
    grid_mapping: 'crs',
    units: 'K',
    scale_factor: 0.5,
    _FillValue: -9,
  }),
}
const chunks = {
  'day/lat/c/0': Float64Array.of(50, 52),
  'day/lon/c/0': Float64Array.of(10, 11, 12),
  'day/heat/c/0/0': Int16Array.of(1, 2, 3, 4, -9, 6),
}
const files = Object.fromEntries(
  Object.entries(rows).map(([path, json]) => [`${path}/zarr.json`, json]),
)

it('opens the arrays that a group names, with their coordinates, place and missing value', async () => {
  const gone = array('int16', [2, 3], ['lat', 'lon'])
  const path = await store('named', {
    'zarr.json': group({}, { ...rows, day: group(), 'day/gone': gone }),
    'day/zarr.json': group(),
    ...files,
    ...chunks,
  })
  const { status, message, datasets } = await inspect(path)
  expect(status).toBe('open')
  expect(message).toContain('Arrays that the group lists but that were not found: 1.')
  expect(message).toContain('day/gone (missing)')
  expect(message).toContain('Arrays left out because they hold text')
  const heat = datasets.findIndex(({ height }) => height === 2)
  expect(datasets[heat]).toMatchObject({
    width: 3,
    noData: -9,
    components: [{ conversion: { scale: 0.5, offset: 0, unit: 'K' } }],
    axes: [
      { unit: 'degrees_north', direction: 'north' },
      { unit: 'degrees_east', direction: 'east' },
    ],
    // zarr-python gives these coordinates. They are centers, and the first row is in the south.
    spatialReference: {
      kind: 'geographic',
      pixelRegistration: 'pixel-is-point',
      pixelToWorld: [1, 0, 10, 0, 2, 50],
    },
  })
  const { npy } = await extract(path, { dataset: heat })
  expect(Array.from(readNpy(npy).data)).toEqual([1, 2, 3, 4, -9, 6])
})

it('walks the folders of a group that names no arrays, and of Zarr version 2', async () => {
  const listed = await store('walked', {
    'zarr.json': group(),
    'day/zarr.json': group(),
    ...files,
    ...chunks,
  })
  expect((await inspect(listed)).datasets.map(({ height }) => height)).toContain(2)

  const old = await store('old.zarr', {
    '.zgroup': { zarr_format: 2 },
    'deep/.zgroup': { zarr_format: 2 },
    'deep/a/.zarray': {
      zarr_format: 2,
      shape: [1, 2],
      chunks: [1, 2],
      dtype: '|u1',
      compressor: null,
      filters: null,
      fill_value: 0,
      order: 'C',
    },
    'deep/a/.zattrs': { _ARRAY_DIMENSIONS: ['y', 'x'] },
    'deep/a/0.0': Uint8Array.of(7, 8),
  })
  const { npy } = await extract(old, { dataset: 0 })
  expect(Array.from(readNpy(npy).data)).toEqual([7, 8])
})

it('takes the place from the transform and the code that a GeoZarr group states', async () => {
  const image = array('uint8', [2, 2], ['y', 'x'], {})
  const place = {
    'spatial:transform': [10, 0, 500_000, 0, -10, 4_000_000],
    'proj:code': 'EPSG:32632',
  }
  const vector = (name: string) =>
    array('float64', [2], [name], { units: 'm', standard_name: `projection_${name}_coordinate` })
  const path = await store('geo', {
    'zarr.json': group(place, { image, x: vector('x'), y: vector('y') }),
    'image/zarr.json': image,
    'image/c/0/0': Uint8Array.of(1, 2, 3, 4),
    'x/zarr.json': vector('x'),
    'y/zarr.json': vector('y'),
    'x/c/0': Float64Array.of(500_005, 500_015),
    'y/c/0': Float64Array.of(3_999_995, 3_999_985),
  })
  const { datasets } = await inspect(path)
  expect(datasets.find(({ width }) => width === 2)?.spatialReference).toMatchObject({
    authority: 'EPSG',
    code: '32632',
    pixelRegistration: 'pixel-is-area',
    pixelToWorld: place['spatial:transform'],
  })
})

it('says why a group does not open', async () => {
  const image = { multiscales: [{ version: '0.4', axes: [], datasets: [{ path: '0' }] }] }
  const mixed = await store('mixed', {
    'zarr.json': group(),
    'photo/zarr.json': group({ ome: image }),
  })
  expect(await inspect(mixed)).toMatchObject({
    code: 'UNSUPPORTED_PROFILE',
    message:
      'This reader cannot open the selected layout. Reason: This Zarr group holds OME-Zarr images. Open the folder photo alone.',
  })
  // A scan still finds the image inside.
  const { entries } = await scanDirectory(mixed)
  expect(entries.map(({ members }) => members[0]?.path)).toContain('photo/zarr.json')

  const { context } = directoryContext(group())
  const reader = createZarrReader({ arrayPaths: 'listed' })
  await expect(reader.open(context)).rejects.toThrow('cannot be listed')
})

it('reads a second part of a shard after the first request has ended', async () => {
  const sharded = {
    ...array('uint8', [2, 4], ['y', 'x']),
    codecs: [
      {
        name: 'sharding_indexed',
        configuration: {
          chunk_shape: [2, 2],
          codecs: [{ name: 'bytes' }],
          index_codecs: [{ name: 'bytes', configuration: { endian: 'little' } }],
          index_location: 'end',
        },
      },
    ],
  }
  const index = BigUint64Array.of(0n, 4n, 4n, 4n)
  const shard = Uint8Array.from([1, 2, 5, 6, 3, 4, 7, 8, ...new Uint8Array(index.buffer)])
  const { context } = directoryContext(sharded, { 'c/0/0': shard })
  const document = await new ScientificReaderRegistry([createZarrReader()]).open(context)
  const dataset = await document.openDataset('array')
  const read = async (x: number) => {
    const request = new AbortController()
    const plane = { displayAxes: ['x', 'y'], fixedIndices: [], x, width: 2 } as const
    const data = await directoryPlane(dataset, { ...plane, signal: request.signal })
    request.abort()
    return [...data]
  }
  expect(await read(0)).toEqual([1, 2, 5, 6])
  expect(await read(2)).toEqual([3, 4, 7, 8])
  await document.close?.()
})

it.each(['sample.n5', 'sample.precomputed', 'sample-v2.zarr'])(
  'opens the folder %s',
  async (name) => {
    const result = await inspect(`tests/fixtures/scientific-containers/${name}`)
    expect(result).toMatchObject({ status: 'open', datasetCount: 1 })
  },
)

it('names the kinds of folders that are one image', async () => {
  const plain = await store('no store', { 'notes.json': {} })
  await expect(inspect(plain)).rejects.toThrow('not a Zarr, N5 or Neuroglancer store')
})

it('checks all missing markers before scaling Zarr samples and coordinates', async () => {
  const path = await store('holes.zarr', {
    'zarr.json': group(),
    'x/zarr.json': array('int16', [3], ['x'], { _FillValue: 4, scale_factor: 0.5 }),
    'x/c/0': Int16Array.of(0, 1, 4),
    'data/zarr.json': array('int16', [1, 3], ['y', 'x'], {
      _FillValue: -9,
      missing_value: [-1, -2],
    }),
    'data/c/0/0': Int16Array.of(-9, -1, -2),
  })
  const dataset = (await inspect(path)).datasets.findIndex(
    (d) => d.height === 1 && d.axes.length === 2,
  )
  for (const x of [0, 1, 2]) {
    const point = await readPoint(path, { dataset, x, y: 0 })
    expect(point.position[0]).not.toHaveProperty('coordinate')
    expect(point.valid).toBe(false)
  }
})

it('reads unsigned samples, limits and axes before scaling', async () => {
  const attrs = { _Unsigned: 'true', scale_factor: 0.5, units: 'mm', valid_range: [-5, -1] }
  const path = await store('unsigned.zarr', {
    'zarr.json': group(),
    'x/zarr.json': array('int16', [5], ['x'], attrs),
    'x/c/0': Int16Array.of(-5, -4, -3, -2, -1),
    'data/zarr.json': array('int16', [1, 5], ['y', 'x'], {
      ...attrs,
      _FillValue: -2,
      missing_value: -3,
    }),
    'data/c/0/0': Int16Array.of(0, -4, -3, -2, -1),
  })
  const point = (x: number) => readPoint(path, { dataset: 0, x, y: 0 })
  expect(await point(4)).toMatchObject({
    value: 65535,
    described: 32767.5,
    position: [{ coordinate: 32767.5, unit: 'mm' }, { axis: 'y' }],
  })
  for (const x of [0, 2, 3]) expect((await point(x)).valid).toBe(false)
  expect((await point(1)).valid).toBe(true)
})

it('compares unsigned 64-bit limits and missing codes without rounding', async () => {
  const attrs = { _Unsigned: 'true', valid_range: [-5, -2], missing_value: -3 }
  const path = await store('wide.zarr', {
    'zarr.json': group(),
    'data/zarr.json': array('int64', [1, 5], ['y', 'x'], attrs),
    'data/c/0/0': BigInt64Array.of(-6n, -5n, -4n, -3n, -1n),
  })
  const valid = []
  for (let x = 0; x < 5; x++) valid.push((await readPoint(path, { dataset: 0, x, y: 0 })).valid)
  expect(valid).toEqual([false, true, true, false, false])
})
