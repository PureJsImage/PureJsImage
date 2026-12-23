import { createHash } from 'node:crypto'
import { zlibDeflate } from '../../src/compression/deflate.ts'
import type { Area, Samples, SampleType, Tile } from '../../src/engine/types.ts'
import { nodeRuntime } from '../../src/node-runtime.ts'
import type { WrittenImage } from '../../src/programs/writer.ts'
import type { ImageRuntime } from '../../src/runtime.ts'
import { Uint8ArraySink } from '../../src/sink.ts'
import { mapEntries } from '../../src/writers/entries.ts'
import {
  createEntryWriter,
  createSampleWriter,
  type SampleFormat,
  type WriterOptions,
  writeTiles,
} from '../../src/writers/index.ts'
import { allocate } from '../../src/writers/tiles.ts'

/** Compressed bytes that do not depend on the version of zlib. */
export const fixedRuntime: ImageRuntime = {
  ...nodeRuntime,
  deflate: async (data) => zlibDeflate(data),
}

export interface WriterCase {
  readonly name: string
  readonly format: SampleFormat | 'ome-zarr'
  readonly image: WrittenImage
  readonly options: Omit<WriterOptions, 'runtime'>
}

const pixels = { space: 'pixels', x: 0, y: 0, stepX: 1, stepY: 1 }
const base = {
  width: 1,
  height: 1,
  channels: 1,
  type: 'uint8',
  kind: 'values',
  place: pixels,
} as const

const sinusoidal =
  'PROJCS["MODIS Sinusoidal",GEOGCS["Custom",DATUM["Not_specified",SPHEROID["Sphere",6371007.181,0]],PRIMEM["Greenwich",0],UNIT["degree",0.0174532925199433]],PROJECTION["Sinusoidal"],PARAMETER["longitude_of_center",0],PARAMETER["false_easting",0],PARAMETER["false_northing",0],UNIT["metre",1]]'
const compound =
  'COMPD_CS["NAD83 + NAVD88 height",GEOGCS["NAD83",DATUM["North_American_Datum_1983",SPHEROID["GRS 1980",6378137,298.257222101,AUTHORITY["EPSG","7019"]],AUTHORITY["EPSG","6269"]],PRIMEM["Greenwich",0,AUTHORITY["EPSG","8901"]],UNIT["degree",0.0174532925199433,AUTHORITY["EPSG","9122"]],AUTHORITY["EPSG","4269"]],VERT_CS["NAVD88 height",VERT_DATUM["North American Vertical Datum 1988",2005],UNIT["metre",1],AUTHORITY["EPSG","5703"]],AUTHORITY["EPSG","5498"]]'

/** WKT 2, for the Moon. */
const moon =
  'GEOGCRS["unknown",DATUM["unknown",ELLIPSOID["unknown",1737400,0,LENGTHUNIT["metre",1,ID["EPSG",9001]]]],PRIMEM["Reference meridian",0,ANGLEUNIT["degree",0.0174532925199433,ID["EPSG",9122]]],CS[ellipsoidal,2],AXIS["longitude",east,ORDER[1],ANGLEUNIT["degree",0.0174532925199433,ID["EPSG",9122]]],AXIS["latitude",north,ORDER[2],ANGLEUNIT["degree",0.0174532925199433,ID["EPSG",9122]]]]'

const utm = { space: 'EPSG:32633', x: 399960, y: 5300040, stepX: 30, stepY: -30 }
const micrometers = { space: 'µm', x: 0, y: 0, stepX: 0.181, stepY: 0.25 }

