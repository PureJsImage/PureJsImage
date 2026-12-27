import type { RasterSampleType } from '../raster.ts'

const unsignedTypes: Partial<Record<RasterSampleType, RasterSampleType>> = {
  int8: 'uint8',
  int16: 'uint16',
  int32: 'uint32',
  int64: 'uint64',
}

/**
 * NetCDF writers store unsigned samples in signed types and add `_Unsigned = "true"`.
 * Returns the type that the same bytes hold.
 */
export const declaredSampleType = (
  stored: RasterSampleType,
  unsigned: string | undefined,
): RasterSampleType =>
  (unsigned?.trim().toLowerCase() === 'true' ? unsignedTypes[stored] : undefined) ?? stored

/** Read a fill marker or range limit of the signed type as a number of `unsigned`. */
export const unsignedNumber = (value: number, unsigned: RasterSampleType) =>
  value < 0 && Number.isInteger(value) ? value + 2 ** Number(unsigned.slice(4)) : value

/**
 * The library writes these numbers where a program stored nothing. Readers treat them as missing
 * unless the variable sets its own _FillValue. A missing_value adds another marker.
 * Eight-bit types have no such number, because white in a picture is 255.
 */
export const defaultFill: Partial<Record<RasterSampleType, number>> = {
  int16: -32767,
  uint16: 65535,
  int32: -2147483647,
  uint32: 4294967295,
  float32: 9.969209968386869e36,
  float64: 9.969209968386869e36,
}

/** Python netCDF4 ignores a validity attribute that cannot be cast to the stored type. */
export function fitsStoredSample(value: number, type: RasterSampleType) {
  if (type === 'float64' || Number.isNaN(value)) return true
  if (type === 'float32') return Math.fround(value) === value
  const unsigned = type.startsWith('u')
  const limit = 2 ** (Number(type.replace(/^u?int/u, '')) - (unsigned ? 0 : 1))
  return Number.isInteger(value) && value >= (unsigned ? 0 : -limit) && value < limit
}
