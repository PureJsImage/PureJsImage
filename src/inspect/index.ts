import { isUrl } from '../host-globals.ts'
import { type DrawnPage, isDrawnPage, type PictureInput, splitPicture } from '../picture.ts'
import type { ImageInput } from '../source.ts'
import { discover } from './discover.ts'
import { acquire } from './inspect.ts'
import type { PointOptions } from './native.ts'
import { checkOptions } from './options.ts'
import type { PreviewOptions } from './preview.ts'
import type { SelectionOptions } from './selection.ts'
import type { InspectionSession } from './session.ts'
import { httpInput, inspectionInput } from './source.ts'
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

export async function inspect(
  input: PictureInput<ImageInput | URL, SelectionOptions>,
  options: Omit<SelectionOptions, 'region'> = {},
) {
  const address = splitPicture<ImageInput | URL, SelectionOptions>(input, options)
  checkOptions('inspect', address.options)
  const source = await inspectionInput(address.file, address.options)
  const { inspect: inspectSource } = await import('./address.ts')
  const { operations } = await import('./operations.ts')
  return inspectSource(source.input, source.options, discover, operations)
}

export async function readPoint(
  input: PictureInput<ImageInput | URL, SelectionOptions>,
  options: PointOptions,
) {
  const address = splitPicture<ImageInput | URL, PointOptions & SelectionOptions>(input, options)
  checkOptions('readPoint', address.options)
  const source = await inspectionInput(address.file, address.options)
  const native = await import('./native.ts')
  return native.readPoint(source.input, source.options)
}

export async function extract(
  input: PictureInput<ImageInput | URL, SelectionOptions>,
  options: SelectionOptions = {},
) {
  const address = splitPicture<ImageInput | URL, SelectionOptions>(input, options)
  checkOptions('extract', address.options)
  const source = await inspectionInput(address.file, address.options)
  const native = await import('./native.ts')
  return native.extract(source.input, source.options)
}

/** Create a bounded display image. For original values use readPoint or extract. */
export async function preview(
  input: PictureInput<DrawnPage | ImageInput | URL, SelectionOptions>,
  options: PreviewOptions = {},
) {
  const address = splitPicture<DrawnPage | ImageInput | URL, PreviewOptions & SelectionOptions>(
    input,
    options,
  )
  checkOptions('preview', address.options)
  const source = isDrawnPage(address.file)
    ? { input: address.file, options: address.options }
    : await inspectionInput(address.file, address.options)
  const { previewWithPlatform } = await import('./preview.ts')
  const { browserPlatform } = await import('../browser-platform.ts')
  return previewWithPlatform(source.input, source.options, browserPlatform)
}
export type {
  Inventory,
  InventoryEntry,
  InventoryMember,
  ScanOptions,
  SkippedInput,
} from './collection.ts'
export { selectInput, thumbnailSelection } from './selected.ts'

export const scan: typeof import('./collection.ts').scan = async (files, options) =>
  (await import('./collection.ts')).scan(files, options)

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
  const { interactive } = await import('./session.ts')
  return interactive(
    await acquire(input, options, discover),
    async () => (await import('../browser-platform.ts')).browserPlatform,
    options,
  )
}
