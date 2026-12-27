import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { openImage } from '../src/blocks/node.ts'
import { cite } from '../src/cite/node.ts'
import { geoNetCdfReader } from '../src/geo/readers/netcdf.ts'
import { geoNetCdf4Reader } from '../src/geo/readers/netcdf4.ts'
import { extract, inspect, readPoint } from '../src/inspect/index.ts'
import { createNetcdf4Reader } from '../src/scientific/readers/netcdf4.ts'
import { MemorySource } from '../src/source.ts'
import { wktAuthority } from '../src/wkt.ts'
import {
  createNetCdfClassicFixture,
  type FixtureNetCdfAttribute,
} from './helpers/netcdf-classic-fixture.ts'

const file = (name: string) => readFileSync(`tests/fixtures/scientific-containers/${name}`)
const context = (name: string) => ({
  primary: { id: 'primary', name, source: new MemorySource(file(name)) },
})
const input = { name: 'fixed-grid.nc' }

// The numbers come from netCDF4 1.7.5.1 and GDAL 3.12.2, which read the same file.
const step = 0.000056000000768108293
const place = {
  kind: 'projected',
  pixelRegistration: 'pixel-is-point',
  projection: {
    name: 'geostationary',
    parameters: {
      perspective_point_height: 35786023,
      longitude_of_projection_origin: -75,
      sweep_angle_axis: 'x',
      semi_major_axis: 6378137,
    },
  },
}

describe('NetCDF-4 files from older libraries, with packed unsigned samples', () => {
  it('states type, no-data, conversion and the fixed grid of a satellite product', async () => {
    const { status, datasetCount, datasets } = await inspect(file('fixed-grid.nc'), input)
    expect({ status, datasetCount }).toEqual({ status: 'open', datasetCount: 6 })
    const [image, quality, count, sector] = datasets
    expect(image).toMatchObject({
      width: 4,
      height: 3,
      plane: ['axis1', 'axis0'],
      sampleType: 'uint16',
      noData: 65535,
      components: [
        { conversion: { scale: 0.06145332008600235, offset: 89.62000274658203, unit: 'K' } },
      ],
      spatialReference: place,
    })
    expect(image?.components?.[0]).not.toHaveProperty('unit')
    const transform = image?.spatialReference?.pixelToWorld ?? []
    expect([transform[1], transform[3]]).toEqual([0, 0])
    // Meters, as in GDAL: the scan angle times the height. GDAL gives the outer corner.
    const [pixel = 0, , left = 0, , line = 0, top = 0] = transform
    expect(pixel).toBeCloseTo(2004.0173154875326, 6)
    expect(line).toBeCloseTo(-4008.0346309747547, 6)
    expect(left - pixel / 2).toBeCloseTo(-3426869.609418601, 4)
    expect(top - line / 2).toBeCloseTo(4570161.60038736, 4)
    // The axes keep the numbers of the file.
    const x = image?.axes.find(({ id }) => id === 'axis1')
    expect(x).toMatchObject({ unit: 'rad', coordinates: { step: expect.closeTo(step, 14) } })
    expect(quality).toMatchObject({ sampleType: 'uint8', noData: 255, spatialReference: place })
    // The library fills an array before the first write and notes the marker in the file.
    expect(count).toMatchObject({ sampleType: 'int16', noData: -32767 })
    expect(sector).toMatchObject({ axes: image?.axes, spatialReference: place })
  })

  it('gives the rule for a stored count next to its value', async () => {
    const point = await readPoint(file('fixed-grid.nc'), { ...input, dataset: 0, x: 3, y: 0 })
    expect(point).toMatchObject({ value: 40000, valid: true, sampleType: 'uint16' })
    const { scale = 0, offset = 0, unit } = point.conversion ?? {}
    expect(40000 * scale + offset).toBeCloseTo(2547.7529296875, 3)
    expect(unit).toBe('K')
    const missing = await readPoint(file('fixed-grid.nc'), { ...input, dataset: 0, x: 1, y: 1 })
    expect(missing).toMatchObject({ value: 65535, valid: false })
    const { npy, conversion } = await extract(file('fixed-grid.nc'), { ...input, dataset: 0 })
    expect(conversion?.unit).toBe('K')
    expect(new TextDecoder().decode(npy.subarray(0, 80))).toContain("'<u2'")
    const view = new DataView(npy.buffer, npy.byteOffset + npy.length - 24)
    expect(Array.from({ length: 12 }, (_, i) => view.getUint16(2 * i, true))).toEqual([
      0, 1000, 4095, 40000, 65534, 65535, 32768, 32767, 1, 2, 3, 4,
    ])
  })

  it('unpacks unsigned samples and applies markers and limits of the signed type', async () => {
    const document = await createNetcdf4Reader({ decodeCF: true }).open(context('fixed-grid.nc'))
    const dataset = await document.openDataset('/CMI')
    const row = { axisId: 'axis1', fixedIndices: [{ axisId: 'axis0', index: 1 }] }
    const values: number[] = []
    for await (const { data } of dataset.readSeries?.(row) ?? []) {
      const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
      for (let i = 0; i < data.length; i += 8) values.push(view.getFloat64(i))
    }
    // netCDF4 gives these float32 values, and masks the second one.
    const expected = [4116.90185546875, NaN, 2103.322509765625, 2103.260986328125]
    expect(values.map(Math.fround)).toEqual(expected)
    await document.close?.()
  })

  it('opens the same map grid with the geo reader', async () => {
    const document = await geoNetCdf4Reader.open(context('fixed-grid.nc'))
    expect(document.datasets.map(({ id }) => id)).toEqual(['CMI', 'DQF'])
    const { descriptor } = await document.openDataset('CMI')
    expect(descriptor.spatialReference).toMatchObject({
      coordinateSystemType: 'projected',
      name: 'geostationary',
      horizontalUnit: { name: 'm' },
      state: 'incomplete',
    })
    expect(descriptor.bands).toMatchObject([
      { dataType: 'uint16', noData: 65535, unit: 'K', validRange: [0, 65534] },
    ])
    await document.close?.()
  })
})

