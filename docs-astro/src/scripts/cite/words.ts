// What the page says about a citation, in plain words.
import type {
  Citation,
  CitedRole,
  PictureChoice,
  ReopenedCitation,
} from '../../../../src/cite/types.ts'
import { plain } from '../pdf/find.ts'

export type Tone = 'yes' | 'unclear' | 'no'

export const checkTitles: Record<Tone, string> = {
  yes: 'The same',
  unclear: 'Not sure',
  no: 'Different',
}
export const findTitles: Record<Tone, string> = {
  yes: 'Found',
  unclear: 'Not sure',
  no: 'Not found',
}

const names: Record<CitedRole, string> = {
  place: 'The place',
  label: 'Row label',
  row: 'Whole row',
  heading: 'Column heading',
  title: 'Title',
  context: 'Group',
}
export const roleName = (role: CitedRole, { find }: Citation) =>
  role === 'place' && find !== undefined ? 'The value' : names[role]

export const short = (text: string, most = 60) =>
  text.length > most ? `${text.slice(0, most - 1)}…` : text
const quoted = (text: string) => `“${short(text)}”`

/** Such as "page 2" or "dataset 1, z 4". */
export function pictureName(picture: PictureChoice) {
  const { at, axes, ...rest } = picture
  const parts = [...Object.entries(rest), ...Object.entries(at ?? {})]
    .filter(([, value]) => value !== undefined)
    .map(([name, value]) => (value === true ? name : `${name} ${value}`))
  return parts.join(', ') || 'the picture'
}

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1)

/** The words on both sides of the value, when its line is long. */
function around(line: string, value: string | undefined, most = 90) {
  const at = value ? line.toLowerCase().indexOf(value.toLowerCase()) : -1
  if (line.length <= most || at < 0) return short(line, most)
  const start = Math.max(0, Math.min(at - Math.floor(most / 2), line.length - most))
  return `${start ? '…' : ''}${short(line.slice(start), most)}`
}

/** One line that tells a place from the others. */
export function whereOf({ picture, regions, find }: Citation) {
  const texts = (role: CitedRole) =>
    regions.flatMap((part) => (part.role === role && part.text ? [part.text] : []))
  const line = (before: string, words: readonly string[]) =>
    words.length ? [`${before} ${quoted(words.join(' '))}`] : []
  const label = texts('label')
  // Running text has no row label, so its line tells where the value stands.
  const [row] = label.length ? [] : texts('row')
  return [
    capital(pictureName(picture)),
    ...line('row', label),
    ...(row ? [`“${around(row, find)}”`] : []),
    ...line('in', texts('context')),
    ...line('under', texts('heading')),
  ].join(', ')
}

/** What was compared, as short facts. `undefined` stands for a comparison that was not possible. */
export function factsOf({ checks, same }: Pick<ReopenedCitation, 'checks' | 'same'>) {
  const { file, words, pixels } = checks
  return [
    { good: file, text: file ? 'The same file' : 'Another file' },
    {
      good: words,
      text: words === undefined ? 'No words compared' : words ? 'The same words' : 'Other words',
    },
    {
      good: pixels,
      text:
        pixels === undefined
          ? 'No pixels compared'
          : pixels
            ? 'The same pixels'
            : same === 'yes'
              ? 'Nearly the same pixels'
              : 'Other pixels',
    },
  ] as const
}

const squeezed = (text: string) => plain(text).replace(/\s+/gu, '')

/**
 * The check compares the place with itself. It does not compare the words that the citation says it
 * looked for, so an edited citation could name another value.
 */
export function strayQuestion({ find }: Citation, words: string | undefined) {
  if (find === undefined || !words || squeezed(words).includes(squeezed(find))) return
  return `The citation says that it looked for ${quoted(find)}, but the place says ${quoted(words)}.`
}

export const bytesOf = (bytes: number) => `${bytes.toLocaleString('en-US')} bytes`

/** What the picture saves next to the whole page. */
export function savingOf(tokens: number, whole: number) {
  const less = Math.round(100 * (1 - tokens / whole))
  return less > 0 ? `${less}% less` : less < 0 ? `${-less}% more` : 'the same'
}
