import type { ImageInput } from '../node-source.ts'
import { acquire, inspect as inspectSource } from './inspect.ts'
import { extract as extractSource, type PointOptions, readPoint as pointSource } from './native.ts'
import { localInput } from './node-input.ts'
import type { PreviewOptions } from './preview.ts'
import type { SelectionOptions } from './selection.ts'
import { interactive } from './session.ts'
import type { InspectionOptions } from './types.ts'

export { InspectionError } from './inspect.ts'
export type {
  InspectedAxis,
  InspectedDataset,
  Inspection,
  InspectionCode,
  InspectionLimits,
  InspectionOptions,
  InspectionStatus,
  NamedInput,
} from './types.ts'

/** Inspect a local file or Zarr root with exact sibling resolution. */
export async function inspect(input: ImageInput, options: InspectionOptions = {}) {
  const local = await localInput(input, options)
  return inspectSource(local.input, local.options)
}

export type { ExtractResult, PointOptions, PointResult } from './native.ts'
export type { SelectedIndex, Selection, SelectionOptions } from './selection.ts'

export async function readPoint(input: ImageInput, options: PointOptions) {
  const local = await localInput(input, options)
  return pointSource(local.input, local.options)
}

export async function extract(input: ImageInput, options: SelectionOptions = {}) {
  const local = await localInput(input, options)
  return extractSource(local.input, local.options)
}

export type { DisplayPolicy, PreviewOptions, PreviewPanel, PreviewResult } from './preview.ts'
export async function preview(input: ImageInput, options: PreviewOptions = {}) {
  const local = await localInput(input, options)
  const { previewWithPlatform } = await import('./preview.ts')
  const { nodePlatform } = await import('../node-platform.ts')
  return previewWithPlatform(local.input, local.options, nodePlatform)
}
export type { BatchOptions } from './batch.ts'
export {
  type Inventory,
  type InventoryEntry,
  type InventoryMember,
  type ScanOptions,
  type SkippedInput,
  scan,
  selectInput,
  thumbnailSelection,
} from './collection.ts'
export { scanDirectory } from './directory.ts'
export async function scanToFile(directory: string, options: import('./batch.ts').BatchOptions) {
  return (await import('./batch.ts')).scanToFile(directory, options)
}

export type { InspectionSession } from './session.ts'

/** Reuse metadata for a stable input. Call close() and reopen when any file changes. */
export async function openInspection(input: ImageInput, options: InspectionOptions = {}) {
  const local = await localInput(input, options)
  return interactive(
    await acquire(local.input, local.options),
    async () => (await import('../node-platform.ts')).nodePlatform,
    options.signal,
  )
}
