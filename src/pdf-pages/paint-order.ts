import type { Rgb } from '../cite/pixels.ts'
import type { DrawnPage } from '../picture.ts'
import type { Mark } from './scan.ts'
import type { Word } from './words.ts'

/** The dataset already holds these commands while it paints bands. */
export const paintOrder = new WeakMap<DrawnPage['dataset'], readonly Mark[]>()
/** A citation can crop away the part of a word that shows where it was cut. */
export const clippedWords = new WeakSet<Word>()
/** Only the batch text reader asks which words need a look at the drawing. */
export const batchText = Symbol()
/** First glyph of a word in the PDF program, before sorting by position. */
export const firstGlyph = new WeakMap<Word, number>()
export const checkPaint = new WeakSet<Word[][]>()
/** A page that the text reader drew at the size of its words, for others who need the drawing. */
export const drawnPages = new WeakMap<Word[][], { readonly drawn: DrawnPage; readonly rgb: Rgb }>()
/** Where a value is missing in a row of a form: the number of words before each such place. */
export const emptyPlaces = new WeakMap<Word[], readonly number[]>()
export const invisibleWords = new WeakSet<Word>()