export const cases: readonly WriterCase[] = [
  ...(['uint8', 'int8', 'uint16', 'int32', 'uint64', 'int64', 'float64'] as const).map(
    (type): WriterCase => ({
      name: `tiff-${type}`,
      format: 'tiff',
      image: { ...base, width: 37, height: 21, type },
      options: { tile: 16 },
    }),
  ),
  {
    name: 'tiff-rgb',
    format: 'tiff',
    image: { ...base, width: 50, height: 33, channels: 3, kind: 'color' },
    options: { tile: 32 },
  },
  {
    name: 'tiff-rgba16',
    format: 'tiff',
    image: { ...base, width: 33, height: 50, channels: 4, kind: 'color', type: 'uint16' },
    options: { tile: 32 },
  },
  {
    name: 'tiff-two-values',
    format: 'tiff',
    image: { ...base, width: 19, height: 18, channels: 2, type: 'float32' },
    options: { tile: 16 },
  },
  {
    name: 'tiff-utm-missing',
    format: 'tiff',
    image: {
      ...base,
      width: 101,
      height: 67,
      type: 'int16',
      place: utm,
      missing: [-9999],
      coordinateSystem: { epsg: 32633 },
      description: 'Heights in Österreich <1 & 2>',
    },
    options: { tile: 32 },
  },
  {
    name: 'tiff-degrees-row',
    format: 'tiff',
    image: {
      ...base,
      width: 80,
      type: 'float32',
      place: { space: 'EPSG:4326', x: -180, y: 90, stepX: 0.1, stepY: -0.1 },
      missing: [Number.NaN],
    },
    options: { tile: 32 },
  },
  {
    name: 'tiff-wkt-column',
    format: 'tiff',
    image: {
      ...base,
      height: 45,
      type: 'uint32',
      place: {
        space: 'MODIS Sinusoidal',
        x: -1.5,
        y: 2.25e6,
        stepX: 231.65635826,
        stepY: -231.65635826,
      },
      coordinateSystem: { wkt: sinusoidal },
    },
    options: { tile: 32 },
  },
  {
    name: 'tiff-wkt2-moon',
    format: 'tiff',
    image: {
      ...base,
      width: 24,
      height: 12,
      type: 'int16',
      place: { space: 'Moon', x: -180, y: 90, stepX: 15, stepY: -15 },
      coordinateSystem: { wkt: moon },
    },
    options: { tile: 16 },
  },
  {
    name: 'tiff-heights-south-up',
    format: 'tiff',
    image: {
      ...base,
      width: 20,
      height: 20,
      type: 'float32',
      place: { space: 'NAD83 + NAVD88 height', x: -100, y: 30, stepX: 0.01, stepY: 0.01 },
      coordinateSystem: { wkt: compound },
      missing: [-3.4028234663852886e38],
    },
    options: { tile: 16 },
  },
  {
    name: 'tiff-micrometers',
    format: 'tiff',
    image: { ...base, width: 40, height: 10, type: 'uint16', place: micrometers },
    options: { tile: 16 },
  },
  {
    name: 'tiff-plain',
    format: 'tiff',
    image: { ...base, width: 40, height: 40, channels: 2, type: 'float64' },
    options: { tile: 32, compression: 'none' },
  },
  {
    name: 'tiff-pages',
    format: 'tiff',
    image: { ...base, width: 20, height: 9, type: 'uint16', axes: [{ name: 'time', length: 5 }] },
    options: { tile: 16 },
  },
  {
    name: 'cog-utm-missing',
    format: 'cog',
    image: {
      ...base,
      width: 301,
      height: 187,
      type: 'int16',
      place: utm,
      missing: [-9999],
      coordinateSystem: { epsg: 32633 },
    },
    options: { tile: 32 },
  },
  {
    name: 'cog-float-missing',
    format: 'cog',
    image: { ...base, width: 97, height: 130, type: 'float32', place: utm, missing: [Number.NaN] },
    options: { tile: 32 },
  },
  {
    name: 'cog-zero-missing',
    format: 'cog',
    image: { ...base, width: 70, height: 50, type: 'uint8', place: utm, missing: [0] },
    options: { tile: 16 },
  },
  {
    name: 'cog-rgba',
    format: 'cog',
    image: { ...base, width: 75, height: 60, channels: 4, kind: 'color', place: utm },
    options: { tile: 16 },
  },
  {
    name: 'cog-labels',
    format: 'cog',
    image: { ...base, width: 75, height: 60, type: 'uint32', kind: 'labels', place: utm },
    options: { tile: 16 },
  },
  {
    name: 'cog-row',
    format: 'cog',
    image: { ...base, width: 200, type: 'float64', place: utm },
    options: { tile: 16 },
  },
  {
    name: 'cog-column',
    format: 'cog',
    image: { ...base, height: 200, type: 'uint16', place: utm },
    options: { tile: 16 },
  },
  {
    name: 'cog-small',
    format: 'cog',
    image: { ...base, width: 9, height: 7, type: 'int64', place: utm },
    options: { tile: 16 },
  },
  {
    name: 'ome-tiff-tcz',
    format: 'ome-tiff',
    image: {
      ...base,
      width: 35,
      height: 23,
      type: 'uint16',
      place: micrometers,
      description: 'Zellen, 20 µm & "größer"',
      axes: [
        { name: 't', length: 2, step: 1.5, unit: 's' },
        { name: 'c', length: 2, labels: ['DAPI', 'α-Tubulin'] },
        { name: 'z', length: 3, step: 0.5, unit: 'um' },
      ],
    },
    options: { tile: 16 },
  },
  {
    name: 'ome-tiff-zc',
    format: 'ome-tiff',
    image: {
      ...base,
      width: 18,
      height: 5,
      type: 'float32',
      pixelSize: { x: 65, y: 65, unit: 'nm' },
      missing: [Number.NaN],
      axes: [
        { name: 'z', length: 3 },
        { name: 'c', length: 2 },
      ],
    },
    options: { tile: 16 },
  },
  {
    name: 'ome-tiff-rgb',
    format: 'ome-tiff',
    image: { ...base, width: 18, height: 40, channels: 3, kind: 'color' },
    options: { tile: 32 },
  },
  {
    name: 'ome-zarr-tcz',
    format: 'ome-zarr',
    image: {
      ...base,
      width: 71,
      height: 45,
      type: 'uint16',
      place: { ...micrometers, x: 100, y: -50 },
      axes: [
        { name: 't', length: 2, step: 1.5, unit: 's' },
        { name: 'c', length: 2, labels: ['DAPI', 'α-Tubulin'] },
        { name: 'z', length: 3, step: 0.5, start: 2, unit: 'um' },
      ],
    },
    options: { tile: 32 },
  },
  {
    name: 'ome-zarr-zc',
    format: 'ome-zarr',
    image: {
      ...base,
      width: 40,
      height: 33,
      type: 'float32',
      missing: [-1],
      axes: [
        { name: 'z', length: 3 },
        { name: 'c', length: 2 },
      ],
    },
    options: { tile: 32 },
  },
  {
    name: 'ome-zarr-rgb',
    format: 'ome-zarr',
    image: { ...base, width: 33, height: 65, channels: 3, kind: 'color' },
    options: { tile: 32 },
  },
  {
    name: 'ome-zarr-ct-pixels',
    format: 'ome-zarr',
    image: {
      ...base,
      width: 21,
      height: 18,
      channels: 2,
      type: 'float32',
      missing: [Number.NaN],
      axes: [
        { name: 'c', length: 2, labels: ['real', 'imaginary'] },
        { name: 't', length: 2 },
      ],
    },
    options: { tile: 16 },
  },
  {
    name: 'ome-zarr-labels',
    format: 'ome-zarr',
    image: { ...base, width: 50, height: 1, type: 'uint32', kind: 'labels' },
    options: { tile: 16 },
  },
  {
    name: 'npy-stack',
    format: 'npy',
    image: {
      ...base,
      width: 35,
      height: 18,
      channels: 3,
      type: 'float32',
      axes: [
        { name: 'z', length: 2 },
        { name: 'c', length: 2 },
      ],
    },
    options: { tile: 16 },
  },
  ...(['uint8', 'int16', 'uint64', 'float64'] as const).map(
    (type): WriterCase => ({
      name: `npy-${type}`,
      format: 'npy',
      image: { ...base, width: 17, height: 33, type },
      options: { tile: 16 },
    }),
  ),
]