describe('classic NetCDF', () => {
  const text = (name: string, values: string): FixtureNetCdfAttribute => ({
    name,
    type: 'char',
    values,
  })
  const float = (name: string, value: number): FixtureNetCdfAttribute => ({
    name,
    type: 'float',
    values: [value],
  })
  const vector = (name: string, scale: number, offset: number, unit: string) => ({
    name,
    dimensions: [name],
    type: 'short' as const,
    attributes: [
      text('units', unit),
      text('axis', name.toUpperCase()),
      float('scale_factor', scale),
      float('add_offset', offset),
    ],
    values: [0, 50, 100],
  })
  const packed = (mapping: readonly FixtureNetCdfAttribute[], scale: number, unit: string) => {
    const { bytes } = createNetCdfClassicFixture({
      version: 1,
      dimensions: ['y', 'x'].map((name) => ({ name, length: 3 })),
      variables: [
        vector('y', -scale, 250 * scale, unit),
        vector('x', scale, -250 * scale, unit),
        { name: 'grid', dimensions: [], type: 'int', attributes: mapping, values: [0] },
        {
          name: 'counts',
          dimensions: ['y', 'x'],
          type: 'short',
          attributes: [
            text('grid_mapping', 'grid'),
            text('units', 'K'),
            float('scale_factor', 0.5),
            float('add_offset', 100),
          ],
          values: [0, 1, 2, 3, 4, 5, 6, 7, -32767],
        },
      ],
    })
    if (!bytes) throw new Error('Expected a small file')
    return bytes
  }
  const satellite = [
    text('grid_mapping_name', 'geostationary'),
    float('longitude_of_projection_origin', -89.5),
    float('semi_major_axis', 6378137),
    float('semi_minor_axis', 6356752),
    text('sweep_angle_axis', 'x'),
    text('long_name', 'free text'),
  ]
  const height = float('perspective_point_height', 35786024)
  const cone = [
    text('grid_mapping_name', 'lambert_conformal_conic'),
    float('standard_parallel', 25),
    float('longitude_of_central_meridian', -95),
    float('latitude_of_projection_origin', 25),
    float('earth_radius', 6371200),
  ]

  it('unpacks coordinate vectors, so that rows run south and columns run east', async () => {
    const { datasets } = await inspect(packed(satellite, 0.0005, 'rad'), { name: 'old.nc' })
    expect(datasets).toHaveLength(1)
    const [dataset] = datasets
    expect(dataset).toMatchObject({
      sampleType: 'int16',
      noData: -32767,
      components: [{ kind: 'scalar', conversion: { scale: 0.5, offset: 100, unit: 'K' } }],
      spatialReference: {
        kind: 'projected',
        projection: {
          name: 'geostationary',
          parameters: { longitude_of_projection_origin: -89.5, sweep_angle_axis: 'x' },
        },
      },
    })
    const [a, , c, , e, f] = dataset?.spatialReference?.pixelToWorld ?? []
    for (const [found, expected] of [
      [a, 0.025],
      [c, -0.125],
      [e, -0.025],
      [f, 0.125],
    ])
      expect(found).toBeCloseTo(expected ?? NaN, 8)
    expect(JSON.stringify(dataset)).not.toContain('free text')
  })

  // The steps and the first centers that GDAL 3.12.2 gives for the same bytes.
  it.each([
    ['scan angles', [...satellite, height], 0.0005, 'rad', [894650.6424936233, -4473253]],
    ['kilometers', cone, 0.5, 'km', [25000, -125000]],
    ['meters', cone, 500, 'm', [25000, -125000]],
  ] as const)(
    'places a map with coordinates in %s in meters',
    async (_, mapping, scale, unit, at) => {
      const { datasets } = await inspect(packed(mapping, scale, unit), { name: 'map.nc' })
      const [a, , c, , e, f] = datasets[0]?.spatialReference?.pixelToWorld ?? []
      for (const [found, expected] of [
        [a, at[0]],
        [c, at[1]],
        [e, -at[0]],
        [f, -at[1]],
      ] as const)
        expect(found).toBeCloseTo(expected, 5)
      expect(datasets[0]?.axes[0]).toMatchObject({ unit })
    },
  )
})

