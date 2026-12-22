import { readFileSync } from 'node:fs'
import { createScientificPathContext } from '../../src/scientific/node.ts'
import type { ScientificOpenContext } from '../../src/scientific/reader.ts'
import { chartBytes } from '../helpers/bsb.ts'
import { bilBytes, centerLabel, ehdrSamples } from '../helpers/ehdr.ts'
import { demLabel, demBytes as ersBytes } from '../helpers/ers.ts'
import { irisFixture } from '../helpers/iris.ts'
import { lanBytes } from '../helpers/lan.ts'
import { lcpBytes } from '../helpers/lcp.ts'
import { createNetCdfClassicFixture } from '../helpers/netcdf-classic-fixture.ts'
import { codes, grcBytes, grdBytes, indices } from '../helpers/northwood.ts'
import { pciBytes } from '../helpers/pcidsk.ts'
import { directions, pcrasterBytes } from '../helpers/pcraster.ts'
import { rmfBytes } from '../helpers/rmf.ts'
import { terrainExamples } from '../helpers/terrain-grids.ts'
import { demBytes } from '../helpers/usgsdem.ts'
import { zarrV3ArrayMetadata } from '../helpers/zarr-metadata-fixtures.ts'
import { envi, photo, resources, single } from './format-inputs.ts'

const text = (s: string) => new TextEncoder().encode(s)
const path = (name: string) => () => createScientificPathContext(`tests/fixtures/${name}`)

function netcdf() {
  const { bytes } = createNetCdfClassicFixture({
    version: 1,
    dimensions: [
      { name: 'lat', length: 2 },
      { name: 'lon', length: 3 },
    ],
    variables: [
      {
        name: 'lat',
        dimensions: ['lat'],
        type: 'float',
        attributes: [{ name: 'units', type: 'char', values: 'degrees_north' }],
        values: [50, 49],
      },
      {
        name: 'lon',
        dimensions: ['lon'],
        type: 'float',
        attributes: [{ name: 'units', type: 'char', values: 'degrees_east' }],
        values: [10, 12, 14],
      },
      {
        name: 'temp',
        dimensions: ['lat', 'lon'],
        type: 'short',
        attributes: [{ name: 'units', type: 'char', values: 'K' }],
        values: [1, 2, 3, 4, 5, 6],
      },
    ],
  })
  if (!bytes) throw Error('Missing NetCDF payload')
  return single('temperature.nc', bytes)
}

function geozarr() {
  const example: unknown = JSON.parse(
    readFileSync('tests/fixtures/geozarr-conventions/spatial-proj-v0.1.json', 'utf8'),
  )
  if (
    !example ||
    typeof example !== 'object' ||
    !('attributes' in example) ||
    !example.attributes ||
    typeof example.attributes !== 'object'
  )
    throw Error('Missing convention attributes')
  return resources([
    {
      name: 'zarr.json',
      bytes: zarrV3ArrayMetadata({
        shape: [2, 3],
        chunkShape: [2, 3],
        dimensionNames: ['Y', 'X'],
        attributes: {
          ...example.attributes,
          'spatial:bbox': [10, 16, 16, 20],
          'spatial:transform': [2, 0, 10, 0, -2, 20],
        },
      }),
    },
    { name: 'c/0/0', bytes: Uint8Array.of(1, 2, 3, 4, 5, 6) },
  ])
}

function hgt() {
  // Smallest standard one-degree SRTM tile. No on-disk file.
  const data = new Uint8Array(1201 * 1201 * 2)
  data.set([255, 133, 128, 0])
  return single('N00E000.hgt', data)
}

export interface MissingPixel {
  x: number
  y: number
  marker: number
  maximum: number
}

interface GeoInput {
  missing?: MissingPixel
  input: () => ScientificOpenContext | Promise<ScientificOpenContext>
  pixels: readonly number[]
  datasetId?: string
  x?: number
  y?: number
}

const terrain: Record<string, GeoInput> = {}
for (const { id, bytes, name, expected } of terrainExamples) {
  terrain[id] ??= { input: () => single(name, bytes), x: 1, pixels: expected.slice(0, 2) }
}

