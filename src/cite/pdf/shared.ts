import { loadStep } from '../../blocks/kernels.ts'
import { ImageError, unsupportedOperation } from '../../errors.ts'
import { givenFormats } from '../../inspect/given-formats.ts'
import type { PdfPages } from '../../pdf-pages/index.ts'
import { type PictureInput, splitPicture } from '../../picture.ts'
import { pdfReader } from '../../readers/pdf.ts'
import type { ImageInput } from '../../source.ts'
import type { Readings } from '../check-places.ts'
import { drawSheets, planFor, type SheetOptions } from '../check-sheets.ts'
import { citeUsing } from '../cite.ts'
import { type Host, openFile } from '../host.ts'
import { reopenUsing } from '../open.ts'
import type { TablesOptions } from '../table-types.ts'
import { noPdf, readTablesWith } from '../tables.ts'
import type { Citation, CiteOptions, PictureOptions } from '../types.ts'
import { otherFile } from './only.ts'

// A PDF can contain a figure. Keep the reader and the steps for measurements on its pixels.
export const pdfFormats = { formats: givenFormats([], [pdfReader]), steps: loadStep }

const unsupported = (): never => {
  throw unsupportedOperation(
    'For spectral measurements, pass the scientific file to purejsimage/cite.',
  )
}
const readers = { ratios: unsupported, measurements: unsupported }

async function openPdf(host: Host, options: PictureOptions) {
  const file = await openFile(host, options)
  if (!file.pdf) throw otherFile()
  return file
}

export function pdfCitations<Input extends ImageInput | string | URL>(host: (file: Input) => Host) {
  return {
    async cite(input: PictureInput<Input, CiteOptions>, options: CiteOptions = {}) {
      const address = splitPicture<Input, CiteOptions>(input, options)
      return citeUsing(host(address.file), address.options, openPdf, readers)
    },
    async openCitation(
      citation: Citation | string,
      { file, ...options }: PictureOptions & { readonly file: Input },
    ) {
      return reopenUsing(citation, host(file), options, openPdf, readers)
    },
    async readTables(file: Input | PdfPages, options: TablesOptions = {}) {
      try {
        return await readTablesWith(file, host, options)
      } catch (error) {
        if (error instanceof ImageError && error.message === noPdf) throw otherFile()
        throw error
      }
    },
    async checkSheets(
      file: Input | ((name: string) => Input),
      result: Readings,
      options: SheetOptions = {},
    ) {
      return drawSheets(await planFor(file, host, result, options), options)
    },
  }
}
