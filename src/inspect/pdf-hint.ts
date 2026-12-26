import type { PdfPage } from '../readers/pdf.ts'
import { pageGrid } from '../view/page-grid.ts'

/** A word of a shell command, in quotes when it needs them. */
export const quoted = (text: string) =>
  /^[\w@%+=:,./-]+$/u.test(text) ? text : `'${text.replaceAll("'", `'\\''`)}'`

export const pdfCounts = (pages: number, figures: number) =>
  `This PDF has ${pages} page${pages === 1 ? '' : 's'} and ${figures || 'no'} figure${figures === 1 ? '' : 's'}.`

/** `file` is the name of the PDF, when it has one. */
export const pdfHint = (page: PdfPage, file = 'FILE') =>
  `For the whole page, import openPdfPages from purejsimage/pdf-pages and use await (await openPdfPages(file)).draw(${page.page}, { width: ${pageGrid(page).width} }). Or run purejsimage view ${quoted(file)} --page ${page.page}.`

export const hiddenTextHint = (page: number, file = 'FILE') =>
  `Page ${page} has invisible words, such as those that text recognition (OCR) adds to a scan. Read them with (await openPdfPages(file)).text(${page}) from purejsimage/pdf-pages, or run purejsimage text ${quoted(file)} --page ${page}.`
