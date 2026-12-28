import { throwIfAborted } from '../abort.ts'
import { ImageError, type ImageErrorCode, invalidInput } from '../errors.ts'
import { checkHost } from '../host-globals.ts'
import { inspectionLimits, maxPages } from '../inspect/limits.ts'
import { namedInput, sourceFor } from '../inspect/source.ts'
import type { NamedInput } from '../inspect/types.ts'
import { File as PdfFile } from '../readers/pdf/file.ts'
import { pageSize, readPages } from '../readers/pdf/pages.ts'
import { type ImageInput, readExactly } from '../source.ts'
import { pageWidth } from './detail.ts'
import { type Doubt, doubtsOf } from './doubts.ts'
import { type OpenOptions, openPdfPages, type PdfPages } from './index.ts'
import type { Gray } from './marks.ts'
import { openedBytes } from './opened.ts'
import { batchText } from './paint-order.ts'
import { pictureNote, unreadNote } from './picture-cover.ts'
import type { TextOfPage } from './text.ts'
import { lookAtPicture } from './unread.ts'

export interface TextOptions extends OpenOptions {
  /** Pages from 1. Pass 'all' to go past page 20 of a single PDF. */
  readonly pages?: string
}
export interface TextPage extends TextOfPage {
  readonly file: string
  readonly page: number
  readonly pageCount: number
  readonly doubts: readonly Doubt[]
}
export interface TextFailure {
  readonly file: string
  readonly page?: number
  readonly error: string
  readonly code?: ImageErrorCode
}
export type TextResult = TextPage | TextFailure
export interface TextFile {
  name: string
  folder?: boolean
  open(): Promise<ImageInput>
}

export function selection(pages: string | undefined) {
  if (pages === undefined || pages === 'all') return
  const bad = () => invalidInput('Choose pages from 1 in order, such as 2-9, 3,5 or all.')
  if (typeof pages !== 'string' || pages.length > 100000) throw bad()
  const list: number[] = []
  for (const part of pages.split(',')) {
    const match = /^([1-9]\d*)(?:-([1-9]\d*))?$/u.exec(part)
    if (!match) throw bad()
    const a = Number(match[1]),
      b = Number(match[2] ?? match[1])
    if (a <= (list.at(-1) ?? 0) || b < a || b > maxPages) throw bad()
    for (let i = a; i <= b; i++) list.push(i)
  }
  return list
}

export interface Batch {
  /** Only the CLI may overlap calls to its external program. */
  jobs?: number
  /** Keep the input for a page until its marks have been read. */
  sources?: WeakMap<TextPage, TextFile>
  short?: boolean
  remaining?: (file: string, pages: string) => string
  hint?: (pdf: PdfPages, page: number, result: TextOfPage) => void
}

async function scanWidths(pages: PdfPages, signal?: AbortSignal) {
  const bytes = openedBytes.get(pages)
  if (!bytes) return []
  try {
    const file = new PdfFile(bytes, signal)
    return (await readPages(file, await file.open())).pages.map((p) =>
      p.scan ? pageSize(p).width : 0,
    )
  } catch {
    throwIfAborted(signal)
    return []
  }
}

async function pdfDocument(input: ImageInput, options: TextOptions, batch: Batch) {
  const { words, hiddenWords, ...rest } = options
  // With custom limits a drawing can have a warning of its own. Keep that warning.
  const settings = { ...rest, [batchText]: true }
  const pdf = await openPdfPages(input, settings)
  let scans: number[] | undefined
  return {
    pageCount: pdf.pages.length,
    close: pdf.close,
    async prepare(page: number) {
      const points = pdf.pages[page - 1]
      if (!points) throw invalidInput('Choose a page inside this PDF.')
      let width = pageWidth(pdf, page)
      let result = await pdf.text(page, { width })
      const hidden = result.notes.some((note) => note.includes('Invisible text'))
      if (!result.lines.length || hidden) {
        scans ??= await scanWidths(pdf, options.signal)
        const native = scans[page - 1]
        if (native && native !== width) {
          width = native
          result = await pdf.text(page, { width })
        }
        if (words && (!result.lines.length || hiddenWords)) {
          const { prepareScan, textOf } = await import('./picture-words.ts')
          const scan = await prepareScan(pdf, page, words, options.signal)
          if (scan)
            return {
              gray: scan.gray,
              answer: scan.answer.then((read) => textOf(read, points, { width }, result, true)),
            }
          result = { ...result, blank: true }
        }
      }
      const look = await lookAtPicture(pdf, page, result, options.signal)
      if (look?.unread && words) {
        const { prepareScan, textOf } = await import('./picture-words.ts')
        const scan = await prepareScan(pdf, page, words, options.signal)
        if (scan) {
          const found = result
          return {
            gray: scan.gray,
            answer: scan.answer.then((read) => textOf(read, points, { width }, found, true, true)),
          }
        }
      }
      if (look) {
        const notes = result.notes.filter((note) => note !== pictureNote)
        result = look.unread
          ? { ...result, notes: [unreadNote, ...notes], unreadPicture: true }
          : { ...result, notes }
      }
      const doubts = await doubtsOf(
        result,
        page,
        pdf,
        options.signal,
        undefined,
        !!scans?.[page - 1],
        look,
      )
      if (result.lines.length) batch.hint?.(pdf, page, result)
      return { answer: Promise.resolve(result), doubts }
    },
  }
}

