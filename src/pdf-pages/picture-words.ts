import { combineAbortSignals, throwIfAborted, waitForPromise } from '../abort.ts'
import { browserPlatform } from '../browser-platform.ts'
import { pngCodec } from '../codec-entries/png.ts'
import { ImageError, invalidInput } from '../errors.ts'
import { createImageLibraryForPlatform } from '../image-core.ts'
import type { DrawnPage } from '../picture.ts'
import { checkWords, readerError } from './checked-words.ts'
import type { DrawOptions, OpenOptions } from './index.ts'
import { type Gray, hasInk, marksFit } from './marks.ts'
import type { PageToRead, ReadWord, ReadWords } from './page-reader.ts'
import type { TextOfPage } from './text.ts'
import { wordLines } from './word-lines.ts'

/** Programs that read text are made for pictures of this size. */
const usual = 300
/** Pixels of a large page, such as a map. */
const mostPixels = 24e6
/** A function that never answers must not stop a program forever. */
const mostSeconds = 120
/** The most that a word counts when the picture shows other points in it. */
const doubtful = 0.5

type TextOptions = Omit<DrawOptions, 'background'>
interface Paper {
  readonly pages: readonly {
    readonly width: number
    readonly height: number
    readonly rotation: number
  }[]
  text(page: number, options?: TextOptions): Promise<TextOfPage>
  draw(page: number, options?: DrawOptions): Promise<Pick<DrawnPage, 'dataset'>>
}

interface Read {
  readonly by: string
  readonly words: readonly ReadWord[]
  /** Width of the picture that the words count in. */
  readonly width: number
  readonly notes: readonly string[]
}

/** The words of pages without stored words come from the function of the application. */
export function withWords<P extends Paper>(
  paper: P,
  { words, hiddenWords, signal: whole }: OpenOptions,
): P {
  if (typeof words !== 'function')
    throw invalidInput(
      'Pass a function in "words". It gets the picture of a page and returns { by, words }. A shell command takes --words tesseract.',
    )
  if (hiddenWords !== undefined && hiddenWords !== 'replace')
    throw invalidInput('Use "replace" for "hiddenWords", or leave it out.')
  const known = new Map<number, Promise<Read | undefined>>()
  /** Pages with words that are good enough. */
  const stored = new Set<number>()
  const isEnough = ({ lines, notes }: TextOfPage) =>
    lines.length > 0 && !(hiddenWords && notes.some((note) => note.includes('Invisible text')))
  const read = (page: number, signal: AbortSignal | undefined) => {
    const before = known.get(page)
    if (before) return before
    const made = readPage(paper, page, words, signal)
    known.set(page, made)
    // The next question can try again.
    made.catch(() => known.delete(page))
    return made
  }
  return {
    ...paper,
    async text(page: number, options: TextOptions = {}) {
      const found = await paper.text(page, options)
      if (stored.has(page) || (found.lines.length && !hiddenWords)) return found
      const { region, ...size } = options
      // A part without words can belong to a page that has some.
      if (!known.has(page) && isEnough(region ? await paper.text(page, size) : found)) {
        stored.add(page)
        return found
      }
      const answer = await read(page, combineAbortSignals(whole, options.signal))
      const points = paper.pages[page - 1]
      return answer && points ? textOf(answer, points, options, found) : found
    },
  }
}

function textOf(
  { by, words, width: across, notes: more }: Read,
  { width, height, rotation }: Paper['pages'][number],
  { width: w, height: h, scale = 1, region }: TextOptions,
  { width: wide, height: high }: TextOfPage,
): TextOfPage {
  const full = w ?? (h === undefined ? width * scale : (width * h) / height)
  const notes = new Map<string, number>()
  const { lines, confidence } = wordLines(
    words,
    full / across,
    region ?? { x: 0, y: 0, width: wide, height: high },
    rotation % 180 !== 0,
    (note) => notes.set(note, (notes.get(note) ?? 0) + 1),
  )
  return {
    width: wide,
    height: high,
    lines,
    confidence,
    readBy: by,
    notes: [
      lines.length
        ? `${by} read these words from the picture. Some can be wrong or missing. Compare them with the picture.`
        : `${by} read no words in this area.`,
      ...more,
      ...[...notes].map(([note, count]) => `${count} × ${note}`),
    ],
  }
}

