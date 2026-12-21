import type { ImageInput } from '../node-source.ts'
import { inspect as inspectSource } from './inspect.ts'
import { localInput } from './node-input.ts'
import type { InspectionOptions } from './types.ts'

export { InspectionError } from './inspect.ts'
export type {
  InspectedAxis,
  InspectedDataset,
  Inspection,
  InspectionCode,
  InspectionOptions,
  InspectionStatus,
  NamedInput,
} from './types.ts'

/** Inspect a local file or Zarr root with exact sibling resolution. */
export async function inspect(input: ImageInput, options: InspectionOptions = {}) {
  const local = await localInput(input, options)
  return inspectSource(local.input, local.options)
}
