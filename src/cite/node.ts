import type { ImageInput } from '../node-source.ts'
import type { PdfPages } from '../pdf-pages/index.ts'
import { type PictureInput, splitPicture } from '../picture.ts'
import { nodeInput } from '../view/node.ts'
import { citeWith } from './cite.ts'
import { reopenWith } from './open.ts'
import type { TablesAnswer, TablesOptions } from './table-types.ts'
import type {
  Citation,
  CiteAnswer,
  CiteOptions,
  PictureOptions,
  ReopenedCitation,
} from './types.ts'

export { checkCitation } from './check.ts'
export type * from './table-types.ts'
export type * from './types.ts'

export interface OpenCitationOptions extends PictureOptions {
  /** The file to look into: a path, a URL, a File or bytes. */
  readonly file: ImageInput | URL
}

/** Find a value in a PDF, or name a part of any picture, and get a citation that opens again. */
export async function cite(
  input: PictureInput<ImageInput | URL, CiteOptions>,
  options: CiteOptions = {},
): Promise<CiteAnswer> {
  const address = splitPicture<ImageInput | URL, CiteOptions>(input, options)
  return citeWith(nodeInput(address.file), address.options)
}

/** Look at the place of a citation again, and tell whether it still shows the same. */
export async function openCitation(
  citation: Citation | string,
  { file, ...options }: OpenCitationOptions,
): Promise<ReopenedCitation> {
  return reopenWith(citation, nodeInput(file), options)
}

/**
 * Read all tables of a PDF. Every value has the names of its row and its column, its place and its
 * doubts. A PDF from `openPdfPages` is not read again.
 */
export async function readTables(
  file: ImageInput | URL | PdfPages,
  options: TablesOptions = {},
): Promise<TablesAnswer> {
  const { readTablesWith } = await import('./tables.ts')
  return readTablesWith(file, nodeInput, options)
}
