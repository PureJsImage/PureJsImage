import { hammingDistance } from '../similarity.ts'
import { quoted } from './choose.ts'
import { madeBy as thisVersion } from './page.ts'
import type { Citation, CitedPixels, CitedRegion, CitedRole, ReopenedCitation } from './types.ts'

/** Fingerprints of 64 bits that differ in more places show something else. */
const closeBits = 8

const names: Record<CitedRole, string> = {
  place: 'The place',
  label: 'The row label',
  row: 'The row',
  heading: 'The heading',
  title: 'The title',
  context: 'The part that it belongs to',
}
const nameOf = ({ role }: CitedRegion, inside = false) =>
  inside ? names[role].replace(/^T/u, 't') : names[role]

type Likeness = 'same' | 'close' | 'other'
const likeness = (then: CitedPixels, now: CitedPixels): Likeness =>
  then.sha256 === now.sha256 && then.fingerprint === now.fingerprint
    ? 'same'
    : hammingDistance(then.fingerprint, now.fingerprint) <= closeBits
      ? 'close'
      : 'other'

/** What a file shows at the parts of a citation now. */
export interface Seen {
  readonly file: boolean
  /** The words of each part. Undefined when this file has no words to compare. */
  readonly texts: readonly (string | undefined)[]
  readonly pixels: readonly (CitedPixels | undefined)[]
  /** False when the words that were looked for do not stand at this place. */
  readonly holds?: boolean | undefined
  /** Whether the other parts are the ones that belong to the place. */
  readonly parts?: boolean | undefined
  /** Why the words of the citation could not be compared, though it has some. */
  readonly unchecked?: string | undefined
  /** What the citation says and the file does not confirm. */
  readonly doubts: readonly string[]
  /** What a reader must know in addition. */
  readonly remarks: readonly string[]
}

/** Compare the file, then the words, then the pixels. */
export function compare(
  citation: Citation,
  { file, texts, pixels, holds, parts, unchecked, doubts: others, remarks }: Seen,
): Pick<ReopenedCitation, 'same' | 'reason' | 'checks'> {
  const { regions, madeBy, find, row, heading } = citation
  const asked = find ?? [row ?? [], heading ?? []].flat().join(' > ')
  const missing = unchecked === undefined ? [] : [unchecked]
  const wrong = regions.findIndex(
    (part, i) => part.text !== undefined && texts[i] !== undefined && part.text !== texts[i],
  )
  const hasWords = regions.map(({ text }, i) => !!text && texts[i] !== undefined)
  const compared = wrong >= 0 || hasWords.includes(true)
  const alike = regions.map((part, i) => {
    const now = pixels[i]
    return part.pixels && now ? likeness(part.pixels, now) : undefined
  })
  const checks = {
    file,
    ...(compared ? { words: wrong < 0 } : {}),
    ...(alike.some((one) => one) ? { pixels: alike.every((one) => !one || one === 'same') } : {}),
    ...(holds === false ? { parts: false } : parts === undefined ? {} : { parts }),
  }
  const answer = (same: ReopenedCitation['same'], ...reasons: readonly string[]) => ({
    same,
    reason: reasons.join(' '),
    checks,
  })
  const which = file ? 'The file is the same' : 'This is another file'
  const part = regions[wrong]
  if (part)
    return answer(
      'no',
      `${which}${file ? ', but' : '.'} ${nameOf(part, file)} says ${said(texts[wrong])} there, and the citation says ${said(part.text)}.`,
    )
  if (holds === false)
    return answer(
      'no',
      `${which}. ${find === undefined ? 'The place does not have the names' : 'The citation is for'} ${said(asked)}, and ${find === undefined ? 'it' : 'the place'} says ${said(texts[0])}.`,
    )
  const [place] = alike
  const changed = regions[alike.indexOf('other')]
  if (!file) {
    if (compared)
      return answer(
        'unclear',
        'This is another file with the same words at the same place.',
        ...(changed ? [`${nameOf(changed)} looks different.`] : []),
        'Check that it is the document you mean.',
      )
    if (place === 'other')
      return answer('no', 'This is another file, and the place looks different in it.')
    return answer(
      'unclear',
      place
        ? `This is another file, and the place looks ${place === 'same' ? 'the same' : 'nearly the same'} in it.`
        : 'This is another file, and there is nothing to compare.',
      ...missing,
    )
  }
  const words = compared ? ', and so are the words' : ''
  const close = alike.filter((one) => one === 'close').length
  const doubts = [
    // Another number in small letters gives nearly the same pixels. The words of a found value rule
    // that out. A part that a person chose can also hold a picture, which has no words.
    ...(alike.some((one, i) => one === 'close' && !(asked && hasWords[i]))
      ? [
          'The pixels are only nearly the same. Other small letters or numbers can look like this, so look at the picture.',
        ]
      : []),
    ...missing,
    ...others,
  ]
  if (!place)
    return answer(
      'unclear',
      `The file is the same${words}. The pixels of the place could not be compared.`,
      ...doubts,
    )
  if (changed)
    return answer(
      'unclear',
      `The file is the same, but ${nameOf(changed, true)} does not look as in the citation. Look at the picture.`,
      ...doubts,
    )
  if (doubts.length) {
    const drawn = !words && alike.every((one) => one === 'same') ? ', and so are the pixels' : ''
    return answer('unclear', `The file is the same${words}${drawn}.`, ...doubts)
  }
  const rest = alike.filter((one) => !one).length
  const more = [
    ...(rest ? [`The pixels of ${rest} of ${regions.length} parts could not be compared.`] : []),
    ...remarks,
  ]
  const own = madeBy === thisVersion
  if (close)
    return answer(
      'yes',
      `The file is the same${words}. The pixels of ${close} of ${regions.length} parts are only nearly the same${own ? '' : `, as another version, ${madeBy}, can draw them`}.`,
      ...more,
    )
  const by = own ? '' : ` as with ${madeBy}`
  return answer(
    'yes',
    compared
      ? `The file, the words and the pixels are the same${by}.`
      : `The file and the pixels are the same${by}.`,
    ...more,
  )
}

const said = (text: string | undefined) => (text ? quoted(text) : 'nothing')

/** What a citation of the same file says about itself that is not so. */
export const aboutFile = (
  then: Citation['file'],
  now: Citation['file'],
): Pick<Seen, 'doubts' | 'remarks'> => ({
  doubts:
    then.bytes === now.bytes
      ? []
      : [`The citation gives ${then.bytes} bytes for it, and it has ${now.bytes}.`],
  remarks:
    then.name === now.name || then.name === undefined
      ? []
      : [
          `The citation calls the file ${quoted(then.name)}, and ${now.name === undefined ? 'this one came without a name' : `this one is ${quoted(now.name)}`}.`,
        ],
})
