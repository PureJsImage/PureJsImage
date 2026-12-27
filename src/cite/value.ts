import type { FormatPlatform } from '../inspect/formats.ts'
import { choiceOf, quoted, whereOf } from './choose.ts'
import { strikeNote } from './crossed.ts'
import { decimalMarkAt } from './decimal-mark.ts'
import { clear, earlierHeading, findPlaces, type Place, type Places, wantedTerms } from './find.ts'
import {
  hasNotes,
  notesOfDrawing,
  notesOfMatch,
  notesOfNear,
  notesOfWords,
  notSeen,
} from './notes.ts'
import { checkGroups, marks } from './number-marks.ts'
import { citePage, outward, pageTokens, withNotes } from './page.ts'
import type { Grid, Paper } from './paper.ts'
import { drawCited } from './picture.ts'
import { printed } from './printed.ts'
import type { Citation, CiteAnswer, CiteOptions } from './types.ts'

const mostCitations = 8
/** Places that a reason describes. All of them are in the citations. */
const mostNamed = 4

/** "pages 1, 2 and 5", with runs as "3 to 9". */
export function pagesOf(pages: readonly number[]) {
  const runs: { from: number; to: number }[] = []
  for (const page of pages) {
    const last = runs.at(-1)
    if (last && page === last.to + 1) last.to = page
    else if (last?.to !== page) runs.push({ from: page, to: page })
  }
  const texts = runs.flatMap(({ from, to }) =>
    to === from ? [`${from}`] : to === from + 1 ? [`${from}`, `${to}`] : [`${from} to ${to}`],
  )
  const shown = texts.length > 12 ? [...texts.slice(0, 11), 'more'] : texts
  const last = shown.pop()
  return `page${pages.length > 1 ? 's' : ''} ${shown.length ? `${shown.join(', ')} and ${last}` : last}`
}

/** Pages whose words were not read, or not all of them. */
export const unreadOf = ({
  pagesNotRead,
  pagesWithPicture,
}: Pick<Places, 'pagesNotRead' | 'pagesWithPicture'>) =>
  [...pagesNotRead, ...pagesWithPicture].sort((a, b) => a - b)

/** Pages whose words cannot answer. */
export function gaps(
  places: Pick<
    Places,
    | 'pagesWithoutWords'
    | 'pagesWithUnknown'
    | 'pagesNotRead'
    | 'pagesWithPicture'
    | 'whyNotRead'
    | 'pagesFromPicture'
    | 'readBy'
  >,
) {
  const { pagesWithoutWords, pagesWithUnknown, pagesNotRead, whyNotRead } = places
  const { pagesFromPicture, readBy, pagesWithPicture } = places
  const without = pagesWithoutWords.length
  const pictured = pagesWithPicture.length
  const unknown = pagesWithUnknown.length
  return [
    ...(whyNotRead === undefined
      ? []
      : [`The words of ${pagesOf(pagesNotRead)} could not be read. ${whyNotRead}`]),
    ...(readBy
      ? [
          `${readBy} read the words of ${pagesOf(pagesFromPicture)} from the picture, and it can miss or misread some. Look at the picture.`,
        ]
      : []),
    ...(without
      ? [
          `${upper(pagesOf(pagesWithoutWords))} ${without > 1 ? 'have' : 'has'} no stored words. Look at the picture, or set "words" to read it.`,
        ]
      : []),
    ...(pictured
      ? [
          `The picture on ${pagesOf(pagesWithPicture)} has words that are not stored. Look at the picture, or set "words" to read it.`,
        ]
      : []),
    ...(unknown
      ? [
          `The file does not name all letters on ${pagesOf(pagesWithUnknown)}, so words can be missing.`,
        ]
      : []),
  ]
}
const upper = (text: string) => text.charAt(0).toUpperCase() + text.slice(1)

