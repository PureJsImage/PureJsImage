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

const unsure = (by: string, words: readonly Word[]) => {
  const warnings = words.flatMap((word) => word.shapeWarning ?? [])
  const other = words.filter((word) => !word.shapeWarning)
  if (other.length) warnings.push(`${by} is not sure about ${listed(other)}.`)
  return warnings.join(' ')
}

/**
 * Why a cell that was found by its names is not certain. A wrong digit makes another name of a row,
 * such as S-107 for S-101. A wrong letter hardly does, so for that the note is enough.
 */
export function doubtOfCell(
  { readBy = '', words }: PageText,
  parts: readonly Part[],
  empty: boolean,
) {
  if (empty) return `${readBy} can miss a word, so look at the picture of this cell.`
  const own = unsureIn(words, parts).filter(
    ({ role, word }) => role === 'place' || /\p{N}/u.test(word.text),
  )
  return own.length
    ? `${unsure(
        readBy,
        own.map(({ word }) => word),
      )} Look at the picture.`
    : undefined
}

/**
 * Why a place on a scan is not certain, though the words that were looked for stand there. In our
 * tests a single digit had more places in 22 of 100 answers, and a longer number in 2.
 */
export function doubtOf({ readBy, words }: PageText, place: readonly number[], near?: string) {
  if (!readBy) return
  const all = place.flatMap((index) => words[index] ?? [])
  const own = all.filter(isUnsure)
  if (own.length) return `${unsure(readBy, own)} Look at the picture.`
  const text = all.map((word) => word.text).join('')
  return !near && text.replace(/[^\p{L}\p{N}]/gu, '').length < 2
    ? `${readBy} can miss other places with this character. Set "near" to words of its row or heading.`
    : undefined
}

/** The words in the value and its names that the reader of the picture is not sure about. */
export function notesOfDoubt({ readBy, words }: PageText, parts: readonly Part[]) {
  if (!readBy) return []
  const all = new Set(unsureIn(words, parts).map(({ word }) => word))
  return all.size ? [unsure(readBy, [...all])] : []
}

/** Words of the value and of its names. */
function unsureIn(words: readonly Word[], parts: readonly Part[]) {
  return parts.flatMap((part) =>
    part.role === 'place' || part.role === 'label' || part.role === 'heading'
      ? wordsIn(words, part)
          .filter(isUnsure)
          .map((word) => ({ role: part.role, word }))
      : [],
  )
}
