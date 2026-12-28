/** The picture of one page, for a function that reads its words. */
export interface PageToRead {
  /** A PNG file. */
  readonly bytes: Uint8Array
  readonly width: number
  readonly height: number
  /** The number of the page, from 1. */
  readonly page: number
  /** Pixels for each inch of the page. */
  readonly dpi: number
  /** Aborts when the caller stops, or when the function takes too long. */
  readonly signal: AbortSignal
}

/** One word, or some words of one line, in pixels of the picture. */
export interface ReadWord {
  readonly text: string
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
  /** How sure the reader is, from 0 to 1. */
  readonly confidence?: number | undefined
}

export interface PageWords {
  /** Who read the words, such as `tesseract 5.5.0`. Every answer from these words names it. */
  readonly by: string
  readonly words: readonly ReadWord[]
}

/** Your function for pages without stored words. It can start a program or ask a service. */
export type ReadWords = (page: PageToRead) => PageWords | Promise<PageWords>

/** How to get the words of pages that store none that can be used. */
export interface WordOptions {
  /**
   * Your function that reads the words of a page of a PDF that has none stored, such as a scan. It
   * gets a picture of the page and can start a program or ask a service.
   */
  readonly words?: ReadWords | undefined
  /**
   * Many scans have invisible words from another program, and some are poor. With `replace`, the
   * function in `words` reads such pages too, and its words take their place.
   */
  readonly hiddenWords?: 'replace' | undefined
}

/**
 * Below this confidence a word is in doubt. Tesseract 5.5 read 58 pages that were drawn as scans with 200
 * and 300 dots per inch. Of 12,258 numbers that were not on the page, 3 were found with this limit and
 * 128 without it. With 0.9 there are 2, but 4 of 100 numbers on the page become unclear.
 */
export const sure = 0.8

/** A warning from the picture belongs to this occurrence, even when a value repeats. */
export interface CheckedWord extends ReadWord {
  readonly shapeWarning?: string
}

export const shapeWarnings = new WeakMap<import('./words.ts').Word, string>()
