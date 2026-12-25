import { ImageError, inspect } from 'purejsimage'
import {
  type DrawOptions,
  openPdfPages,
  type OpenOptions as PagesOptions,
} from 'purejsimage/pdf-pages'
import {
  type FileInput,
  lifetime,
  type Picture,
  type PictureOptions,
  pictureOf,
  problemOf,
  sourceOf,
} from '../shared/format-file.ts'
import { type Area, type Place, placesIn, wordsPattern } from '../shared/look-words.ts'

export type { Area, FileInput, Picture }

export type PdfOptions = Readonly<Pick<PagesOptions, 'signal' | 'limits' | 'fonts'>>

/** The size of the drawn page. Without one, a point of the PDF is a pixel. */
export interface PdfSize {
  /** Whole pixels. With both sides the page fits inside them. */
  readonly width?: number
  readonly height?: number
  /** Pixels for each point. Use `dpi / 72` for a number of dots per inch. */
  readonly scale?: number
}

export interface PdfTextOptions extends PdfSize {
  /** A part of the page, in whole pixels of the page at this size. */
  readonly region?: Area
  readonly signal?: AbortSignal
}

export interface PdfImageOptions
  extends PdfTextOptions,
    Pick<PictureOptions, 'format' | 'quality' | 'lossless' | 'maxBytes' | 'maxBase64Bytes'> {
  /** The paper as red, green and blue from 0 to 255. Default white. */
  readonly background?: readonly [red: number, green: number, blue: number]
}

export interface PdfFindOptions extends PdfSize {
  /** Search this page only. */
  readonly page?: number
  readonly signal?: AbortSignal
}

/** `notes` of the answer name the places that have a sign, brackets, another number or another unit next to them. */
export interface PdfPlace extends Omit<Place, 'joined'> {
  /** Starts at 1. */
  readonly page: number
}

/** Letters can reach over the edge of the page, and a region cannot. */
function inside(box: Area, page: { readonly width: number; readonly height: number }): Area {
  const x = Math.min(Math.max(0, box.x), page.width - 1)
  const y = Math.min(Math.max(0, box.y), page.height - 1)
  return {
    x,
    y,
    width: Math.max(1, Math.min(page.width, box.x + box.width) - x),
    height: Math.max(1, Math.min(page.height, box.y + box.height) - y),
  }
}

function named(pages: readonly number[]) {
  const more = pages.length - 20
  return `Page ${pages.slice(0, 20).join(', ')}${more > 0 ? ` and ${more} more` : ''}`
}

export type PdfFile = Awaited<ReturnType<typeof openPdf>>

/** Open a PDF. Call `close()` when you are done. */
export async function openPdf(input: FileInput, options: PdfOptions = {}) {
  const life = lifetime('PDF', options.signal)
  const source = await sourceOf(input, options)
  const paper = await openPdfPages(source, options).catch(async (error: unknown) => {
    options.signal?.throwIfAborted()
    const found = await inspect(source)
    if (found.format !== 'PDF') throw problemOf(found, 'PDF', false)
    throw error
  })
  const { pages } = paper
  const limits = options.limits ? { limits: options.limits } : {}

  function sized(number: number, { width, height, scale }: PdfSize): PdfSize {
    const page = pages[number - 1]
    if (!page)
      throw new ImageError(
        'INVALID_INPUT',
        `This PDF has no page ${number}. Use a number from 1 to ${pages.length}.`,
      )
    if (width !== undefined && height !== undefined && scale === undefined)
      return width / page.width < height / page.height ? { width } : { height }
    return {
      ...(width === undefined ? {} : { width }),
      ...(height === undefined ? {} : { height }),
      ...(scale === undefined ? {} : { scale }),
    }
  }

  async function text(page: number, options: PdfTextOptions = {}) {
    const { region } = options
    const result = await paper.text(page, {
      ...sized(page, options),
      ...(region ? { region } : {}),
      signal: life.during(options.signal),
    })
    const { lines } = result
    return { ...result, text: lines.map((line) => line.map(([word]) => word).join(' ')).join('\n') }
  }

  return {
    /** Numbers start at 1. The size is in points, 72 for each inch. */
    pages,

    async toImage(page: number, options: PdfImageOptions = {}): Promise<Picture> {
      const { width, height, scale, region, background, signal: own, ...recipe } = options
      if ('dpi' in recipe)
        throw new ImageError('INVALID_INPUT', 'There is no "dpi". Set "scale" to dpi / 72.')
      const signal = life.during(own)
      const draw: DrawOptions = {
        ...sized(page, options),
        ...(region ? { region } : {}),
        ...(background ? { background } : {}),
        signal,
      }
      const drawn = await paper.draw(page, draw)
      const picture = await pictureOf(drawn, recipe, { signal, ...limits })
      const notes = drawn.notes.map(
        ({ kind, count, box }) =>
          `${kind.replace(/\.$/u, '')}. ${count} in x ${box.x}, y ${box.y}, width ${box.width}, height ${box.height}.`,
      )
      return { ...picture, notes: [...notes, ...picture.notes] }
    },

    /** The stored words with their places: `lines` holds `[word, x, y, width, height]`. */
    text,

    /** Where words stand. A box can go to `toImage` as `region`, with the same size. */
    async find(words: string, options: PdfFindOptions = {}) {
      if (!words.trim()) throw new ImageError('INVALID_INPUT', 'Give the words to find.')
      const pattern = wordsPattern(words)
      const { page: only, signal, ...size } = options
      const places: PdfPlace[] = []
      const problems = new Map<string, number[]>()
      let failure: ImageError | undefined
      let read = 0
      const note = (message: string, page: number) =>
        problems.set(message, [...(problems.get(message) ?? []), page])
      for (const page of only === undefined ? pages.map(({ page }) => page) : [only]) {
        try {
          const found = await text(page, { ...size, ...(signal ? { signal } : {}) })
          read++
          for (const message of found.notes) note(message, page)
          for (const { box, line, joined } of placesIn(found.lines, words, pattern)) {
            places.push({ page, box: inside(box, found), line })
            if (joined)
              note(
                `a sign, brackets, another number or another unit stands next to this in ${JSON.stringify(line)}.`,
                page,
              )
          }
        } catch (error) {
          life.during(signal)
          if (only !== undefined || !(error instanceof ImageError)) throw error
          failure ??= error
          note(`not searched. ${error.message}`, page)
        }
      }
      if (failure && !read) throw failure
      return { places, notes: Array.from(problems, ([message, on]) => `${named(on)}: ${message}`) }
    },

    close() {
      life.close()
      paper.close()
    },
  }
}

export interface PdfImagesOptions extends PdfOptions, Omit<PdfImageOptions, 'signal'> {
  /** Page numbers, from 1. Default all. */
  readonly pages?: readonly number[]
}

/** Draw the pages one after another, so that only one picture is in memory. */
export async function* pdfToImages(input: FileInput, options: PdfImagesOptions = {}) {
  const { pages, signal, limits, fonts, ...image } = options
  const pdf = await openPdf(input, {
    ...(signal ? { signal } : {}),
    ...(limits ? { limits } : {}),
    ...(fonts ? { fonts } : {}),
  })
  try {
    for (const page of pages ?? pdf.pages.map(({ page }) => page))
      yield { page, ...(await pdf.toImage(page, image)) }
  } finally {
    pdf.close()
  }
}