interface Document {
  pageCount: number
  close?(): void
  prepare(page: number): Promise<{ answer: Promise<TextOfPage>; doubts?: Doubt[]; gray?: Gray }>
}

async function documentOf(file: TextFile, options: TextOptions, batch: Batch): Promise<Document> {
  const source = await sourceFor(await file.open(), options.signal)
  if (source.size > inspectionLimits(options.limits).maxInputBytes)
    throw invalidInput('Use a smaller file or raise maxInputBytes.')
  const head = await readExactly(source, 0, Math.min(source.size, 1024), options)
  if (String.fromCharCode(...head).includes('%PDF-')) return pdfDocument(source, options, batch)
  const { picturePages } = await import('./text-picture.ts')
  return picturePages(source, options)
}

function failure(file: string, error: unknown, page?: number): TextFailure {
  return {
    file,
    ...(page && { page }),
    ...(error instanceof ImageError && { code: error.code }),
    error:
      error instanceof ImageError
        ? error.message.slice(0, 1024)
        : 'Could not read the file. Check its path and permissions.',
  }
}

/** Only the outstanding pictures and their answers wait for the first one. */
export async function* readMany(
  files: AsyncIterable<TextFile>,
  options: TextOptions,
  batch: Batch = {},
): AsyncGenerator<TextResult> {
  const { signal, words, hiddenWords } = options
  if (
    (words !== undefined && typeof words !== 'function') ||
    (hiddenWords !== undefined && (hiddenWords !== 'replace' || !words))
  )
    throw invalidInput('Pass a function in "words" to read pictures or replace hidden words.')
  inspectionLimits(options.limits)
  const list = selection(options.pages)
  const queue: Promise<TextResult>[] = []
  const next = async () => {
    const result = await queue.shift()
    throwIfAborted(signal)
    if (!result) throw invalidInput('No page to read.')
    return result
  }
  for await (const file of files) {
    throwIfAborted(signal)
    let doc: Document | undefined
    try {
      doc = await documentOf(file, options, batch)
      const { pageCount } = doc
      if (!pageCount || (list?.at(-1) ?? 1) > pageCount)
        throw invalidInput(`Choose a page from 1 through ${pageCount}.`)
      const first =
        batch.short && !file.folder && options.pages === undefined && pageCount > 20 && !!doc.close
      const range = pageCount === 21 ? '21' : `21-${pageCount}`
      const remaining = first
        ? (batch.remaining?.(file.name, range) ??
          `Skipped ${pageCount === 21 ? 'page' : 'pages'} ${range}. Pass { pages: '${range}' } to read more.`)
        : undefined
      const failed = (error: unknown, page: number) => {
        const result = failure(file.name, error, page)
        return page === 1 && remaining
          ? { ...result, error: `${result.error} ${remaining}` }
          : result
      }
      for (let i = 0; i < (list?.length ?? (first ? 20 : pageCount)); i++) {
        throwIfAborted(signal)
        const page = list?.[i] ?? i + 1
        try {
          const { answer, doubts, gray } = await doc.prepare(page)
          queue.push(
            answer
              .then(async (result) => {
                if (page === 1 && remaining) result.notes.push(remaining)
                const pageResult = {
                  file: file.name,
                  page,
                  pageCount,
                  ...result,
                  doubts: doubts ?? (await doubtsOf(result, page, undefined, signal, gray)),
                }
                batch.sources?.set(pageResult, file)
                return pageResult
              })
              .catch((error) => failed(error, page)),
          )
        } catch (error) {
          throwIfAborted(signal)
          checkHost(error)
          queue.push(Promise.resolve(failed(error, page)))
        }
        if (queue.length >= (batch.jobs ?? 1)) yield await next()
      }
    } catch (error) {
      throwIfAborted(signal)
      checkHost(error)
      queue.push(Promise.resolve(failure(file.name, error)))
      if (queue.length >= (batch.jobs ?? 1)) yield await next()
    } finally {
      doc?.close?.()
    }
  }
  while (queue.length) yield await next()
}

export async function* browserFiles(inputs: Iterable<File | NamedInput>) {
  for (const file of inputs) {
    try {
      const { name, input } = namedInput(file)
      yield { name, open: async () => input }
    } catch (error) {
      yield {
        name: '[invalid input]',
        open: async () => {
          throw error
        },
      }
    }
  }
}
