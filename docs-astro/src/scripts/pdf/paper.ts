// The worker side of the PDF tool. One worker holds one PDF.
import { convert } from 'purejsimage/convert'
import type { DrawnPage, PdfPages } from '../../../../src/pdf-pages/index.ts'
import { blobOf } from '../pictures/work.ts'
import { type Box, findPhrase, type Match } from './find.ts'

type Text = Awaited<ReturnType<PdfPages['text']>>
export type FoundWords = Match & {
  readonly page: number
  readonly size: Pick<Text, 'width' | 'height'>
}
export type DrawnNote = { readonly kind: string; readonly count: number; readonly box: Box }
type Call<A, G, P = never> = { ask: A; give: G; part: P }
export interface PaperCalls {
  openPaper: Call<File, { readonly pages: readonly { width: number; height: number }[] }>
  drawPaper: Call<
    { page: number; width: number },
    { bitmap: ImageBitmap; width: number; height: number; notes: readonly DrawnNote[] }
  >
  readPaper: Call<{ page: number }, Text>
  searchPaper: Call<
    { query: string },
    { matches: readonly FoundWords[]; more: boolean; failed: readonly number[]; words: number },
    { page: number }
  >
  savePaper: Call<{ page: number; width: number }, { blob: Blob; width: number; height: number }>
}

/** The list stays readable, and a search for one letter ends. */
const mostMatches = 500
/** Reading a page again takes a few milliseconds, so only some pages stay in memory. */
const mostTexts = 500

let paper: PdfPages | undefined
let gridWidth: (paper: PdfPages, page: number) => number
const texts = new Map<number, Text>()

const current = () => {
  if (!paper) throw new Error('Choose a PDF first.')
  return paper
}

async function pixels({ width, height, dataset }: DrawnPage, signal: AbortSignal) {
  const image = new ImageData(width, height)
  const out = image.data
  for await (const band of dataset.readPlane({
    displayAxes: ['x', 'y'],
    fixedIndices: [],
    signal,
  })) {
    const { data } = band
    if (!(data instanceof Uint8Array)) throw new Error('The page has no RGB bytes.')
    let to = band.y * width * 4
    for (let from = 0; from < width * band.height * 3; from += 3, to += 4) {
      out[to] = data[from] ?? 0
      out[to + 1] = data[from + 1] ?? 0
      out[to + 2] = data[from + 2] ?? 0
      out[to + 3] = 255
    }
    band.release?.()
  }
  return image
}

/** Boxes use the same width as the command `purejsimage text`. */
async function read(page: number, signal: AbortSignal) {
  const open = current()
  const known = texts.get(page)
  if (known) return known
  const text = await open.text(page, { width: gridWidth(open, page), signal })
  if (texts.size < mostTexts) texts.set(page, text)
  return text
}

export const paperAnswers = {
  async openPaper(file: File, signal: AbortSignal) {
    const [{ openPdfPages }, detail] = await Promise.all([
      import('../../../../src/pdf-pages/index.ts'),
      import('../../../../src/pdf-pages/detail.ts'),
    ])
    gridWidth = detail.pageWidth
    paper?.close()
    paper = undefined
    texts.clear()
    paper = await openPdfPages(file, { signal })
    return { pages: paper.pages.map(({ width, height }) => ({ width, height })) }
  },
  async drawPaper({ page, width }: PaperCalls['drawPaper']['ask'], signal: AbortSignal) {
    const drawn = await current().draw(page, { width, signal })
    return {
      bitmap: await pixels(drawn, signal),
      width: drawn.width,
      height: drawn.height,
      notes: drawn.notes,
    }
  },
  readPaper: ({ page }: PaperCalls['readPaper']['ask'], signal: AbortSignal) => read(page, signal),
  async searchPaper(
    { query }: PaperCalls['searchPaper']['ask'],
    signal: AbortSignal,
    part: (part: PaperCalls['searchPaper']['part']) => void,
  ) {
    const matches: FoundWords[] = []
    const failed: number[] = []
    let words = 0
    for (const { page } of current().pages) {
      if (page % 10 === 0) part({ page })
      let text: Text
      try {
        text = await read(page, signal)
      } catch {
        signal.throwIfAborted()
        failed.push(page)
        continue
      }
      for (const line of text.lines) words += line.length
      const size = { width: text.width, height: text.height }
      const found = findPhrase(text.lines, query, mostMatches + 1 - matches.length)
      matches.push(...found.map((match) => ({ ...match, page, size })))
      if (matches.length > mostMatches)
        return { matches: matches.slice(0, mostMatches), more: true, failed, words }
    }
    return { matches, more: false, failed, words }
  },
  async savePaper({ page, width }: PaperCalls['savePaper']['ask'], signal: AbortSignal) {
    const drawn = await current().draw(page, { width, signal })
    const file = await convert(drawn, { format: 'png' }, { signal })
    return { blob: blobOf(file), width: drawn.width, height: drawn.height }
  },
}
