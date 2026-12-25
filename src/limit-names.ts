import type { InspectionLimits } from './inspect/types.ts'

// A record instead of a list, so that the typecheck fails when a limit is missing here.
const names: Readonly<Record<keyof InspectionLimits, true>> = {
  maxWorkingBytes: true,
  maxInputBytes: true,
  maxPixels: true,
  maxDecodedBytes: true,
  maxPageSteps: true,
  maxMetadataBytes: true,
  maxMetadataReads: true,
  maxExecutionBytes: true,
  maxExecutionReads: true,
  maxIdentityBytes: true,
}

/** Every name that "limits" can hold. */
export const limitNames: readonly string[] = Object.keys(names)
