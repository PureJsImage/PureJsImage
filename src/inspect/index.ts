import type { ImageInput } from '../source.ts'
import { acquire } from './inspect.ts'
import type { PreviewOptions } from './preview.ts'
import { interactive } from './session.ts'
import type { InspectionOptions } from './types.ts'

export { InspectionError, inspect } from './inspect.ts'
export {
  type ExtractResult,
  extract,
  type PointOptions,
  type PointResult,
  readPoint,
} from './native.ts'
export type { DisplayPolicy, PreviewOptions, PreviewPanel, PreviewResult } from './preview.ts'
export type { SelectedIndex, Selection, SelectionOptions } from './selection.ts'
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

/** Create a bounded display image. For original values use readPoint or extract. */
export async function preview(input: ImageInput, options: PreviewOptions = {}) {
  const { previewWithPlatform } = await import('./preview.ts')
  const { browserPlatform } = await import('../browser-platform.ts')
  return previewWithPlatform(input, options, browserPlatform)
}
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

export type { InspectionSession } from './session.ts'

/** Reuse metadata for a stable input. Call close() and reopen when any file changes. */
export async function openInspection(input: ImageInput, options: InspectionOptions = {}) {
  return interactive(
    await acquire(input, options),
    async () => (await import('../browser-platform.ts')).browserPlatform,
    options.signal,
  )
}
