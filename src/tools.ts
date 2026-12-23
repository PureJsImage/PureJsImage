import type { Opening } from './blocks/chain.ts'
import { createEntry, type OpenOptions, type RunOptions } from './blocks/entry.ts'
import * as host from './blocks/host.ts'
import { loadStep } from './blocks/kernels.ts'
import * as source from './inspect/source.ts'
import type { DrawnPage, PictureInput } from './picture.ts'
import type { Program } from './programs/types.ts'
import type { ImageInput } from './source.ts'
import { convertWith } from './tools/convert.ts'
import { platformOf, type ToolsOptions, withParts } from './tools/formats.ts'
import { parts } from './tools-parts.ts'
import * as disk from './view/browser-disk.ts'

export * from './blocks/public.ts'
export * from './convert/public.ts'
export type { Options as CopiesOptions } from './copies/browser.ts'
export type { CopyReport } from './copies/types.ts'
export type { FileReader } from './inspect/given-formats.ts'
export type { Inspection } from './inspect/types.ts'
export type { Location as LocatedPicture, Result as LocateResult } from './locate/match.ts'
export { createConvert } from './tools/convert.ts'
export { createFindCopies } from './tools/copies.ts'
export type { ToolsOptions } from './tools/formats.ts'
export { createInspect } from './tools/inspect.ts'
export { createLocate } from './tools/locate.ts'
export { createOpenView } from './tools/view.ts'
export type { OpenView, OpenViewOptions } from './view/open-view.ts'
export { directoryEntries as folderSink } from './writers/directory.ts'

/**
 * `openImage`, `run` and `convert` with only these codecs and readers. Use it for an app that must
 * be one file. The short imports load every other part when a file needs it.
 */
export function createTools(formats: ToolsOptions = {}) {
  const given = platformOf(formats, 'createTools', loadStep)
  const platform = async () => given
  const blocks = createEntry<ImageInput>(
    async (input, options) => source.inspectionInput(input, options),
    platform,
    async () => host,
    async () => disk.browserDisk(),
  )
  const openImage: (
    input: PictureInput<DrawnPage | ImageInput | URL>,
    options?: OpenOptions,
  ) => Opening = blocks.openImage
  const run: (
    input: ImageInput | URL,
    program: Program,
    options?: RunOptions<ImageInput | URL>,
  ) => Opening = blocks.run
  return withParts({ openImage, run, convert: convertWith(platform) }, parts)
}
