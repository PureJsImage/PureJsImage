import { invalidInput } from '../errors.ts'
import { isUrl } from '../host-globals.ts'
import type { ImageInput } from '../node-source.ts'
import { type DrawnPage, isDrawnPage, type PictureInput, splitPicture } from '../picture.ts'
import { scan as scanFiles } from './collection.ts'
import { discover } from './discover.ts'
import { acquire } from './inspect.ts'
import type { PointOptions } from './native.ts'
import { isPathInput, localInput } from './node-input.ts'
import { checkOptions } from './options.ts'
import type { PreviewOptions } from './preview.ts'
import type { SelectionOptions } from './selection.ts'
import type { InspectionSession } from './session.ts'
import { httpInput } from './source.ts'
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

/** Inspect an HTTP(S) URL or a local file or Zarr root. Only local paths resolve siblings. */
export async function inspect(
  input: PictureInput<ImageInput | URL, SelectionOptions>,
  options: Omit<SelectionOptions, 'region'> = {},
) {
  const address = splitPicture<ImageInput | URL, SelectionOptions>(input, options)
  checkOptions('inspect', address.options)
  const local = await localInput(address.file, address.options)
  const { inspect: inspectSource } = await import('./address.ts')
  const { operations } = await import('./operations.ts')
  return inspectSource(local.input, local.options, discover, operations)
}

export type { ExtractResult, PointOptions, PointResult } from './native.ts'
export type { SelectedIndex, Selection, SelectionOptions } from './selection.ts'

export async function readPoint(
  input: PictureInput<ImageInput | URL, SelectionOptions>,
  options: PointOptions,
) {
  const address = splitPicture<ImageInput | URL, PointOptions & SelectionOptions>(input, options)
  checkOptions('readPoint', address.options)
  const local = await localInput(address.file, address.options)
  const native = await import('./native.ts')
  return native.readPoint(local.input, local.options)
}

export async function extract(
  input: PictureInput<ImageInput | URL, SelectionOptions>,
  options: SelectionOptions = {},
) {
  const address = splitPicture<ImageInput | URL, SelectionOptions>(input, options)
  checkOptions('extract', address.options)
  const local = await localInput(address.file, address.options)
  const native = await import('./native.ts')
  return native.extract(local.input, local.options)
}

export type { DisplayPolicy, PreviewOptions, PreviewPanel, PreviewResult } from './preview.ts'
export async function preview(
  input: PictureInput<DrawnPage | ImageInput | URL, SelectionOptions>,
  options: PreviewOptions = {},
) {
  const address = splitPicture<DrawnPage | ImageInput | URL, PreviewOptions & SelectionOptions>(
    input,
    options,
  )
  checkOptions('preview', address.options)
  const local = isDrawnPage(address.file)
    ? { input: address.file, options: address.options }
    : await localInput(address.file, address.options)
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
  selectInput,
  thumbnailSelection,
} from './collection.ts'
export const scan: typeof scanFiles = async (files, options) => {
  if (Array.isArray(files) && files.some(isPathInput))
    throw invalidInput('Pass File objects or named bytes to scan. For a folder use scanDirectory.')
  return scanFiles(files, options)
}
export { scanDirectory } from './directory.ts'
export async function scanToFile(directory: string, options: import('./batch.ts').BatchOptions) {
  return (await import('./batch.ts')).scanToFile(directory, options)
}

export type { InspectionSession }

/** Reuse metadata for a stable input. Call close() and reopen when any file changes. */
export async function openInspection(
  input: ImageInput | URL,
  options: InspectionOptions = {},
): Promise<InspectionSession> {
  checkOptions('openInspection', options)
  if (isUrl(input)) {
    const remote = await httpInput(input, options)
    return (await import('./session.ts')).openUrlSession(remote, openInspection)
  }
  const local = await localInput(input, options)
  const { interactive } = await import('./session.ts')
  return interactive(
    await acquire(local.input, local.options, discover),
    async () => (await import('../node-platform.ts')).nodePlatform,
    local.options,
  )
}