/** The file has no such words, or some of its words could not be read. */
function notFound(find: string, places: Places): CiteAnswer {
  const { searched, longer, pagesWithoutWords, pagesNotRead, readBy } = places
  const read = searched.length - pagesWithoutWords.length - pagesNotRead.length
  const where =
    searched.length === 1
      ? `page ${searched[0]}`
      : `the ${read} pages with ${readBy ? '' : 'stored '}words`
  return {
    // A program that reads pictures misses about one number of six.
    found: unreadOf(places).length || readBy || places.replacedOn ? 'unclear' : 'no',
    reason: [
      read
        ? `${quoted(find)} is not in the words of ${where}.`
        : `No words to look for ${quoted(find)} in.`,
      ...(places.replacedOn
        ? [
            `On page ${places.replacedOn} ActualText differs from the printed value. Search for the printed words.`,
          ]
        : []),
      ...(longer.length
        ? [`Longer words contain it: ${longer.map(quoted).join(', ')}. They were not taken.`]
        : []),
      ...gaps(places),
    ].join(' '),
    overviewTokens: 0,
    citations: [],
    pagesWithoutWords,
    pagesNotRead: unreadOf(places),
  }
}

export const listed = (texts: readonly string[], more: number) => {
  const all = [...texts, ...(more > 0 ? [`${more} more`] : [])]
  const last = all.pop()
  return all.length ? `${all.join('; ')}; and ${last}` : `${last}`
}

function judge(
  { find, near }: { readonly find: string; readonly near: string | undefined },
  { places, count }: Places,
  best: Place,
  grids: ReadonlyMap<number, Grid>,
): Pick<CiteAnswer, 'found' | 'reason'> {
  const said = quoted(find)
  const [, second] = places
  const where = whereOf(best)
  const pages = [...new Set(places.map(({ page }) => page))].sort((a, b) => a - b)
  if (best.match.likeness === 'meaning')
    return {
      found: 'unclear',
      reason: `The file says ${quoted(best.match.text)} ${where}, which can mean something else than ${said}.`,
    }
  const terms = near === undefined ? 0 : wantedTerms(near).length
  const missing = [...best.lacking, ...best.elsewhere, ...best.outside]
  // Words in the next row or table can be the ones that were meant.
  const poor = best.outside.length ? 2 * missing.length >= terms : 2 * missing.length > terms
  if (second && (near === undefined || poor || best.score - second.score < clear)) {
    const equal = places.filter(({ score }) => near === undefined || best.score - score < clear)
    const alike = equal.length > 1 && !poor
    const { texts, byWords } = choiceOf(alike ? equal : places, mostNamed, grids)
    const all = `${said} stands at ${count} places${count > places.length ? '' : ` on ${pagesOf(pages)}`}`
    const none = `None of them has ${missing.map(quoted).join(' or ')} around it.`
    const fit =
      near !== undefined && alike ? `, and ${equal.length} of them fit ${quoted(near)}` : ''
    const total = near !== undefined && alike ? equal.length : count
    const next = byWords
      ? `Set "near" to words that only the right one has${pages.length > 1 ? ', or set "page"' : ''}.`
      : 'The words around some of them are the same. Look at the citations, and set "region" to the right place.'
    return {
      found: 'unclear',
      reason: [
        `${all}${fit}: ${listed(texts, total - texts.length)}.`,
        ...(near !== undefined && poor ? [none] : []),
        next,
      ].join(' '),
    }
  }
  if (near !== undefined && (poor || best.elsewhere.length)) {
    const [names, not, out] = [best.elsewhere, best.lacking, best.outside].map((terms) =>
      terms.map(quoted).join(', '),
    )
    return {
      found: 'unclear',
      reason: [
        `${said} stands ${where}.`,
        ...(names ? [`Other rows or columns of this table have ${names} in their names.`] : []),
        ...(not ? [`Not around it: ${not}.`] : []),
        ...(out ? [`Not in its row, headings or title: ${out}.`] : []),
      ].join(' '),
    }
  }
  // A sentence has the number too, and the words that it lacks name another row of a table with it.
  const named = (place: Place) => best.lacking.filter((term) => place.elsewhere.includes(term))
  const table = places.find((place) => named(place).length)
  if (table)
    return {
      found: 'unclear',
      reason: [
        `${said} stands ${where}. Not around it: ${best.lacking.map(quoted).join(', ')}.`,
        `It also stands ${whereOf(table)}.`,
        `Other rows or columns there have ${named(table).map(quoted).join(', ')} in their names.`,
      ].join(' '),
    }
  return {
    found: 'yes',
    reason: `${said} stands ${where}.${second && near !== undefined ? ` It is the best fit for ${quoted(near)} of ${count} places.` : ''}`,
  }
}

