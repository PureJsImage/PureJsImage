import { invalidInput, limitExceeded, unsupportedOperation } from '../../errors.ts'
import { fitsStoredSample, unsignedNumber } from '../../netcdf/samples.ts'
import type { RasterSampleType } from '../../raster.ts'
import { readRasterBigIntSample, readRasterSample } from '../samples.ts'
import { type Hdf5Attribute, hdf5StringAttributeValue } from './hdf5-attributes.ts'
import { hdf5SampleType } from './hdf5-raster.ts'

export type Attributes = ReadonlyMap<string, Hdf5Attribute>

export const text = (attrs: Attributes, key: string) => {
  const attr = attrs.get(key)
  return attr && hdf5StringAttributeValue(attr)
}

// NetCDF-C writes numeric attributes as vectors, even for a single value.
const attributeValues = (attrs: Attributes, key: string, expected?: number) => {
  const attr = attrs.get(key)
  if (!attr) return undefined
  const { dataspace, data } = attr
  const datatype = attr.datatype.kind === 'enum' ? attr.datatype.base : attr.datatype
  const count = dataspace.elementCount
  if (
    dataspace.rank > 1 ||
    count < 1 ||
    (expected !== undefined && count !== expected) ||
    (datatype.kind !== 'integer' && datatype.kind !== 'float')
  ) {
    throw invalidInput(`Invalid NetCDF-4 ${key} attribute`)
  }
  if (count > 256) throw limitExceeded(`NetCDF-4 ${key} exceeds 256 values`)
  const sampleType = hdf5SampleType(datatype)
  const width = datatype.byteLength
  const bytes = datatype.byteOrder === 'little-endian' && width > 1 ? data.slice() : data
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const values: (number | bigint)[] = []
  for (let offset = 0; offset < bytes.length; offset += width) {
    if (bytes !== data) bytes.subarray(offset, offset + width).reverse()
    values.push(
      sampleType === 'int64' || sampleType === 'uint64'
        ? readRasterBigIntSample(view, offset, sampleType)
        : readRasterSample(bytes, view, offset, sampleType),
    )
  }
  return values
}

export const numbers = (attrs: Attributes, key: string, expected?: number) =>
  attributeValues(attrs, key, expected)?.map((value) => {
    if (typeof value === 'number') return value
    if (!Number.isSafeInteger(Number(value)))
      throw invalidInput(`NetCDF-4 ${key} exceeds exact numeric conversion`)
    return Number(value)
  })

export function integerMarkers(
  attrs: Attributes,
  type: 'int64' | 'uint64',
  implicit: bigint | undefined,
) {
  const fill = attributeValues(attrs, '_FillValue', 1)?.[0] ?? implicit
  const missing = attributeValues(attrs, 'missing_value') ?? []
  const markers = new Set<string>()
  for (const value of [fill, ...missing]) {
    if (value === undefined || (typeof value === 'number' && !Number.isSafeInteger(value))) continue
    const n = BigInt(value)
    if ((type === 'int64' ? BigInt.asIntN(64, n) : BigInt.asUintN(64, n)) === n)
      markers.add(String(n))
  }
  return markers.size ? { otherNoDataValues: [...markers] } : {}
}

export const scalar = (attrs: Attributes, key: string) => numbers(attrs, key, 1)?.[0]

export const packingFor = (attrs: Attributes, type: RasterSampleType, stored: RasterSampleType) => {
  // Markers and range limits use the stored type, also when `_Unsigned` changes the samples.
  const samples = (key: string, expected?: number) => {
    const values = numbers(attrs, key, expected)
    const samples = type === stored ? values : values?.map((value) => unsignedNumber(value, type))
    return samples?.every((v) => fitsStoredSample(v, type)) ? samples : undefined
  }
  const scale = scalar(attrs, 'scale_factor')
  const offset = scalar(attrs, 'add_offset')
  // A 64-bit marker is already on the stored dataset. Never unpack its samples to doubles.
  if (type === 'int64' || type === 'uint64') {
    if (
      scale !== undefined ||
      offset !== undefined ||
      attrs.has('valid_range') ||
      attrs.has('valid_min') ||
      attrs.has('valid_max')
    )
      throw unsupportedOperation('NetCDF-4 packed 64-bit integer variables require raw reads')
    return undefined
  }
  const fill = samples('_FillValue', 1)?.[0]
  const missing = samples('missing_value')
  const range = samples('valid_range', 2)
  const min = samples('valid_min', 1)?.[0]
  const max = samples('valid_max', 1)?.[0]
  if (
    scale === undefined &&
    offset === undefined &&
    fill === undefined &&
    !missing &&
    !range &&
    min === undefined &&
    max === undefined
  )
    return undefined
  if (range && (min !== undefined || max !== undefined))
    throw invalidInput('NetCDF-4 valid_range conflicts with valid_min or valid_max')
  const lower = range?.[0] ?? min
  const upper = range?.[1] ?? max
  if (
    [scale, offset, lower, upper].some((value) => value !== undefined && !Number.isFinite(value)) ||
    (lower !== undefined && upper !== undefined && lower > upper)
  ) {
    throw invalidInput('Invalid NetCDF-4 packing or validity bounds')
  }
  const mask = new Set(missing)
  if (fill !== undefined) mask.add(fill)
  return {
    scale: scale ?? 1,
    offset: offset ?? 0,
    lower: lower ?? -Infinity,
    upper: upper ?? Infinity,
    mask,
    marker: fill ?? missing?.[0],
  }
}
