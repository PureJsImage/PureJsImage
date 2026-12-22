import type { ImageInput } from '../source.ts'
import { discover } from './discover.ts'
import { acquire, inspect as inspectSource } from './inspect.ts'
import type { PointOptions } from './native.ts'
import type { PreviewOptions } from './preview.ts'
import type { SelectionOptions } from './selection.ts'
import type { InspectionSession } from './session.ts'
import { inspectionInput, openUrlSession } from './source.ts'
import type { InspectionOptions } from './types.ts'

export { InspectionError } from './inspect.ts'
export type { ExtractResult, PointOptions, PointResult } from './native.ts'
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

export async function inspect(input: ImageInput | URL, options: InspectionOptions = {}) {
  const source = await inspectionInput(input, options)
  return inspectSource(source.input, source.options, discover)
}

export async function readPoint(input: ImageInput | URL, options: PointOptions) {
  const source = await inspectionInput(input, options)
  const native = await import('./native.ts')
  return native.readPoint(source.input, source.options)
}

export async function extract(input: ImageInput | URL, options: SelectionOptions = {}) {
  const source = await inspectionInput(input, options)
  const native = await import('./native.ts')
  return native.extract(source.input, source.options)
}

/** Create a bounded display image. For original values use readPoint or extract. */
export async function preview(input: ImageInput | URL, options: PreviewOptions = {}) {
  const source = await inspectionInput(input, options)
  const { previewWithPlatform } = await import('./preview.ts')
  const { browserPlatform } = await import('../browser-platform.ts')
  return previewWithPlatform(source.input, source.options, browserPlatform)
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

export type { InspectionSession }

/** Reuse metadata for a stable input. Call close() and reopen when any file changes. */
export async function openInspection(
  input: ImageInput | URL,
  options: InspectionOptions = {},
): Promise<InspectionSession> {
  if (input instanceof URL) return openUrlSession(input, options, openInspection)
  const { interactive } = await import('./session.ts')
  return interactive(
    await acquire(input, options, discover),
    async () => (await import('../browser-platform.ts')).browserPlatform,
    options.signal,
  )
}
