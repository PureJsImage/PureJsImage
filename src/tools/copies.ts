import { findCopiesWith, type Index, type Options } from '../copies/browser-input.ts'
import type { CopyReport } from '../copies/types.ts'
import type { ImageInput } from '../source.ts'
import { copiesParts } from './copies-parts.ts'
import { platformOf, type ToolsOptions, withParts } from './formats.ts'

type Files = Parameters<typeof findCopiesWith>[1]
type Report<Kept> = Promise<CopyReport<ImageInput> & { index: Kept }>

/** `findCopies` with only these codecs and readers. */
export function createFindCopies(formats: ToolsOptions = {}) {
  const platform = platformOf(formats, 'createFindCopies')
  function findCopies(files: Files, options?: Options & { index?: Uint8Array }): Report<Uint8Array>
  function findCopies(files: Files, options: Options & { index: File }): Report<File>
  function findCopies(
    files: Files,
    options: Options & { index: FileSystemFileHandle },
  ): Report<FileSystemFileHandle>
  function findCopies(files: Files, options?: Options): Report<Index> {
    return findCopiesWith(platform, files, options)
  }
  return withParts(findCopies, copiesParts)
}