const lowest: Readonly<Partial<Record<SampleType, number>>> = { int8: -128, int16: -32768 }
const spread: Readonly<Partial<Record<SampleType, number>>> = {
  uint8: 256,
  int8: 256,
  uint16: 65536,
  int16: 65536,
}

/** All samples of a case, plane after plane: a slope, noise and holes of missing samples. */
export function samplesOf({
  width,
  height,
  channels,
  type,
  kind,
  axes = [],
  missing = [],
}: WrittenImage) {
  const planes = axes.reduce((count, axis) => count * axis.length, 1)
  const data = allocate(type, planes * width * height * channels)
  const [marker] = missing
  const low = lowest[type] ?? (type.startsWith('u') ? 0 : -500_000)
  const range = spread[type] ?? 1_000_000
  let seed = 17
  for (let i = 0; i < data.length; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    const pixel = Math.floor(i / channels)
    const x = pixel % width
    const y = Math.floor(pixel / width) % height
    const hole = marker !== undefined && ((x >> 3) + (y >> 2)) % 3 === 0 && seed % 8 > 0
    let value = hole
      ? marker
      : kind === 'labels'
        ? (x >> 2) * 1000 + (y >> 2)
        : low + ((((x + 2 * y) * range) / 700 + (seed / 2 ** 32) * (range / 9)) % range)
    // Every fourth pixel is transparent.
    if (kind === 'color' && channels === 4 && i % 4 === 3 && seed % 4 === 0) value = 0
    if (!type.startsWith('float') && !Number.isNaN(value)) value = Math.floor(value)
    if (data instanceof BigInt64Array || data instanceof BigUint64Array) data[i] = BigInt(value)
    else data[i] = value
  }
  return data
}

/** Tiles as an engine gives them: views of a larger array, with a stride. */
export const reader =
  ({ width, height, channels }: WrittenImage, data: Samples) =>
  ({ x, y, width: w, height: h }: Area, plane: number): Tile => {
    const stride = width * channels
    const start = (plane * height + y) * stride + x * channels
    const end = start + (h - 1) * stride + w * channels
    return { x, y, width: w, height: h, channels, stride, data: data.subarray(start, end) }
  }

/** The files of one case. An output that is one file has an empty name. */
export async function writeCase(
  { format, image, options }: WriterCase,
  runtime = fixedRuntime,
): Promise<Map<string, Uint8Array>> {
  const read = reader(image, samplesOf(image))
  if (format === 'ome-zarr') {
    const entries = mapEntries()
    await writeTiles(
      await createEntryWriter(format, entries, image, { ...options, runtime }),
      image,
      read,
    )
    return entries.files
  }
  const sink = new Uint8ArraySink()
  await writeTiles(
    await createSampleWriter(format, sink, image, { ...options, runtime }),
    image,
    read,
  )
  return new Map([['', sink.toUint8Array()]])
}

export function digest(files: ReadonlyMap<string, Uint8Array>) {
  const hash = createHash('sha256')
  for (const name of [...files.keys()].sort())
    hash.update(`${name}\n`).update(files.get(name) ?? '')
  return hash.digest('hex')
}
