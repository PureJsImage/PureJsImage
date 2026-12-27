import type { Area } from '../engine/types.ts'
import { ImageError } from '../errors.ts'
import { pdfCounts } from '../inspect/pdf-hint.ts'
import type { InspectionOptions } from '../inspect/types.ts'
import type { SizeOptions } from '../view/model-sizes.ts'
import type { CommandHost } from './host.ts'

/** Keep scans at their native size, and leave figure selection to the existing reader. */
export async function drawnPage<File>(
  host: CommandHost<File>,
  file: File,
  options: InspectionOptions,
  fonts?: string,
  view?: { zoom: Area | undefined; size: SizeOptions },
  width?: number,
) {
  const { page: number, limits, signal, reader } = options
  if (options.dataset !== undefined || (number === undefined && !host.isPdf(file))) return
  const { pdf, datasetCount } = await host.inspect(file, {
    ...(number !== undefined && { page: number }),
    ...(limits && { limits }),
    ...(signal && { signal }),
    ...(reader && { reader }),
  })
  const page = pdf?.pages[0]
  if (!page) return
  if (number === undefined && pdf.pageCount !== 1)
    throw new ImageError(
      datasetCount ? 'CHOOSE_DATASET' : 'UNSUPPORTED_OPERATION',
      `${pdfCounts(pdf.pageCount, datasetCount)} Choose any page with "page" starting at 1${datasetCount ? ' or a figure with "dataset" starting at 0' : ''}.`,
    )
  if (page.scan) return
  const paper = await host.pages(file, options, fonts)
  try {
    const { drawDetail, pageWidth } = await import('../pdf-pages/detail.ts')
    const detail = view?.zoom && (await drawDetail(paper, page.page, view.zoom, view.size))
    const drawn =
      detail?.drawn ??
      (await paper.draw(page.page, { width: width ?? pageWidth(paper, page.page) }))
    return { drawn, detail, number: page.page }
  } finally {
    paper.close()
  }
}

export { pageText } from './text.ts'