// Values are the builder's first band. The checked-in grids have independent GDAL
// windows in geo-hfa, geo-bag, geo-nitf and the generation formulas in docs/geo-optical.md.
export const geoInputs: Readonly<Record<string, GeoInput>> = {
  ...terrain,
  geotiff: { input: path('cog/classic-deflate-rgb-nodata.tif'), pixels: [3, 20] },
  geozarr: { input: geozarr, pixels: [1, 2] },
  'world-file': {
    input: async () =>
      resources([
        { name: 'test.png', bytes: await photo('png') },
        { name: 'test.pgw', bytes: text('2\n0\n0\n-3\n100\n200') },
      ]),
    x: 7,
    pixels: [0, 255],
  },
  envi: { input: envi, pixels: [1, 3] },
  'esri-ascii-grid': {
    input: () =>
      single(
        'grid.asc',
        text(
          'ncols 3\nnrows 2\nxllcorner 10\nyllcorner 20\ncellsize 2\nNODATA_value -9999\n1 2 3\n4 5 6\n',
        ),
      ),
    pixels: [1, 2],
  },
  'srtm-hgt': { input: hgt, pixels: [-123, -32768] },
  netcdf: { input: netcdf, pixels: [1, 2] },
  netcdf4: {
    input: path('scientific-containers/rectilinear.nc'),
    datasetId: 'temp',
    pixels: [-9, -8],
  },
  rmf: {
    input: () =>
      single(
        'map.rsw',
        rmfBytes(
          32,
          3,
          2,
          [Uint8Array.from({ length: 24 }, (_, i) => 1 + Math.floor(i / 4))],
          0,
          true,
          true,
        ),
      ),
    pixels: [1, 2],
  },
  hfa: { input: path('geo/synthetic-hfa-uint8.img'), x: 30, y: 30, pixels: [8, 8, 9] },
  bag: {
    missing: { x: 2, y: 1, marker: 1e6, maximum: 0 },
    input: path('geo/synthetic-grid.bag'),
    x: 1,
    y: 1,
    pixels: [-11.5, 1e6],
  },
  nitf: { input: path('geo/synthetic-NC.ntf'), x: 14, y: 2, pixels: [18, 19] },
  pcidsk: { input: () => single('grid.pix', pciBytes('BAND')), pixels: [1, 8] },
  bsb: { input: () => single('grid.kap', chartBytes('conic')), x: 295, pixels: [0, 1] },
  ehdr: {
    input: () =>
      resources([
        { name: 'tile.bil', bytes: bilBytes(true) },
        { name: 'tile.hdr', bytes: text(centerLabel) },
      ]),
    pixels: ehdrSamples.slice(0, 2),
  },
  ers: {
    input: () =>
      resources([
        { name: 'scene.ers', bytes: text(demLabel) },
        { name: 'scene', bytes: ersBytes() },
      ]),
    pixels: [-9999, -1.25],
  },
  lan: { input: () => single('grid.lan', lanBytes(false, true, 1)), pixels: [0, 5] },
  pcraster: {
    input: () => single('grid.map', pcrasterBytes(true)),
    pixels: directions.slice(0, 2),
  },
  lcp: { input: () => single('grid.lcp', lcpBytes(5)), pixels: [-32768, -9999] },
  'nwt-grc': { input: () => single('grid.grc', grcBytes()), pixels: indices.slice(0, 2) },
  'nwt-grd': {
    input: () => single('grid.grd', grdBytes()),
    datasetId: 'codes',
    pixels: codes.slice(0, 2),
  },
  iris: { input: () => single('grid.raw', irisFixture()), x: 15, y: 4, pixels: [94.5, 95] },
  usgsdem: { input: () => single('grid.dem', demBytes()), pixels: [7, -32767] },
  sentinel2: { input: path('optical/MTD_MSIL2A.xml'), datasetId: 'B02', pixels: [0, 1237] },
  landsat: {
    input: path('optical/LC08_L2SP_044034_20250304_20250308_02_T1_MTL.txt'),
    datasetId: 'SR_B4',
    pixels: [0, 2437],
  },
}
