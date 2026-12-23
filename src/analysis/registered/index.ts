/** Optional cross-instrument analysis. No filesystem, display or inference dependencies. */

export {
  maxZipBytes as maxMeasurementZipBytes,
  readZip as readMeasurementZip,
  storeZip as writeMeasurementZip,
} from '../measurements/archive.ts'
export {
  createRegisteredBundle,
  isRegisteredMeasurement,
  openRegisteredBundle,
  type RegisteredVerificationOptions,
  verifyRegisteredMeasurement,
} from './bundle.ts'
export type {
  CountLimits,
  CountRecipe,
  CountRunOptions,
  CountSamples,
  CountTarget,
  CountWindow,
} from './counts.ts'
export { planRegisteredSpectrum } from './counts.ts'
export type { Landmark, LandmarkFit } from './fit.ts'
export { fitRegistration } from './fit.ts'
export type {
  AffineMatrix,
  CoordinateFrame,
  PlaneBinding,
  Registration,
  RegistrationEvidence,
} from './frame.ts'
export {
  calibratedRegistration,
  composeRegistration,
  coordinateFrame,
  identityRegistration,
  inspectRegistration,
  inverseAffine,
  mapPoint,
  physicalAxes,
  registerFrames,
  reverseRegistration,
  thenAffine,
} from './frame.ts'
export type { PatchGeometry, PatchLimits, PatchPlan, PatchRequest } from './patch-plan.ts'
export { planPatches } from './patch-plan.ts'
export type { ImagePatch, PatchData } from './patch-read.ts'
export { readPatches } from './patch-read.ts'
export type { RegisteredPlan } from './plan.ts'
export type { DetectorMask, RegionLimits } from './region.ts'
export { planRegisteredRegion } from './region.ts'
export type { Alignment, PatchExample, RegisteredRequest } from './request.ts'
export { parseRegisteredRequest } from './request.ts'
export type { RegisteredArrays } from './result.ts'
export { landmarkSensitivity } from './sensitivity.ts'
export type {
  RegisteredInput,
  RegisteredOptions,
  RegisteredResult,
  RegisteredRunOptions,
  RegisteredSession,
} from './session.ts'
export { openRegisteredMeasurement } from './session.ts'
export type { PatchPrediction, PredictionTile, StitchOptions } from './stitch.ts'
export { collectPredictions, ownedPatchPoint, stitchPredictions } from './stitch.ts'
