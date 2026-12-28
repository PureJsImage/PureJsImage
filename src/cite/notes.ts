import type { Area } from '../engine/types.ts'
import { quoted } from './choose.ts'
import type { Unmet } from './find.ts'
import type { Match } from './match.ts'
import type { Part } from './page.ts'
import { type Paper, unionOf } from './paper.ts'

/** Only the first place of an answer is looked at closely. */
export const notSeen =
  'This page has a warning. Cite this place alone, with "near" or "page", to see whether it matters here.'
const notAround = 'Not found around this place: '
const inOthers = 'In the names of other rows or columns: '
const outsideNames = 'Close to this place, but not in its row, headings or title: '
const alsoHere = 'These other conditions stand here too: '

/** What `near` does not confirm. */
export const notesOfNear = ({ lacking, elsewhere, outside, also }: Unmet) =>
  (
    [
      [notAround, lacking],
      [inOthers, elsewhere],
      [outsideNames, outside],
      [alsoHere, also],
    ] as const
  ).flatMap(([start, words]) => (words.length ? [`${start}${words.map(quoted).join(', ')}.`] : []))
/** The words of `near` are not in a citation, so these notes cannot be made again. */
const isAboutSearch = (note: string) =>
  [notAround, inOthers, outsideNames, alsoHere].some((start) => note.startsWith(start))
export const notRead = (reason: string) => `The words of this page could not be read. ${reason}`

export const notesOfMatch = (find: string, { likeness, text, raised, apart, notChosen }: Match) => [
  ...(notChosen
    ? [`The check box before ${quoted(notChosen)} is empty. Look at the picture.`]
    : []),
  ...(likeness === 'same'
    ? []
    : [`Not an exact match for ${quoted(find)}: the file says ${quoted(text)}.`]),
  ...(raised === undefined
    ? []
    : [
        `A small raised ${quoted(raised)} stands behind it, an exponent or a footnote mark. Look at the picture.`,
      ]),
  ...(apart === undefined
    ? []
    : [
        `A ${quoted(apart.sign)} stands ${apart.side} it with a gap. It can belong to the number or mean an empty cell. Look at the picture.`,
      ]),
]

/** What a note is about. Another computer can draw a missing font with other letters. */
const subject = (note: string) =>
  /^(.+?)(?:, so other letters are drawn\. The words are the ones of the file\.|\. It is drawn with [^.]{1,80}\.)$/u.exec(
    note,
  )?.[1] ?? note

/** The value is the one of the file. Only the picture shows other letters or, for a ratio, one channel. */
export const isAboutPicture = (note: string) =>
  subject(note) !== note || note.startsWith('The picture shows ')

/** How the notes of a citation differ from the ones that the file gives now. */
export function compareNotes(then: readonly string[], now: readonly string[]) {
  const [before, after] = [new Set(then.map(subject)), new Set(now.map(subject))]
  const added = now.filter((note) => !before.has(subject(note)))
  const gone = then.filter((note) => note !== notSeen && !after.has(subject(note)))
  const [lost] = gone.filter((note) => !isAboutSearch(note))
  // The words of a search are not in the citation, so this cannot be looked at again.
  const [search] = gone.filter(isAboutSearch)
  return [
    ...(added.length
      ? [
          `The citation lacks ${added.length === 1 ? 'a note' : `${added.length} notes`} of this check.`,
        ]
      : []),
    ...(lost === undefined ? [] : [`Its note ${quoted(lost)} is not confirmed.`]),
    ...(search === undefined ? [] : [`Its note ${quoted(search)} cannot be checked again.`]),
  ]
}

const names: Record<Part['role'], string> = {
  place: 'the place',
  label: 'the row label',
  row: 'the row',
  heading: 'the heading',
  title: 'the title',
  context: 'the name of the group',
}

/** Warnings that say more in other words here, and the ones that do not matter for a citation. */
const known: readonly (readonly [start: RegExp, text: string | undefined])[] = [
  [
    /^Invisible text/u,
    'The words here come from text recognition of a scan and can be wrong. Compare them with the picture.',
  ],
  [
    /^Unknown letter/u,
    'The file does not say what some letters here are. They are � in the words.',
  ],
  [
    /^A complex clip/u,
    'A part here can be cut off or covered in the drawing. Compare the words with the picture.',
  ],
  [/^No text in this area/u, undefined],
  [/^Dense paths/u, undefined],
  [/^Viewers can reverse/u, undefined],
  [/^Check raised or lowered/u, undefined],
]

function reworded(note: string) {
  const plain = note.replace(/^\d+ × /u, '')
  const replaced = /^Font (.+) replaced$/u.exec(plain)
  if (replaced)
    return `The file omits the font ${replaced[1]}, so other letters are drawn. The words are the ones of the file.`
  const drawn = /^(.+) drawn with (.+)$/u.exec(plain)
  if (drawn) return `The file omits the font ${drawn[1]}. It is drawn with ${drawn[2]}.`
  const match = known.find(([start]) => start.test(plain))
  return match ? match[1] : plain
}

/** The warnings that matter, each one once. */
const worded = (warnings: readonly string[]) =>
  new Set(warnings.flatMap((warning) => reworded(warning) ?? []))

/** Name the first part that each warning is about. The place comes first. */
async function located(
  parts: readonly Part[],
  open: Set<string>,
  read: (part: Part) => Promise<readonly string[]>,
) {
  const notes: string[] = []
  for (const part of parts) {
    if (!open.size) break
    // A title says which table it is. No value depends on its letters.
    if (part.role === 'title') continue
    for (const text of worded(await read(part)))
      if (open.delete(text))
        notes.push(part.role === 'place' ? text : `About ${names[part.role]}: ${text}`)
  }
  return notes
}

/** What the words of the parts of a citation need a warning for. */
export async function notesOfWords(paper: Paper, page: number, parts: readonly Part[]) {
  const text = await paper.text(page)
  const { notes, unread } = text
  if (unread !== undefined) return [notRead(unread)]
  const open = worded(notes)
  const places = parts.filter(({ role }) => role === 'place')
  const others = parts.filter(({ role }) => role !== 'place' && role !== 'title')
  const read = (area: Area) => paper.textWarnings(page, area)
  const found = await located(places, open, read)
  const around = open.size ? unionOf(others) : undefined
  // One look at all other parts together often says that there is nothing to tell.
  const near = around ? worded(await read(around)) : new Set<string>()
  const left = new Set([...near].filter((text) => open.has(text)))
  const doubts = text.readBy ? (await import('./picture-words.ts')).notesOfDoubt(text, parts) : []
  return [...found, ...doubts, ...(await located(others, left, read))]
}

/**
 * What the drawing of the parts needs a warning for. `drawn` holds the warnings of one drawing with
 * all parts, so a part is drawn alone only when there is something to tell about it.
 */
export const notesOfDrawing = (
  paper: Paper,
  page: number,
  parts: readonly Part[],
  drawn: readonly string[],
) => located(parts, worded(drawn), (part) => paper.drawingWarnings(page, part))

/** Whether a page has a warning, for places whose parts are not looked at alone. */
export async function hasNotes(paper: Paper, page: number) {
  const { notes } = await paper.text(page)
  const whole = await paper.whole(page)
  return worded([...notes, ...(whole?.notes ?? [])]).size > 0
}
