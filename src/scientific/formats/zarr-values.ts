import { invalidInput } from '../../errors.ts'
import { declaredSampleType, fitsStoredSample, unsignedNumber } from '../../netcdf/samples.ts'
import { storedUnit } from '../../netcdf/stored-unit.ts'
import type { ZarrArrayMetadata } from '../../zarr/core.ts'
import { storedMissing } from '../scalar-no-data.ts'

export const finite = (value: unknown) =>
  typeof value === 'number' && Number.isFinite(value) ? value : undefined

/** xarray writes the fill marker of a Zarr v3 array as the base64 of a little-endian float64. */
const marker = (value: unknown) => {
  if (typeof value !== 'string' || !/^[A-Za-z0-9+/]{11}=$/u.test(value)) return finite(value)
  const bytes = Uint8Array.from(atob(value), (letter) => letter.charCodeAt(0))
  return finite(new DataView(bytes.buffer).getFloat64(0, true))
}

export function zarrSampleType({ dataType, attributes }: ZarrArrayMetadata) {
  const unsigned = attributes._Unsigned
  return declaredSampleType(dataType, typeof unsigned === 'string' ? unsigned : undefined)
}

/**
 * The missing value of an xarray array. In Zarr v2 the fill value of the array is that marker.
 * In Zarr v3 it is an attribute, because an unwritten chunk can hold valid samples.
 */
export function missingValues(array: ZarrArrayMetadata, format?: 2 | 3) {
  const { attributes, fill, dimensionNames, dataType } = array
  const type = zarrSampleType(array)
  const sample = (value: number) => (type === dataType ? value : unsignedNumber(value, type))
  const range = attributes.valid_range
  const bounds =
    Array.isArray(range) && range.length === 2
      ? range
      : [attributes.valid_min, attributes.valid_max]
  const limit = (value: unknown) => {
    const n = finite(value)
    if (n === undefined) return undefined
    const v = sample(n)
    return fitsStoredSample(v, type) ? v : undefined
  }
  const other = attributes.missing_value
  const codes = (Array.isArray(other) ? other : [other]).map(marker).filter((v) => v !== undefined)
  if (
    format === 2 &&
    dimensionNames &&
    fill.kind === 'defined' &&
    finite(fill.numeric) !== undefined
  )
    codes.push(Number(fill.numeric))
  const first = marker(attributes._FillValue)
  if (type === 'uint64' && type !== dataType) {
    // Negative codes lie near 2^64. Even adjacent codes can become the same double.
    const exact = (v: number) => {
      if (!Number.isSafeInteger(v))
        throw invalidInput('Use an exact integer for a 64-bit Zarr marker or range limit.')
      return String(BigInt.asUintN(64, BigInt(v)))
    }
    if (first !== undefined) codes.unshift(first)
    const low = finite(bounds[0])
    const high = finite(bounds[1])
    return {
      ...(low !== undefined || high !== undefined
        ? { validRange: [exact(low ?? 0), exact(high ?? -1)] as const }
        : {}),
      ...(codes.length ? { otherNoDataValues: codes.map(exact) } : {}),
    }
  }
  return storedMissing(
    first === undefined ? undefined : sample(first),
    codes.map(sample),
    limit(bounds[0]),
    limit(bounds[1]),
  )
}

export const packing = ({
  scale_factor: scale,
  add_offset: offset,
}: Readonly<Record<string, unknown>>) => ({
  scale: scale === undefined ? 1 : finite(scale),
  offset: offset === undefined ? 0 : finite(offset),
})

export function zarrValues({ attributes }: ZarrArrayMetadata) {
  const { scale, offset } = packing(attributes)
  // A unit without its scale would describe the counts wrongly.
  if (scale === undefined || offset === undefined) return {}
  const unit = attributes.units
  return storedUnit(typeof unit === 'string' && unit.trim() ? unit : undefined, scale, offset)
}
