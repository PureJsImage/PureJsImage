import { combineAbortSignals, throwIfAborted, waitForPromise } from '../abort.ts'
import { type Turn, upright } from '../cite/turn.ts'
import { ImageError, invalidInput } from '../errors.ts'
import type { DrawnPage } from '../picture.ts'
import { checkWords, readerError } from './checked-words.ts'
import { grayPng } from './gray-png.ts'
import type { DrawOptions, OpenOptions } from './index.ts'
import { type Gray, hasInk, marksFit, startsLate } from './marks.ts'
import type { PageToRead, ReadWord, ReadWords } from './page-reader.ts'
import { pictureNote } from './picture-cover.ts'
import type { TextOfPage } from './text.ts'
import { turnGray, turnOf } from './turned-words.ts'
import { lookAtPicture } from './unread.ts'
import { wordLines } from './word-lines.ts'

/** Programs that read text are made for pictures of this size. */
const usual = 300
/** Pixels of a large page, such as a map. */
const mostPixels = 24e6
/** The second size to try, a little less than half because sizes are rounded. */
const smaller = 0.49
/** A function that never answers must not stop a program forever. A model can need minutes. */
const mostSeconds = 600
/** The most that a word counts when the picture shows other points in it, or something before it. */
const doubtful = 0.5
/** Lines of a table, which programs read as letters. Stored words never have them. */
const tableLine = /^[|\u00a6]+$/u

type TextOptions = Omit<DrawOptions, 'background'>
type Drawn = DrawnPage
interface Paper {
  readonly pages: readonly {
    readonly width: number
    readonly height: number
    readonly rotation: number
  }[]
  text(page: number, options?: TextOptions): Promise<TextOfPage>
  draw(page: number, options?: DrawOptions): Promise<Drawn>
}

interface Read {
  readonly by: string
  /** On the picture after it was turned. */
  readonly words: readonly ReadWord[]
  readonly turn: Turn
  /** Size of the picture before that. */
  readonly width: number
  readonly height: number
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
  /** Pages with some stored words over a picture that has more. */
  const added = new Set<number>()
  async function isEnough(page: number, text: TextOfPage, signal: AbortSignal | undefined) {
    if (!text.lines.length) return false
    if (hiddenWords && text.notes.some((note) => note.includes('Invisible text'))) return false
    if (!(await lookAtPicture(paper, page, text, signal))?.unread) return true
    added.add(page)
    return false
  }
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
      const text = await paper.text(page, options)
      const found = { ...text, notes: text.notes.filter((note) => note !== pictureNote) }
      if (stored.has(page)) return found
      const { region, ...size } = options
      const signal = combineAbortSignals(whole, options.signal)
      // A part without words can belong to a page that has some.
      if (
        !known.has(page) &&
        (await isEnough(page, region ? await paper.text(page, size) : text, signal))
      ) {
        stored.add(page)
        return found
      }
      const answer = await read(page, signal)
      const points = paper.pages[page - 1]
      if (!points) return found
      if (!answer) return { ...found, blank: true }
      return textOf(answer, points, options, found, false, added.has(page))
    },
  }
}

export function textOf(
  { by, words, turn, width: across, height: down, notes: more }: Read,
  { width, height, rotation }: Paper['pages'][number],
  { width: w, height: h, scale = 1, region }: TextOptions,
  found: TextOfPage,
  batch = false,
  /** Whether the stored words stay, as an addition to the picture. */
  keep = false,
): TextOfPage {
  const { width: wide, height: high, lines: stored } = found
  const full = w ?? (h === undefined ? width * scale : (width * h) / height)
  const notes = new Map<string, number>()
  const { lines, confidence, isRead } = wordLines(
    words,
    full / across,
    turn,
    { width: full, height: (down * full) / across },
    region ?? { x: 0, y: 0, width: wide, height: high },
    rotation % 180 !== 0,
    (note) => notes.set(note, (notes.get(note) ?? 0) + 1),
    batch,
    keep ? stored : [],
  )
  // This part has words of the file only.
  if (keep && region && stored.length && !isRead) return found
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
  return (await prepareScan(paper, page, words, signal))?.answer
}