it('takes the code of the whole reference system from WKT, not that of a unit or datum', () => {
  const unit = 'UNIT["metre",1,AUTHORITY["EPSG","9001"]]'
  const base = `GEOGCS["WGS 84",AUTHORITY["EPSG","4326"]]`
  expect(wktAuthority(`PROJCS["Own",${base},${unit}]`)).toBeUndefined()
  expect(wktAuthority(`PROJCS["Own",${base},${unit},AUTHORITY["EPSG","32611"]]\n`)).toEqual([
    'EPSG',
    '32611',
  ])
  expect(wktAuthority('GEOGCRS["WGS 84",ID["EPSG",4326]]')).toEqual(['EPSG', '4326'])
})

it('masks default fills alongside missing_value before scaling coordinates', async () => {
  const { bytes } = createNetCdfClassicFixture({
    version: 1,
    dimensions: [
      { name: 'time', length: 2 },
      { name: 'probe', length: 3 },
    ],
    variables: [
      {
        name: 'probe',
        dimensions: ['probe'],
        type: 'short',
        values: [0, 1, -99],
        attributes: [
          { name: 'units', type: 'char', values: 'mm' },
          { name: 'scale_factor', type: 'float', values: [0.5] },
          { name: '_FillValue', type: 'short', values: [-99] },
        ],
      },
      ...(
        [
          ['short', -32767],
          ['int', -2147483647],
          ['float', 9.969209968386869e36],
          ['double', 9.969209968386869e36],
        ] as const
      ).map(([type, fill]) => ({
        name: `data${type}`,
        dimensions: ['time', 'probe'],
        type,
        values: [1, 2, 3, fill, -1, 6],
        attributes: [
          { name: 'missing_value', type, values: [-1] },
          { name: 'valid_range', type, values: [Math.min(-128, fill), Math.max(6, fill)] },
        ],
      })),
    ],
  })
  if (!bytes) throw Error('No data')
  for (let dataset = 0; dataset < 4; dataset++) {
    const at = { name: 'a.nc', dataset, axes: ['axis-1', 'time'] as const, y: 1 }
    for (const x of [0, 1]) expect((await readPoint(bytes, { ...at, x })).valid).toBe(false)
    const point = await readPoint(bytes, { ...at, x: 2 })
    expect(point.value).toBe(6)
    expect(point.position[0]).not.toHaveProperty('coordinate')
  }
})

it('keeps every value of eight-bit samples without a _FillValue', async () => {
  const { bytes } = createNetCdfClassicFixture({
    version: 1,
    dimensions: [
      { name: 'y', length: 1 },
      { name: 'x', length: 3 },
    ],
    variables: ['true', 'false'].map((unsigned) => ({
      name: `gray${unsigned}`,
      dimensions: ['y', 'x'],
      type: 'byte',
      values: [-127, -1, 127],
      attributes: [{ name: '_Unsigned', type: 'char', values: unsigned }],
    })),
  })
  if (!bytes) throw Error('No data')
  for (const [dataset, values] of [
    [129, 255, 127],
    [-127, -1, 127],
  ].entries())
    for (const [x, value] of values.entries())
      expect(await readPoint(bytes, { name: 'a.nc', dataset, x, y: 0 })).toMatchObject({
        value,
        valid: true,
      })
})

it('keeps real dimension names when it gives repeated axes distinct ids', async () => {
  const { bytes } = createNetCdfClassicFixture({
    version: 1,
    dimensions: [
      { name: 'probe', length: 2 },
      { name: 'probe#0', length: 1 },
    ],
    variables: [
      {
        name: 'cov',
        dimensions: ['probe', 'probe', 'probe#0'],
        type: 'short',
        values: [1, 2, 3, 4],
      },
    ],
  })
  if (!bytes) throw Error('No data')
  const doc = await geoNetCdfReader.open({ primary: { id: 'a', source: new MemorySource(bytes) } })
  const ids = doc.pixelSpace?.datasets[0]?.descriptor.axes.map((axis) => axis.id)
  expect(new Set(ids).size).toBe(3)
  expect(ids?.[2]).toBe('probe#0')
})

