import { resolveMeasurementLimits } from '../analysis/measurements/source.ts'
import { recordValue } from '../scientific/dataset.ts'

/** The real Ti Velox acquisition needs more than the measurement CLI's metadata default. */
export function inspectionLimits(value: unknown) {
  const fields = value === undefined ? {} : recordValue(value, 'Inspection limits')
  return resolveMeasurementLimits({ maxMetadataBytes: 32 * 1024 * 1024, ...fields })
}
