import type { Area } from '../engine/types.ts'
import { ImageError, invalidInput } from '../errors.ts'
import { sourceOptions } from '../inspect/flags.ts'
import { pdfCounts } from '../inspect/pdf-hint.ts'
import type { InspectionOptions } from '../inspect/types.ts'
import type { PdfPages } from '../pdf-pages/index.ts'
import type { SizeOptions } from '../view/model-sizes.ts'
import { commandArguments, onceEach } from './arguments.ts'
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

const string = { type: 'string' } as const

/** `purejsimage text FILE`. The notes are for the error output, one line each. */
export async function pageText<File>(
  host: CommandHost<File>,
  args: readonly string[],
  signal: AbortSignal,
  /** One more note about the page, when the command line has a better command for it. */
  hint?: (page: {
    readonly pages: PdfPages
    readonly page: number
    readonly path: string
    readonly words: number
  }) => Promise<string | undefined>,
) {
  const { positionals, values, tokens } = commandArguments('text', args, {
    page: string,
    fonts: string,
    words: string,
    'hidden-words': string,
    limits: string,
    json: { type: 'boolean' },
  })
  onceEach(tokens)
  const [path, ...more] = positionals
  if (!path || more.length) throw invalidInput('Use purejsimage text paper.pdf --page 1 [--json].')
  const options = sourceOptions(values, signal, await host.limits(values.limits, signal))
  const file = await host.open(path, signal)
  const number = options.page ?? 1
  const { pdf } = await host.inspect(file, { ...options, page: number })
  const scan = pdf?.pages[0]
  const { pageWidth } = await import('../pdf-pages/detail.ts')
  const reading = await host.words(values.words, values['hidden-words'])
  const paper = await host.pages(file, options, values.fonts, reading)
  try {
    const width = scan?.scan
      ? Math.max(1, Math.round(scan.width * scan.scale))
      : pageWidth(paper, number)
    const result = await paper.text(number, { width })
    const pageCount = paper.pages.length
    if (values.json)
      return { text: JSON.stringify({ page: number, pageCount, ...result }), notes: [] }
    const notes = result.notes.map((note) =>
      note.replace(
        /^No text in this area\.[^.]*\./u,
        `Page ${number} has no stored words to print. ${host.scanHint}`,
      ),
    )
    if (options.page === undefined && pageCount > 1)
      notes.push(`This is page 1 of ${pageCount}. Use --page 2 for the next one.`)
    const more = await hint?.({
      pages: paper,
      page: number,
      path,
      words: result.lines.reduce((sum, line) => sum + line.length, 0),
    })
    if (more) notes.push(more)
    const text = result.lines
      .map((line) => line.map((word) => word[0]).join(' '))
      .join('\n')
      .replace(/[\p{Cc}&&[^\n]]/gv, '�')
    return { text, notes }
  } finally {
    paper.close()
  }
}
