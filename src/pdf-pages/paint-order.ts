import type { DrawnPage } from '../picture.ts'
import type { Mark } from './scan.ts'
import type { Word } from './words.ts'

/** The dataset already holds these commands while it paints bands. */
export const paintOrder = new WeakMap<DrawnPage['dataset'], readonly Mark[]>()
/** A citation can crop away the part of a word that shows where it was cut. */
export const clippedWords = new WeakSet<Word>()
