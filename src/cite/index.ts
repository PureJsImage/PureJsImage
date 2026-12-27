import type { PdfPages } from '../pdf-pages/index.ts'
import { type PictureInput, splitPicture } from '../picture.ts'
import type { ImageInput } from '../source.ts'
import { browserInput } from '../view/browser-input.ts'
import { citeWith } from './cite.ts'
import type { TableNameOptions, TableNames } from './folder-names.ts'
import type { TablesAnswer, TablesOptions } from './table-types.ts'
import type {
  Citation,
  CiteAnswer,
  CiteOptions,
  PictureOptions,
  ReopenedCitation,
} from './types.ts'

export { checkCitation } from './check.ts'
export type { TableNameOptions, TableNames } from './folder-names.ts'
export type * from './table-types.ts'
export type * from './types.ts'

export interface OpenCitationOptions extends PictureOptions {
  /** The file to look into: a File, bytes or a URL. */
  readonly file: ImageInput | URL
}

/** Find a value in a PDF, or name a part of any picture, and get a citation that opens again. */
export async function cite(
  input: PictureInput<ImageInput | URL, CiteOptions>,
  options: CiteOptions = {},
): Promise<CiteAnswer> {
  const address = splitPicture<ImageInput | URL, CiteOptions>(input, options)
  return citeWith(browserInput(address.file), address.options)
}

/** Look at the place of a citation again, and tell whether it still shows the same. */
export async function openCitation(
  citation: Citation | string,
  { file, ...options }: OpenCitationOptions,
): Promise<ReopenedCitation> {
  const { reopenWith } = await import('./open.ts')
  return reopenWith(citation, browserInput(file), options)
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
  return readTablesWith(file, browserInput, options)
}

/** Find row names and headings in the PDF files of a selection. */
export async function findTableNames(
  files: ArrayLike<File>,
  options: TableNameOptions = {},
): Promise<TableNames> {
  return (await import('./folder-names.ts')).inSelection(files, browserInput, options)
}

/** PNG sheets of the places to check in the text or tables. For several text files pass a lookup by name. */
export async function checkSheets(
  file: ImageInput | URL | ((name: string) => ImageInput | URL),
  result: import('./check-places.ts').Readings,
  options: import('./check-sheets.ts').SheetOptions = {},
) {
  return (await import('./check-sheets.ts')).sheetsFor(file, browserInput, result, options)
}