/** Ask for the words of a page. Nothing when the page is blank. */
async function readPage(
  paper: Paper,
  page: number,
  words: ReadWords,
  signal: AbortSignal | undefined,
): Promise<Read | undefined> {
  const points = paper.pages[page - 1]
  if (!points) return
  const inches = (points.width * points.height) / 72 ** 2
  const dpi = Math.min(usual, Math.sqrt(mostPixels / inches))
  const width = Math.max(1, Math.floor((points.width * dpi) / 72))
  const gray = await grayOf(await paper.draw(page, { width, ...(signal && { signal }) }), signal)
  if (!hasInk(gray, { x: 0, y: 0, width: gray.width, height: gray.height })) return
  const library = createImageLibraryForPlatform([pngCodec], browserPlatform)
  const { data, height } = gray
  const bytes = await library
    .fromRaw(data, { width, height, format: 'gray8', ownership: 'borrow' })
    .png()
    .toUint8Array()
  const picture = { bytes, width, height, page, dpi: (width * 72) / points.width }
  const answer = await ask(words, picture, signal)
  const seen = answer.words.filter((word) => hasInk(gray, word))
  const lost = answer.words.length - seen.length
  if (lost > 4 && lost > seen.length)
    throw readerError(
      page,
      `gave ${lost} of ${answer.words.length} words for PAGE at places where the picture is empty. Give the boxes in pixels of the picture, ${width} x ${height}.`,
    )
  return {
    by: answer.by,
    words: seen.map((word) =>
      marksFit(gray, word)
        ? word
        : { ...word, confidence: Math.min(doubtful, word.confidence ?? doubtful) },
    ),
    width,
    notes: lost
      ? [
          `${lost} words of ${answer.by} are left out, because the picture is empty at their places.`,
        ]
      : [],
  }
}

async function ask(
  words: ReadWords,
  picture: Omit<PageToRead, 'signal'>,
  signal: AbortSignal | undefined,
) {
  const { page } = picture
  const late = new AbortController()
  const timer = setTimeout(() => late.abort(), 1000 * mostSeconds)
  const stop = combineAbortSignals(late.signal, signal)
  let answer: unknown
  try {
    answer = await waitForPromise(Promise.resolve({ ...picture, signal: stop }).then(words), stop)
  } catch (error) {
    throwIfAborted(signal)
    if (late.signal.aborted)
      throw readerError(page, `gave no answer for PAGE within ${mostSeconds} seconds.`)
    if (isOwn(error)) throw error
    throw readerError(page, `failed for PAGE: ${messageOf(error)}`, error)
  } finally {
    clearTimeout(timer)
  }
  try {
    return checkWords(answer, picture)
  } catch (error) {
    if (isOwn(error)) throw error
    throw readerError(page, `gave an answer for PAGE that cannot be read: ${messageOf(error)}`)
  }
}

/** An error that says enough. An application can throw one too. */
function isOwn(error: unknown) {
  try {
    return error instanceof ImageError && error.code === 'WORDS_FAILED'
  } catch {
    return false
  }
}

/** The error of an application can be anything, also an object that throws again. */
function messageOf(error: unknown) {
  try {
    const text = error instanceof Error ? error.message : error
    if (typeof text === 'string' && text) return text.slice(0, 500)
  } catch {}
  return 'it gave no message.'
}

/** A page in shades of gray. Text needs no color, and one byte for each pixel is a third of the memory. */
async function grayOf(
  { dataset }: Pick<DrawnPage, 'dataset'>,
  signal: AbortSignal | undefined,
): Promise<Gray> {
  const [width = 1, height = 1] = dataset.descriptor.axes.map(({ length }) => length)
  const data = new Uint8Array(width * height)
  const bands = dataset.readPlane({
    displayAxes: ['x', 'y'],
    fixedIndices: [],
    x: 0,
    y: 0,
    width,
    height,
    ...(signal && { signal }),
  })
  for await (const band of bands) {
    const rgb = new Uint8Array(band.data.buffer, band.data.byteOffset, band.data.byteLength)
    for (let row = 0; row < band.height; row++) {
      let to = (band.y + row) * width
      for (let i = row * band.stride; i < row * band.stride + 3 * width; i += 3, to++)
        data[to] = (77 * (rgb[i] ?? 0) + 150 * (rgb[i + 1] ?? 0) + 29 * (rgb[i + 2] ?? 0)) >> 8
    }
    band.release?.()
  }
  return { data, width, height }
}
