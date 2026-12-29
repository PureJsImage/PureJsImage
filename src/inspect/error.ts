import { ImageError } from '../errors.ts'
import type { Inspection } from './types.ts'

/** A file that cannot be opened. `inspection` says what was found. */
export class InspectionError extends ImageError {
  readonly inspection: Inspection
  constructor(inspection: Inspection) {
    super(
      inspection.status === 'limit-exceeded'
        ? 'LIMIT_EXCEEDED'
        : inspection.status === 'unsupported'
          ? 'UNSUPPORTED_FORMAT'
          : 'INVALID_INPUT',
      inspection.message ?? 'Cannot open the selected input',
      inspection,
    )
    this.name = 'InspectionError'
    this.inspection = inspection
  }
}
