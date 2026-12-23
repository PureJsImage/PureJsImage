import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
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
