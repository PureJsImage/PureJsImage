import type { Area } from '../engine/types.ts'
import { sure } from '../pdf-pages/page-reader.ts'
import { quoted } from './choose.ts'
import type { Part } from './page.ts'
import type { PageText, Word } from './paper.ts'
import { wordsIn } from './picture.ts'
import type { Citation } from './types.ts'

/** How the note about a reader goes on, in `text` too. */
const readNote = ' read these words from the picture'

/** Who read the words of a citation, by its notes. */
export const readerOf = ({ notes }: Pick<Citation, 'notes'>) =>
  notes.find((note) => note.includes(readNote))?.split(readNote)[0]

/** What a check without that reader can say. */
export const notReadAgain = (reader: string) =>
  `The words of the citation came from ${quoted(reader)}, and this check does not read them again. Compare them with the picture, or set "words" to read it.`

const isUnsure = ({ confidence }: Word) => confidence !== undefined && confidence < sure

const listed = (words: readonly Word[]) => {
  const texts = [...new Set(words.map(({ text }) => quoted(text)))]
  return texts.length > 5
    ? `${texts.slice(0, 4).join(', ')} and ${texts.length - 4} more words`
    : texts.join(', ')
}

const unsure = (by: string, words: readonly Word[]) => `${by} is not sure about ${listed(words)}.`

/** The words of a place that the reader is not sure about. */
export function doubtOfWords({ readBy, words }: PageText, place: readonly number[]) {
  const own = place.flatMap((index) => words[index] ?? []).filter(isUnsure)
  return readBy && own.length ? `${unsure(readBy, own)} Look at the picture.` : undefined
}

/**
 * Why a place on a scan is not certain, though the words that were looked for stand there. In our
 * tests a single digit had more places in 22 of 100 answers, and a longer number in 2.
 */
export function doubtOf(page: PageText, place: readonly number[], near?: string) {
  const { readBy, words } = page
  if (!readBy) return
  const own = doubtOfWords(page, place)
  if (own) return own
  const text = place.map((index) => words[index]?.text ?? '').join('')
  return !near && text.replace(/[^\p{L}\p{N}]/gu, '').length < 2
    ? `${readBy} can miss other places with this character. Set "near" to words of its row or heading.`
    : undefined
}

/** The words in the value and its names that the reader of the picture is not sure about. */
export function notesOfDoubt({ readBy, words }: PageText, parts: readonly Part[]) {
  if (!readBy) return []
  const own = parts.filter(({ role }) => role === 'place' || role === 'label' || role === 'heading')
  const all = new Set(own.flatMap((part: Area) => wordsIn(words, part)).filter(isUnsure))
  return all.size ? [unsure(readBy, [...all])] : []
}