/** Finish drawing before starting the next page. Only the external reader can overlap. */
export async function prepareScan(
  paper: Paper,
  page: number,
  words: ReadWords,
  signal: AbortSignal | undefined,
) {
  const points = paper.pages[page - 1]
  if (!points) return
  const inches = (points.width * points.height) / 72 ** 2
  const dpi = Math.min(usual, Math.sqrt(mostPixels / inches))
  const drawn = await drawFor(paper, page, (points.width * dpi) / 72, signal)
  const gray = await grayOf(drawn, signal)
  if (!hasInk(gray, { x: 0, y: 0, width: gray.width, height: gray.height })) return
  return preparePicture(gray, page, (gray.width * 72) / points.width, words, signal, skipped(drawn))
}

/** The local reader can try a caption without decoding the PNG a second time. */
export const originals = new WeakMap<Uint8Array, Gray>()

export async function preparePicture(
  gray: Gray,
  page: number,
  dpi: number,
  words: ReadWords,
  signal?: AbortSignal,
  missing = false,
) {
  const bytes = await grayPng(gray)
  const picture = { bytes, width: gray.width, height: gray.height, page, dpi }
  originals.set(bytes, gray)
  return {
    gray,
    answer: ask(words, picture, signal)
      .finally(() => originals.delete(bytes))
      .then((answer) => checked(gray, page, answer, missing)),
  }
}

function checked(
  gray: Gray,
  page: number,
  answer: ReturnType<typeof checkWords>,
  missing: boolean,
): Read {
  const { width, height } = gray
  const given = answer.words.filter(({ text }) => !tableLine.test(text))
  const seen = given.filter((word) => hasInk(gray, word))
  const lost = given.length - seen.length
  if (lost > 4 && lost > seen.length)
    throw readerError(
      page,
      `gave ${lost} of ${given.length} words for PAGE at places where the picture is empty. Give the boxes in pixels of the picture, ${width} x ${height}.`,
    )
  const turn = turnOf(seen)
  const straight = turnGray(gray, turn)
  const budget = { pixels: 4 * gray.width * gray.height }
  return {
    by: answer.by,
    words: seen
      .map((word) => ({ ...word, ...upright(word, gray, turn) }))
      .map((word, i, all) =>
        marksFit(straight, word) && !startsLate(straight, word, all[i - 1], budget)
          ? word
          : { ...word, confidence: Math.min(doubtful, word.confidence ?? doubtful) },
      ),
    turn,
    width,
    height,
    notes: [
      ...(lost
        ? [
            `${lost} words of ${answer.by} are left out, because the picture is empty at their places.`,
          ]
        : []),
      ...(missing
        ? ['A picture on this page could not be drawn, so its words are missing here.']
        : []),
    ],
  }
}

const skipped = ({ notes }: Drawn) => notes.some(({ kind }) => kind.startsWith('Picture skipped'))

/** Try the requested size first. Large pictures can need a smaller page. */
async function drawFor(
  paper: Paper,
  page: number,
  width: number,
  signal: AbortSignal | undefined,
): Promise<Drawn> {
  const draw = (part: number) =>
    paper.draw(page, {
      width: Math.max(1, Math.floor(width * part)),
      ...(signal && { signal }),
    })
  let first: Drawn | undefined
  try {
    first = await draw(1)
    if (!skipped(first)) return first
  } catch (error) {
    throwIfAborted(signal)
    if (!(error instanceof ImageError)) throw error
  }
  const second = draw(smaller)
  return first ? second.then((half) => (skipped(half) ? first : half)) : second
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
async function grayOf({ dataset }: Drawn, signal: AbortSignal | undefined): Promise<Gray> {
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
