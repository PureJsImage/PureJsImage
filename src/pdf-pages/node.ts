import { FileSource, type ImageInput } from '../node-source.ts'
import { type OpenOptions, openPdfPages as open } from './index.ts'

export type { DrawnPage, DrawOptions, OpenOptions, PdfPages } from './index.ts'

/** Open a PDF from a local path, bytes, a Blob or an ImageSource. */
export async function openPdfPages(input: ImageInput, options: OpenOptions = {}) {
  return open(typeof input === 'string' ? await FileSource.open(input, options) : input, options)
}
