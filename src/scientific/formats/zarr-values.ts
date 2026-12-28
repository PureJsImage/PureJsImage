import { invalidInput } from '../../errors.ts'
import { declaredSampleType, fitsStoredSample, unsignedNumber } from '../../netcdf/samples.ts'
import { storedUnit } from '../../netcdf/stored-unit.ts'
import type { ZarrArrayMetadata } from '../../zarr/core.ts'
import { storedMissing } from '../scalar-no-data.ts'

export const finite = (value: unknown) =>
  typeof value === 'number' && Number.isFinite(value) ? value : undefined

/** xarray writes the fill marker of a Zarr v3 array as the base64 of a little-endian float64. */
const marker = (value: unknown) => {
  if (typeof value === 'string' && /^-?\d{16,20}$/u.test(value)) return Number(value)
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
  if (type === 'int64' || type === 'uint64') {
    const exact = (v: unknown) => {
      let n: bigint
      if (typeof v === 'bigint' || (typeof v === 'string' && /^[+-]?\d{1,20}$/u.test(v)))
        n = BigInt(v)
      else {
        const number = marker(v)
        if (number === undefined || !Number.isSafeInteger(number))
          throw invalidInput('Use an exact integer for a 64-bit Zarr marker or range limit.')
        n = BigInt(number)
      }
      const stored = type === 'uint64' ? BigInt.asUintN(64, n) : BigInt.asIntN(64, n)
      if (type === dataType && n !== stored)
        throw invalidInput('The Zarr marker is outside the stored range.')
      return String(stored)
    }
    const markers = [attributes._FillValue, ...(Array.isArray(other) ? other : [other])]
      .filter((v) => v != null)
      .map(exact)
    if (format === 2 && dimensionNames && fill.kind === 'defined') {
      const view = new DataView(fill.bytes.buffer, fill.bytes.byteOffset, 8)
      markers.push(
        String(
          type === 'uint64'
            ? view.getBigUint64(0, array.endian === 'little')
            : view.getBigInt64(0, array.endian === 'little'),
        ),
      )
    }
    const [low, high] = bounds
    return {
      ...(low !== undefined || high !== undefined
        ? {
            validRange: [
              exact(low ?? (type === 'uint64' ? 0 : -(1n << 63n))),
              exact(high ?? (1n << (type === 'uint64' ? 64n : 63n)) - 1n),
            ] as const,
          }
        : {}),
      ...(markers.length ? { otherNoDataValues: [...new Set(markers)] } : {}),
    }
  }
  const codes = (Array.isArray(other) ? other : [other]).map(marker).filter((v) => v !== undefined)
  if (
    format === 2 &&
    dimensionNames &&
    fill.kind === 'defined' &&
    finite(fill.numeric) !== undefined
  )
    codes.push(Number(fill.numeric))
  const first = marker(attributes._FillValue)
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