// Generated with netCDF4. The enum has codes 1, 2 and fill 255. Only row zero of the short array was written.
it('reads enum fill attributes and unwritten samples in NetCDF-4', async () => {
  const data = file('flags.nc')
  const { datasets } = await inspect(data, { name: 'flags.nc' })
  for (const name of ['flag', 'missing']) {
    const dataset = datasets.findIndex((d) => d.name === name)
    const at = { dataset, name: 'flags.nc', axes: ['axis1', 'axis0'] as const, x: 1 }
    const p = await readPoint(data, { ...at, y: 1 })
    expect(p.valid, name).toBe(false)
    expect(p.position[0]).not.toHaveProperty('coordinate')
    expect((await readPoint(data, { ...at, y: 0 })).valid).toBe(name === 'flag')
  }
})

// h5py wrote a short image, a string array and six 2 by 2 arrays of short and float pairs.
it('names each HDF5 array that cannot be shown', async () => {
  const { message } = await inspect(file('records.h5'), { name: 'records.h5' })
  expect(message).toContain('/text')
  for (let i = 0; i < 6; i++) expect(message).toContain(`/compound${i} (`)
})

// netCDF4 wrote the default fill, the extra missing code 1 and the value 2 for each CDF-5 type.
it('keeps the exact CDF-5 fill even when it exceeds safe integer precision', async () => {
  const data = file('fill64.nc')
  const { datasets } = await inspect(data, { name: 'fill64.nc' })
  expect(datasets).toHaveLength(5)
  for (const [dataset, { sampleType }] of datasets.entries())
    for (const x of [0, 1, 2])
      expect((await readPoint(data, { name: 'fill64.nc', dataset, x, y: 0 })).valid).toBe(
        x === 2 || (x === 0 && sampleType === 'uint8'),
      )
})

// Made with netCDF4. The second row of each default array was never written.
// Explicit markers are ±2^60 and ±2^60 + 2. Their neighbour rounds to the same double.
it.each([0, 3])('compares 64-bit NetCDF-4 markers as integers at dataset %i', async (dataset) => {
  const data = file('wide-markers.nc')
  const options = { name: 'wide-markers.nc', axes: ['axis1', 'axis0'] as const, dataset }
  const point = (index: number, x: number, y = 0) =>
    readPoint(data, { ...options, dataset: index, x, y })
  const stats = await openImage(data, options).statistics().table()
  expect(stats.row(0)).toMatchObject({ finiteCount: 3, mean: 2 })
  expect((await point(dataset, 2, 1)).valid).toBe(false)
  for (const p of (await point(dataset, 2, 1)).position) expect(p).not.toHaveProperty('coordinate')
  for (const index of [dataset + 1, dataset + 2]) {
    expect((await point(index, 0)).valid).toBe(false)
    expect((await point(index, 1)).valid).toBe(true)
  }
  expect((await point(dataset + 2, 2)).valid).toBe(false)
  expect((await cite(data, { ...options, point: { x: 2, y: 1 } })).reason).toContain('missing')
})

it('keeps a time coordinate with its epoch in a point and its citation', async () => {
  const unit = 'days since 2000-01-01'
  const { bytes } = createNetCdfClassicFixture({
    version: 1,
    dimensions: [
      { name: 'time', length: 3 },
      { name: 'y', length: 2 },
    ],
    variables: [
      {
        name: 'time',
        dimensions: ['time'],
        type: 'short',
        values: [1, 2, 99],
        attributes: [{ name: 'units', type: 'char', values: unit }],
      },
      { name: 'data', dimensions: ['y', 'time'], type: 'short', values: [1, 2, 3, 4, 5, 6] },
    ],
  })
  if (!bytes) throw Error('missing data')
  const name = 'dates.nc'
  const dataset = (await inspect(bytes, { name })).datasets.find((d) => d.axes.length === 2)
  expect(dataset?.axes[1]?.unit).toBe(unit)
  const options = { name, axes: ['time', 'y'] as const, dataset: dataset?.index ?? 0 }
  const point = { x: 2, y: 1 }
  expect((await readPoint(bytes, { ...options, ...point })).position[0]).toMatchObject({
    coordinate: 99,
    unit,
  })
  expect((await openImage(bytes, options).pixels()).axes[0]?.unit).toBe(unit)
  expect(JSON.stringify((await cite(bytes, { ...options, point })).citations)).toContain(
    '99 days since 2000-01-01',
  )
})
