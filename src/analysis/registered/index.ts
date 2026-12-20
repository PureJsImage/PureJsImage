/** Optional cross-instrument analysis. No filesystem, display or inference dependencies. */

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
export type { DetectorMask, RegionLimits } from './region.ts'
export { planRegisteredRegion } from './region.ts'
export { landmarkSensitivity } from './sensitivity.ts'
export type { PatchPrediction, PredictionTile, StitchOptions } from './stitch.ts'
export { collectPredictions, ownedPatchPoint, stitchPredictions } from './stitch.ts'
