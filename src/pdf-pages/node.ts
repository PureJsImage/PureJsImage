import { FileSource, type ImageInput } from '../node-source.ts'
import { type OpenOptions as Options, openPdfPages as open } from './index.ts'
import { systemFonts } from './system-fonts.ts'

export type { DrawnPage, DrawOptions, PdfPages } from './index.ts'

export interface OpenOptions extends Omit<Options, 'fonts'> {
  /** Font files by name, or `system` for the fonts of this computer, when the PDF omits one. */
  readonly fonts?: Options['fonts'] | 'system'
}

/** Open a PDF from a local path, bytes, a Blob or an ImageSource. */
export async function openPdfPages(input: ImageInput, { fonts, ...rest }: OpenOptions = {}) {
  const options = { ...rest, ...(fonts && { fonts: fonts === 'system' ? systemFonts() : fonts }) }
  return open(typeof input === 'string' ? await FileSource.open(input, options) : input, options)
}

export type {
  Doubt,
  PageToRead,
  ReadWord,
  ReadWords,
  TextFailure,
  TextOptions,
  TextPage,
  TextResult,
} from './index.ts'
export type { TextInputs } from './text-files.ts'

/** Read folders, paths or browser files. Each answer holds one page or one error. */
export async function* readText(
  files: import('./text-files.ts').TextInputs,
  options: import('./read-many.ts').TextOptions = {},
) {
  const { textFiles } = await import('./text-files.ts')
  const { readMany } = await import('./read-many.ts')
  yield* readMany(textFiles(files, options), options, {
    short: typeof files === 'string' || (Array.isArray(files) && files.length === 1),
  })
}
