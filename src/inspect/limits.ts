import { resolveMeasurementLimits } from '../analysis/measurements/source.ts'
import { recordValue } from '../scientific/dataset.ts'

/** The real Ti Velox acquisition needs more than the measurement CLI's metadata default. */
export function inspectionLimits(value: unknown) {
  const fields = value === undefined ? {} : recordValue(value, 'Inspection limits')
  return resolveMeasurementLimits({ maxMetadataBytes: 32 * 1024 * 1024, ...fields })
}

export function fitsDisplayPlane(
  width: number,
  height: number,
  pixelBytes: number,
  maxBytes: number,
) {
  const pixels = width * height
  return (
    Number.isSafeInteger(pixels) &&
    pixels <= 4194304 &&
    Math.max(4, pixelBytes) * pixels + height * 4 <= maxBytes
  )
}
