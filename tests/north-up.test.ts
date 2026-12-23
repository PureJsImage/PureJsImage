import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { openImage } from '../src/blocks/index.ts'
import { pngCodec } from '../src/codec-entries/png.ts'
import { createImageLibrary } from '../src/index.ts'
import { extract, inspect, type PreviewResult, preview, readPoint } from '../src/inspect/index.ts'
import { createNetCdfClassicFixture } from './helpers/netcdf-classic-fixture.ts'
import { tiledGeoTiff } from './helpers/stac-cog.ts'

const fixtures = 'tests/fixtures/scientific-containers/'
const images = createImageLibrary([pngCodec])

/** One byte per picture row: the first channel of its first pixel. */
async function firstColumn(bytes: Uint8Array) {
  const picture = await (await images.open(bytes)).toRaw()
  return Array.from({ length: picture.height }, (_, y) => picture.data[y * picture.stride])
}
const flipped = ({ display }: PreviewResult) =>
  display && display.method !== 'image' && display.flipY === true

/** Three rows. The stored rows hold 0, 100 and 255. */
function grid(latitudes: readonly number[]) {
  const text = (name: string, values: string) => ({ name, type: 'char' as const, values })
  const { bytes } = createNetCdfClassicFixture({
    version: 1,
    dimensions: [
      { name: 'lat', length: 3 },
      { name: 'lon', length: 2 },
    ],
    variables: [
      {
        name: 'lat',
        dimensions: ['lat'],
        type: 'float',
        attributes: [text('units', 'degrees_north')],
        values: latitudes,
      },
      {
        name: 'lon',
        dimensions: ['lon'],
        type: 'float',
        attributes: [text('units', 'degrees_east')],
        values: [10, 11],
      },
      {
        name: 'height',
        dimensions: ['lat', 'lon'],
        type: 'short',
        values: [0, 1, 100, 101, 255, 254],
      },
    ],
  })
  if (!bytes) throw new Error('Expected a small file')
  return bytes
}
const range = [0, 255] as const

describe('maps are drawn north up', () => {
  it('draws the last row at the top when latitudes increase, and keeps reads in file order', async () => {
    const south = grid([50, 51, 52])
    const inspection = await inspect(south)
    const [dataset] = inspection.datasets
    expect(dataset?.plane).toEqual(['axis-1', 'axis-0'])
    expect(dataset?.axes.map(({ direction }) => direction)).toEqual(['north', 'east'])

    const picture = await preview(south, { range })
    expect(await firstColumn(picture.bytes)).toEqual([255, 100, 0])
    expect(flipped(picture)).toBe(true)
    // Regions and points count rows in the file: row 0 is the southern row.
    const region = await preview(south, { range, region: { x: 0, y: 0, width: 2, height: 2 } })
    expect(await firstColumn(region.bytes)).toEqual([100, 0])
    expect(await readPoint(south, { x: 0, y: 2 })).toMatchObject({
      value: 255,
      position: [
        { index: 0, coordinate: 10 },
        { index: 2, coordinate: 52 },
      ],
    })
    const { npy } = await extract(south, {})
    expect([0, 2, 4, 6, 8, 10].map((at) => npy.at(at - 12))).toEqual([0, 1, 100, 101, 255, 254])

    const north = await preview(grid([52, 51, 50]), { range })
    expect(await firstColumn(north.bytes)).toEqual([0, 100, 255])
    expect(flipped(north)).toBe(false)
  })

  it('writes and shows blocks north up, and computes in file order', async () => {
    const south = await openImage(grid([50, 51, 52]))
    expect(await firstColumn((await south.file()).bytes)).toEqual([255, 100, 0])
    expect([...(await south.pixels()).data]).toEqual([0, 1, 100, 101, 255, 254])
    const look = await south.look()
    expect(look.panels[0]?.caption).toBe('0 open: 2 x 3, north at the top')
    const sheet = await (await images.open(look.bytes)).toRaw()
    const { x = 0, y = 0, height = 1 } = look.panels[0]?.area ?? {}
    const red = (row: number) => sheet.data[(row * sheet.width + x) * 3] ?? 0
    expect(red(y)).toBeGreaterThan(red(y + height - 1))
  })

  it('flips a color map whose transform counts upwards', async () => {
    const color = (dy: number) =>
      tiledGeoTiff({
        width: 16,
        height: 3,
        tile: 16,
        bits: 8,
        channels: 3,
        transform: [10, 0, 500000, 0, dy, 4000000],
        epsg: 32610,
        sample: (_, y, channel) => y * 40 + channel,
      })
    const south = await preview(color(10), { reader: 'purejsimage/geo/geotiff' })
    expect([await firstColumn(south.bytes), flipped(south)]).toEqual([[80, 40, 0], true])
    const north = await preview(color(-10), { reader: 'purejsimage/geo/geotiff' })
    expect([await firstColumn(north.bytes), flipped(north)]).toEqual([[0, 40, 80], false])
  })

  it('reads NetCDF-4 and GRIB coordinates and suggests a command that works', async () => {
    const netcdf4 = new File([readFileSync(`${fixtures}rectilinear.nc`)], 'rectilinear.nc')
    const { datasets } = await inspect(netcdf4)
    // Projected northings increase. Latitudes of the second grid decrease.
    expect(datasets[0]).toMatchObject({
      width: 3,
      height: 2,
      axes: [
        { unit: 'm', direction: 'north', coordinates: { origin: 3750150, step: 60 } },
        { unit: 'm', direction: 'east', coordinates: { origin: 440750, step: 60 } },
      ],
    })
    expect(flipped(await preview(netcdf4, { dataset: 0 }))).toBe(true)
    expect(datasets[3]?.axes[1]?.coordinates).toMatchObject({ origin: 4, step: -1 })
    expect(flipped(await preview(netcdf4, { dataset: 3, at: { axis0: 0 } }))).toBe(false)

    const weather = readFileSync(`${fixtures}weather.grib2`)
    const forecast = await inspect(weather)
    expect(forecast.next).not.toContain('--at')
    expect(forecast.datasets[0]).toMatchObject({ width: 5, height: 3 })
    expect((await preview(weather)).width).toBe(5)
  })
})
