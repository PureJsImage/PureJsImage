import type { MeasurementFiles } from '../../../../src/analysis/measurements/index.ts'
import type {
  CoordinateFrame,
  landmarkSensitivity,
  RegisteredArrays,
  RegisteredPlan,
  RegisteredSession,
} from '../../../../src/analysis/registered/index.ts'
import type { registeredSummary } from '../../../../src/analysis/registered/result.ts'

export type Inspection = RegisteredSession['inspection']
export type Pair = Inspection['pairs'][number]
export type Point = { x: number; y: number }
export interface Plane extends Point {
  width: number
  height: number
  channels: number
  values: Float64Array
  frame: CoordinateFrame
}
export type Acquisition = {
  inspection: Inspection
  image?: Plane
  detector?: Plane
  aggregate?: Float64Array
  pair?: Pair
}
export type Preview = Pick<
  Awaited<ReturnType<RegisteredSession['preview']>>,
  'job' | 'work' | 'execution'
> & {
  summary: ReturnType<typeof registeredSummary>
  arrays: Omit<RegisteredArrays, 'samples'>
}
export type Sensitivity = Awaited<ReturnType<typeof landmarkSensitivity>>
export type PairCommand =
  | { action: 'open'; files: File[]; iprDigest?: string; maxIdentityBytes?: number }
  | { action: 'select'; pairId: string }
  | { action: 'focus' }
  | { action: 'measure'; request: unknown }
  | { action: 'sensitivity'; index: number; tolerance: number }
  | { action: 'restore'; file: File }
  | { action: 'save'; embed: boolean }
  | { action: 'cancel' }
  | { action: 'close' }
export type PairReply = { id: number } & (
  | { action: 'progress'; label: string; percent?: number }
  | { action: 'opened'; data: Acquisition }
  | { action: 'focused'; data: Acquisition }
  | { action: 'measured'; data: Preview }
  | { action: 'sensitivity'; data: Sensitivity }
  | { action: 'restored'; data: Acquisition; request: RegisteredPlan['request']; embed?: boolean }
  | { action: 'saved'; files: MeasurementFiles; zip: Blob; job: RegisteredPlan }
  | { action: 'error'; message: string }
)
