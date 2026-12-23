import { storedUnit } from '../../netcdf/stored-unit.ts'
import type { ZarrArrayMetadata } from '../../zarr/core.ts'

export const finite = (value: unknown) =>
  typeof value === 'number' && Number.isFinite(value) ? value : undefined

/** xarray writes the fill marker of a Zarr v3 array as the base64 of a little-endian float64. */
const marker = (value: unknown) => {
  if (typeof value !== 'string' || !/^[A-Za-z0-9+/]{11}=$/u.test(value)) return finite(value)
  const bytes = Uint8Array.from(atob(value), (letter) => letter.charCodeAt(0))
  return finite(new DataView(bytes.buffer).getFloat64(0, true))
}

/**
 * The missing value of an xarray array. In Zarr v2 the fill value of the array is that marker.
 * In Zarr v3 it is an attribute, because an unwritten chunk can hold valid samples.
 */
export const missingValue = (
  { attributes, fill, dimensionNames }: ZarrArrayMetadata,
  format?: 2 | 3,
) =>
  marker(attributes._FillValue) ??
  marker(attributes.missing_value) ??
  (format === 2 && dimensionNames && fill.kind === 'defined' ? finite(fill.numeric) : undefined)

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
