import { invalidInput, limitExceeded, unsupportedOperation } from '../../errors.ts'
import { fitsStoredSample, unsignedNumber } from '../../netcdf/samples.ts'
import type { RasterSampleType } from '../../raster.ts'
import { readRasterSample } from '../samples.ts'
import { type Hdf5Attribute, hdf5StringAttributeValue } from './hdf5-attributes.ts'
import { hdf5SampleType } from './hdf5-raster.ts'

export type Attributes = ReadonlyMap<string, Hdf5Attribute>

export const text = (attrs: Attributes, key: string) => {
  const attr = attrs.get(key)
  return attr && hdf5StringAttributeValue(attr)
}

// NetCDF-C writes numeric attributes as vectors, even for a single value.
export const numbers = (attrs: Attributes, key: string, expected?: number) => {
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
  const values: number[] = []
  for (let offset = 0; offset < bytes.length; offset += width) {
    if (bytes !== data) bytes.subarray(offset, offset + width).reverse()
    values.push(readRasterSample(bytes, view, offset, sampleType))
  }
  return values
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
  if (type === 'uint64' || type === 'int64')
    throw unsupportedOperation('NetCDF-4 packed 64-bit integer variables require raw reads')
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
