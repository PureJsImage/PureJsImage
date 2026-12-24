import { stat } from 'node:fs/promises'
import type { Area } from '../engine/types.ts'
import { ImageError, invalidInput } from '../errors.ts'
import { commandInput, inspectionOptions } from '../inspect/cli.ts'
import { inspect } from '../inspect/node.ts'
import { pdfCounts, quoted } from '../inspect/pdf-hint.ts'
import { inspectionInput } from '../inspect/source.ts'
import type { InspectionOptions } from '../inspect/types.ts'
import type { SizeOptions } from '../view/model-sizes.ts'
import { commandArguments, onceEach } from './arguments.ts'

/** The fonts of the computer stand in for those that a PDF omits, after the folder of the caller. */
async function fontsFor(choice?: string) {
  if (choice === 'none') return {}
  if (choice !== undefined && !(await stat(choice).catch(() => undefined))?.isDirectory())
    throw invalidInput('Give --fonts a folder with font files, or "none".')
  const { systemFonts } = await import('../pdf-pages/system-fonts.ts')
  return { fonts: systemFonts(choice) }
}

async function document(
  input: string | URL,
  { limits, signal }: InspectionOptions,
  fonts?: string,
) {
  const { openPdfPages } = await import('../pdf-pages/node.ts')
  const file =
    input instanceof URL
      ? (await inspectionInput(input, { ...(signal && { signal }) })).input
      : input
  return openPdfPages(file, {
    ...(limits && { limits }),
    ...(signal && { signal }),
    ...(await fontsFor(fonts)),
  })
}

/** Keep scans at their native size, and leave figure selection to the existing reader. */
export async function commandPage(
  input: string | URL,
  options: InspectionOptions,
  fonts?: string,
  view?: { zoom: Area | undefined; size: SizeOptions },
  width?: number,
) {
  if (
    options.dataset !== undefined ||
    (options.page === undefined &&
      !/\.pdf$/iu.test(typeof input === 'string' ? input : input.pathname))
  )
    return
  const { page: number, limits, signal, reader } = options
  const { pdf, datasetCount } = await inspect(input, {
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
  const paper = await document(input, options, fonts)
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

/** `locate` takes no flags for a page or a figure, so tell how to save one. */
export function savedFirst(error: unknown, args: readonly string[]) {
  if (!(error instanceof ImageError)) return error
  const [facts] = /^(?:This PDF has|Page \d+ (?:has|is)) [^.]+\./u.exec(error.message) ?? []
  if (!facts) return error
  const files = args.filter((arg) => /\.pdf$/iu.test(arg))
  const file = files.length === 1 ? quoted(files[0] ?? '') : 'FILE'
  return new ImageError(
    error.code,
    `${facts} locate takes one picture and has no flags for a page or a figure. Save the one you want with purejsimage convert ${file} NEW.png and --page N or --dataset N, and use NEW.png here. To search every scan and figure of the PDF files in a folder, use purejsimage copies FOLDER --of PICTURE.`,
  )
}

const string = { type: 'string' } as const
export async function textCommand(args: string[], signal: AbortSignal) {
  const { positionals, values, tokens } = commandArguments('text', args, {
    page: string,
    fonts: string,
    limits: string,
    json: { type: 'boolean' },
  })
  onceEach(tokens)
  const [file, ...more] = positionals
  if (!file || more.length) throw invalidInput('Use purejsimage text paper.pdf --page 1 [--json].')
  const input = commandInput(file)
  const options = await inspectionOptions(values, signal)
  const number = options.page ?? 1
  const { pdf } = await inspect(input, { ...options, page: number })
  const scan = pdf?.pages[0]
  const { pageWidth } = await import('../pdf-pages/detail.ts')
  const paper = await document(input, options, values.fonts)
  try {
    const width = scan?.scan
      ? Math.max(1, Math.round(scan.width * scan.scale))
      : pageWidth(paper, number)
    const result = await paper.text(number, { width })
    const pageCount = paper.pages.length
    if (values.json) return JSON.stringify({ page: number, pageCount, ...result })
    const notes = result.notes.map((note) =>
      note.replace('No text in this area.', `Page ${number} has no stored words to print.`),
    )
    if (options.page === undefined && pageCount > 1)
      notes.push(`This is page 1 of ${pageCount}. Use --page 2 for the next one.`)
    for (const note of notes) process.stderr.write(`${JSON.stringify(note)}\n`)
    return result.lines
      .map((line) => line.map((word) => word[0]).join(' '))
      .join('\n')
      .replace(/[\p{Cc}&&[^\n]]/gv, '�')
  } finally {
    paper.close()
  }
}