/** Find words in a PDF, and cite each place with its row and headings. */
export async function citeValue(
  paper: Paper,
  file: Citation['file'],
  {
    find,
    near,
    page,
  }: {
    readonly find: string
    readonly near: string | undefined
    readonly page: number | undefined
  },
  platform: FormatPlatform,
  options: CiteOptions,
): Promise<CiteAnswer> {
  const { signal } = options
  const found = await checkGroups(paper, await findPlaces(paper, find, { near, page, signal }))
  const [best] = found.places
  const shown = best?.page ?? page ?? 1
  const overviewTokens = pageTokens(await paper.grid(shown), options)
  if (!best) return { ...notFound(find, found), overviewTokens }
  const citations: Citation[] = []
  const grids = new Map<number, Grid>()
  for (const { page: number } of found.places) grids.set(number, await paper.grid(number))
  const planned = found.places.slice(0, mostCitations).map((place) => {
    const grid = grids.get(place.page) ?? { width: 1, height: 1 }
    const parts = place.context.parts.map(({ role, ...area }) => ({ role, ...outward(area, grid) }))
    return { place, parts }
  })
  // One drawing of a page shows the parts of all its citations.
  for (const [number, own] of Map.groupBy(planned, ({ place }) => place.page))
    if (own.length > 1)
      await paper.prepare(
        number,
        own.flatMap(({ parts }) => parts),
        platform,
      )
  for (const { place, parts } of planned) {
    const { page: number, match, context } = place
    const notes = [
      ...notesOfMatch(find, match),
      ...notesOfNear(place),
      ...context.notes,
      ...(!citations.length
        ? await notesOfWords(paper, number, parts)
        : (await hasNotes(paper, number))
          ? [notSeen]
          : []),
    ]
    const {
      madeBy,
      notes: said,
      ...cited
    } = await citePage(
      paper,
      { file, page: number, parts, find, turn: context.turn, notes },
      platform,
    )
    const { words } = await paper.text(number)
    const decimalMark = await decimalMarkAt(paper, number, cited.regions[0], match.text)
    const read = !strikeNote(said) && printed(find, match, words, context.number, decimalMark)
    citations.push({
      ...cited,
      ...(read && 'value' in read ? { value: read.value } : {}),
      notes: read && 'why' in read ? [...said, read.why] : said,
      madeBy,
    })
  }
  const [first, ...others] = citations
  if (!first) return { ...notFound(find, found), overviewTokens }
  const { picture, warnings } = await drawCited(paper, first, platform, options, signal)
  const more = await notesOfDrawing(paper, best.page, first.regions, warnings)
  const text = await paper.text(best.page)
  const word = text.words[best.match.words[0] ?? -1]
  const mark = word && marks.get(word)
  const strike = strikeNote(first.notes)
  const doubt = mark
    ? `It ${mark}. Look at the picture.`
    : text.readBy && (await import('./picture-words.ts')).doubtOf(text, best.match.words, near)
  const answer = judge({ find, near }, found, best, grids)
  const earlier = await earlierHeading(paper, best)
  const judged = earlier ? { ...answer, reason: `${answer.reason} ${earlier}` } : answer
  return {
    ...(strike || (doubt && judged.found === 'yes')
      ? { found: 'unclear', reason: `${judged.reason} ${strike ?? doubt}` }
      : judged),
    picture,
    overviewTokens,
    citations: [withNotes(first, more), ...others],
    pagesWithoutWords: found.pagesWithoutWords,
    pagesNotRead: found.pagesNotRead,
  }
}
