import { throwIfAborted } from '../abort.ts'
import type { Area } from '../engine/types.ts'
import { invalidInput } from '../errors.ts'
import type { FormatPlatform } from '../inspect/formats.ts'
import { mostNames } from './check.ts'
import { choiceOf, quoted, whereOf } from './choose.ts'
import { words } from './cite.ts'
import { strikeNote } from './crossed.ts'
import { decimalMarkAt } from './decimal-mark.ts'
import { clear, isPoor, Near, scoresOf, type Unmet, unmetWords } from './find.ts'
import { type Asked, closestOf, levelOf } from './fits.ts'
import type { Match } from './match.ts'
import { mostRead, PageNames } from './name-search.ts'
import { isBesideRow } from './name-ties.ts'
import {
  Continuations,
  type Continued,
  continuedCells,
  inContinuation,
  type Named,
  NamedPage,
  type NamedPlace,
  type OnPage,
} from './named-page.ts'
import { mayName } from './names.ts'
import { saysNothing } from './names-notes.ts'
import { hasNotes, notesOfDrawing, notesOfNear, notesOfWords, notSeen } from './notes.ts'
import { citePage, outward, pageTokens, withNotes } from './page.ts'
import { indexFor, namesOnly } from './page-search.ts'
import type { Grid, Paper } from './paper.ts'
import { copyPicture, drawCited } from './picture.ts'
import { printed } from './printed.ts'
import type { Turn } from './turn.ts'
import type { Citation, CiteAnswer, CitedRegion, CiteOptions } from './types.ts'
import { gaps, listed, pagesOf, unreadOf } from './value.ts'

const mostCitations = 8
/** Places that a reason describes. All of them are in the citations. */
const mostNamed = 4
/** Pages with all words of the names. Their tables are looked at. */
const mostPages = 40
/** Pages with some of the names, when no page has a cell for all of them. */
const mostHalf = 6
/** Cells whose surroundings are compared with the words of `near`. */
const mostCompared = 40

const nameOf = (names: readonly string[]) => quoted(names.join(' > '))

type Name = 'find' | 'region' | 'row' | 'heading'
type Names = { readonly [K in Name]?: CiteOptions[K] | undefined }

/** One name, or a list of them from the outer one to the inner one. */
function namesIn(value: unknown, name: string): readonly string[] {
  if (value === undefined) return []
  const list: readonly unknown[] = Array.isArray(value) ? value : [value]
  if (!list.length || list.length > mostNames)
    throw invalidInput(`Set "${name}" to one name, or to a list of 1 to ${mostNames} names.`)
  return list.flatMap((one) => words(one, name) ?? [])
}

/** Wrong options fail before the file is read. */
export function askedOf({ find, region, row, heading }: Names): Asked {
  if (find !== undefined)
    throw invalidInput(
      'Set "find" for a value that you know, or "row" and "heading" for one that you do not know.',
    )
  if (region)
    throw invalidInput('Set "row" or "region", not both. "near" and "page" narrow a search.')
  return { row: namesIn(row, 'row'), heading: namesIn(heading, 'heading') }
}

export interface Searched {
  readonly places: readonly Named[]
  readonly pages: ReadonlyMap<number, NamedPage>
  readonly halves: readonly { readonly page: number; readonly found: OnPage }[]
  readonly searched: readonly number[]
  readonly pagesWithoutWords: readonly number[]
  readonly pagesWithUnknown: readonly number[]
  readonly pagesNotRead: readonly number[]
  /** Pages with a picture that has more words. This is empty when a cell was found. */
  readonly pagesWithPicture: readonly number[]
  readonly whyNotRead: string | undefined
  /** Pages whose words a function read from the picture, and who did it. */
  readonly pagesFromPicture: readonly number[]
  readonly readBy: string | undefined
  /** Pages that have the words and were not looked at. */
  readonly left: number
}

export async function search(
  paper: Paper,
  asked: Asked,
  page: number | undefined,
  signal: AbortSignal | undefined,
): Promise<Searched> {
  const searched =
    page === undefined ? Array.from({ length: paper.count }, (_, i) => i + 1) : [page]
  const pagesWithoutWords: number[] = []
  const pagesWithUnknown: number[] = []
  const pagesNotRead: number[] = []
  const pagesFromPicture: number[] = []
  let whyNotRead: string | undefined
  let reader: string | undefined
  const whole: { readonly number: number; readonly fit: number }[] = []
  const half: number[] = []
  const names = new PageNames(asked)
  for (const number of searched) {
    throwIfAborted(signal)
    const text = await paper.text(number)
    const { words, unread, readBy, blank } = text
    if (unread !== undefined) {
      pagesNotRead.push(number)
      whyNotRead ??= unread
      continue
    }
    if (readBy) {
      pagesFromPicture.push(number)
      reader = readBy
    } else if (!words.length && !blank) pagesWithoutWords.push(number)
    if (words.some(({ text }) => text.includes('\ufffd'))) pagesWithUnknown.push(number)
    const { row, heading } = names.add(number, text)
    if (words.length && row && heading) whole.push({ number, fit: Math.min(row, heading) })
    else if (words.length && ((asked.row.length && row) || (asked.heading.length && heading)))
      half.push(number)
    if (whole.at(-1)?.number !== number) paper.forget(number)
  }
  const pages = new Map<number, NamedPage>()
  const results: { readonly page: number; readonly found: OnPage }[] = []
  const possible = namesOnly.has(paper) && !asked.heading.length && mayName(asked.row)
  const look = async (number: number) => {
    throwIfAborted(signal)
    // Count even a weak match toward the page limit. It can still have no candidate cell.
    if (possible) {
      const text = await paper.text(number)
      const count = text.words.length
      if (!possible(indexFor(text).terms, count > mostRead(count))) {
        paper.forget(number)
        return
      }
    }
    const one = await NamedPage.open(paper, number)
    const found = await one.find(asked)
    results.push({ page: number, found })
    results.sort((a, b) => a.page - b.page)
    pages.set(number, one)
    places = closestOf(results.flatMap(({ found }) => found.both))
    const shown = places.length ? places : results.flatMap(({ found }) => found.other)
    // Keep at most the first answer page and the page being read.
    const kept = shown[0]?.page
    for (const page of pages.keys())
      if (page !== kept) {
        pages.delete(page)
        paper.forget(page)
      }
  }
  let places: readonly Named[] = []
  const isFull = () => places.some((one) => levelOf(one) === 6)
  // A cell with both full names is not on a page that has only parts of them.
  const best = whole.toSorted((a, b) => b.fit - a.fit).filter(({ fit }) => fit > 1)
  const poor = whole.filter(({ fit }) => fit === 1)
  let left = Math.max(0, best.length - mostPages)
  for (const { number } of best.slice(0, mostPages)) await look(number)
  if (!isFull()) {
    const more = Math.max(0, mostPages - best.length)
    for (const { number } of poor.slice(0, more)) await look(number)
    left += Math.max(0, poor.length - more)
  }
  const { starts, targets, first, last } = await names.split(
    paper,
    page,
    new Set(places.filter((one) => levelOf(one) === 6).map((one) => one.page)),
    places.filter((one) => one.empty).map((one) => one.page),
    signal,
  )
  const chain = new Continuations(paper, page === undefined)
  for (let number = first; number <= last; number++) {
    if (number === last && chain.carried?.page !== number - 1) break
    throwIfAborted(signal)
    const before = chain.carried
    if (!starts.has(number) && before?.page !== number - 1) continue
    if (chain.count >= mostPages) {
      left += [...targets].filter((target) => target >= number).length
      break
    }
    const more = await chain.read(number)
    if (more && targets.has(number)) {
      const both = continuedCells(more, asked)
      const old = results.find((one) => one.page === number)
      if (both.length || old) {
        const keep = (one: Named) => !inContinuation(more, one)
        const found: OnPage = {
          rows: [],
          headings: [],
          hasName: !!both.length,
          more: false,
          ...old?.found,
          both: closestOf([...(old?.found.both.filter(keep) ?? []), ...both]),
          other: old?.found.other.filter(keep) ?? [],
        }
        if (old) results.splice(results.indexOf(old), 1)
        results.push({ page: number, found })
      }
    }
    if (!pages.has(number)) paper.forget(number)
  }
  results.sort((a, b) => a.page - b.page)
  places = closestOf(results.flatMap((one) => one.found.both))
  if (!places.length && !results.some(({ found }) => found.other.length))
    for (const number of half.slice(0, mostHalf))
      if (!results.some((one) => one.page === number)) await look(number)
  return {
    places,
    pages,
    halves: results,
    searched,
    pagesWithoutWords,
    pagesWithUnknown,
    pagesNotRead,
    pagesWithPicture: places.length ? [] : await paper.unreadPictures(searched),
    whyNotRead,
    pagesFromPicture,
    readBy: reader,
    left,
  }
}

const unique = (texts: readonly string[]) => [...new Set(texts)]
/** Names of the file, without a last "and", which can stand before the name of an option. */
const some = (texts: readonly string[], most = 8) =>
  [
    ...texts.slice(0, most).map(quoted),
    ...(texts.length > most ? [`${texts.length - most} more`] : []),
  ].join(', ')

/** Say which half of the question the file has. */
function missing(asked: Asked, found: Searched): string {
  const { row, heading } = asked
  const { halves } = found
  const [rows, headings] = [
    halves.flatMap((one) => one.found.rows),
    halves.flatMap((one) => one.found.headings),
  ]
  const where = (cells: readonly Named[]) =>
    pagesOf(unique(cells.map(({ page }) => `${page}`)).map(Number))
  if (row.length && heading.length) {
    if (rows.length && headings.length) {
      const [a, b] = [where(rows), where(headings)]
      return `The row ${nameOf(row)} is on ${a}, and the heading ${nameOf(heading)} is on ${b}. ${a === b ? 'No cell has both names' : 'They are not in one table'}.`
    }
    if (rows.length) {
      const names = unique(
        rows.map(({ table }) => table.headings.map(({ text }) => text).join(' > ')),
      )
      const known = names.filter((name) => name)
      return `The row ${nameOf(row)} is on ${where(rows)}. No heading there says ${nameOf(heading)}.${known.length ? ` The headings of this row are ${some(known)}.` : ' No headings were found there.'}`
    }
    if (headings.length) {
      const names = unique(
        headings.map(({ table }) => table.label.map(({ text }) => text).join(' ')),
      )
      const known = names.filter((name) => name)
      return `The heading ${nameOf(heading)} is on ${where(headings)}. No row there says ${nameOf(row)}.${known.length ? ` The rows are ${some(known)}.` : ''}`
    }
  }
  const named = halves.filter((one) => one.found.hasName).map(({ page }) => page)
  const one = row.length && heading.length ? 'names' : 'name'
  const all = [
    ...(row.length ? [`the row ${nameOf(row)}`] : []),
    ...(heading.length ? [`the heading ${nameOf(heading)}`] : []),
  ].join(' and ')
  return named.length
    ? `No value was found for ${all}. The ${one} ${one === 'name' ? 'stands' : 'stand'} on ${pagesOf(named)}, and no cell there belongs to ${one === 'name' ? 'it' : 'them'}.`
    : `No table was found with ${all}.`
}

/** Where another cell with these names can stand. */
export function open({ left, halves }: Searched): readonly string[] {
  const pages = halves.filter(({ found }) => found.more).map(({ page }) => page)
  const said =
    left === 1
      ? '1 more page has these words and was'
      : `${left} more pages have these words and were`
  return [
    ...(left ? [`${said} not looked at. Set "page".`] : []),
    ...(pages.length
      ? [`Very many cells on ${pagesOf(pages)} have these words, and not all of them were read.`]
      : []),
  ]
}

function notFound(asked: Asked, found: Searched): CiteAnswer {
  const { pagesWithoutWords, readBy } = found
  const pagesNotRead = unreadOf(found)
  const rest = open(found)
  return {
    // A program that reads pictures can miss a name or read another one.
    found: pagesNotRead.length || rest.length || readBy ? 'unclear' : 'no',
    reason: [missing(asked, found), ...rest, ...gaps(found)].join(' '),
    overviewTokens: 0,
    citations: [],
    pagesWithoutWords,
    pagesNotRead,
  }
}

/** What a citation and its explanation need after the page has been searched. */
export type CitationPlace = Pick<NamedPlace, 'page' | 'named' | 'match' | 'drawn' | 'notes'> & {
  readonly context: Pick<
    NamedPlace['context'],
    'parts' | 'turn' | 'number' | 'label' | 'headings' | 'line' | 'row' | 'around'
  >
}

export interface Ranked extends Unmet {
  readonly place: CitationPlace
  readonly score: number
}

/** A place without `near`. */
export const unranked = {
  score: 0,
  lacking: [],
  outside: [],
  elsewhere: [],
  against: [],
  also: [],
} as const

const none: Match = { words: [], text: '', likeness: 'same' }

export function fitsOf(compare: Near, { page, match = none, words, context }: NamedPlace) {
  return compare.fits({ page, match, words }, context)
}

/** Order the places by the words of `near`, as in a search for a value. */
export function ranked(places: readonly NamedPlace[], near: string | undefined): readonly Ranked[] {
  if (near === undefined) return places.map((place) => ({ place, ...unranked }))
  const compare = new Near(near)
  const fits = places.map((place) => fitsOf(compare, place))
  const scores = scoresOf(fits)
  return places
    .map((place, i) => ({ place, score: scores[i] ?? 0, ...compare.unmet(fits[i] ?? []) }))
    .sort((a, b) => b.score - a.score)
}

/** What the place says, and where. */
const said = (place: CitationPlace, where = whereOf(place)) =>
  `${place.named.empty ? 'an empty cell' : quoted(place.named.cell.text)} ${where}`

export function judge(
  { row, heading }: Asked,
  near: string | undefined,
  places: readonly Ranked[],
  count: number,
  grids: ReadonlyMap<number, Grid>,
): Pick<CiteAnswer, 'found' | 'reason'> {
  const [best, second] = places
  if (!best) return { found: 'no', reason: '' }
  const { place } = best
  const { named } = place
  if (second && (near === undefined || best.score - second.score < clear)) {
    const equal = places
      .filter(({ score }) => near === undefined || best.score - score < clear)
      .map(({ place }) => place)
    const total = near === undefined ? count : equal.length
    const { texts, byWords } = choiceOf(equal, mostNamed, grids)
    const cells = texts.flatMap((text, i) => (equal[i] ? said(equal[i], text) : []))
    const pages = [...new Set(equal.map(({ page }) => page))]
    const options = [
      ...(heading.length ? [] : ['set "heading"']),
      ...(row.length ? [] : ['set "row"']),
      ...(byWords ? ['set "near" to words that only the right one has'] : []),
      ...(pages.length > 1 ? ['set "page"'] : []),
    ].join(', or ')
    return {
      found: 'unclear',
      reason: [
        `${total} cells fit${pages.length > 1 ? '' : ` on ${pagesOf(pages)}`}: ${listed(cells, total - cells.length)}.`,
        ...(options ? [`${options[0]?.toUpperCase()}${options.slice(1)}.`] : []),
        ...(byWords
          ? []
          : ['The words around some of them are the same, so look at the citations.']),
      ].join(' '),
    }
  }
  const where = whereOf({ page: place.page, context: place.context })
  if (isPoor(near, best) || best.elsewhere.length)
    return { found: 'unclear', reason: [`${said(place)}.`, ...unmetWords(best)].join(' ') }
  // Words above a column are mostly its wide heading. Words beside a row can be a part of anything.
  const isWeak =
    named.row?.level === 1 && (!named.row.own || (named.row.around.length > 0 && !named.beside))
  const value = named.empty
    ? `The cell ${where} ${place.drawn ? 'has no words' : 'is empty'}.`
    : saysNothing(named.cell.text)
      ? `The cell ${where} says ${quoted(named.cell.text)}, which can mean that it has no value.`
      : `${quoted(named.cell.text)} stands ${where}.`
  if (place.drawn)
    return {
      found: 'unclear',
      reason: `${value} Something is drawn there, so look at the picture.`,
    }
  if (named.shared)
    return {
      found: 'unclear',
      reason: `The row ${nameOf(row)} has no value in this column on ${pagesOf([place.page])}. ${value} It stands beside the name of the group, so it can hold for all rows of it.`,
    }
  if (named.row?.level === 2 && isBesideRow(named, row))
    return {
      found: 'unclear',
      reason: `${value} The name ${nameOf(row)} stands in another line than this value, so it can be the name of another row.`,
    }
  return isWeak
    ? {
        found: 'unclear',
        reason: `${value} Not all words of the question are in the name of this row.`,
      }
    : { found: 'yes', reason: value }
}

const sharedBy = (a: Area, b: Area) =>
  Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)) *
  Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y))

/** The cell of a page that answers the question of a citation, at the place that it names. */
export async function namedAt(
  paper: Paper,
  page: number,
  names: Names,
  area: Area,
  known?: NamedPage,
  from?: number | Continued,
) {
  const asked = askedOf(names)
  const one = known ?? (await NamedPage.open(paper, page))
  const more = typeof from === 'number' ? await new Continuations(paper).through(from, page) : from
  if (from && !more) return
  const { both, other } = more
    ? { both: continuedCells(more, asked), other: [] }
    : await one.find(asked)
  let best: { readonly place: NamedPlace; readonly shared: number } | undefined
  for (const cell of [...both, ...other]) {
    const place = await one.place(cell, asked)
    const shared = Math.max(
      ...place.context.parts.map((part) => (part.role === 'place' ? sharedBy(part, area) : 0)),
    )
    if (shared > (best?.shared ?? 0)) best = { place, shared }
  }
  if (!more && page > 1 && (!best || !both.length)) {
    const result = await search(paper, asked, page, undefined)
    for (const cell of result.places) {
      if (!cell.continued) continue
      const place = await one.place(cell, asked)
      if (place.context.parts.some((part) => part.role === 'place' && sharedBy(part, area) > 0))
        return place
    }
  }
  return best?.place
}

function originsOf({ regions }: Citation) {
  const names = { heading: 'heading', label: 'row name', context: 'group', title: 'title' }
  return regions.flatMap((part) => {
    const { page } = part
    return page && part.role !== 'place' && part.role !== 'row'
      ? [`The ${names[part.role]} stands on page ${page}.`]
      : []
  })
}

/** Read each name on its own page, keeping the order in which the names were given. */
export async function citeParts(
  paper: Paper,
  file: Citation['file'],
  page: number,
  all: readonly CitedRegion[],
  turn: Turn | undefined,
  notesOfPlace: readonly string[],
  { alone, ...names }: Pick<Names, 'row' | 'heading'> & { readonly alone: boolean },
  platform: FormatPlatform,
): Promise<Citation> {
  const grid = await paper.grid(page)
  const parts = all
    .filter((part) => part.page === undefined)
    .map((part) => ({ role: part.role, ...outward(part, grid) }))
  const earlier = all.filter((part) => part.page !== undefined)
  const notes = [
    ...notesOfPlace,
    ...(alone
      ? await notesOfWords(paper, page, parts)
      : (await hasNotes(paper, page))
        ? [notSeen]
        : []),
  ]
  const {
    madeBy,
    notes: own,
    ...cited
  } = await citePage(paper, { file, page, parts, ...names, turn, notes }, platform)
  const other = new Map<Area, CitedRegion>()
  const allNotes = [...own]
  for (const [number, parts] of Map.groupBy(earlier, (part) => part.page)) {
    if (number === undefined) continue
    const previous = await citePage(
      paper,
      {
        file,
        page: number,
        parts,
        ...names,
        turn,
        notes: await notesOfWords(paper, number, parts),
      },
      platform,
    )
    for (const [i, part] of parts.entries()) {
      const region = previous.regions[i]
      if (region) other.set(part, { ...region, page: number })
    }
    allNotes.push(...previous.notes.filter((note) => !allNotes.includes(note)))
  }
  // Keep the order of the names. The outer name of a row can stand on the page before.
  let at = 0
  const regions = all.flatMap((part) => other.get(part) ?? cited.regions[at++] ?? [])
  return { ...cited, regions, notes: allNotes, madeBy }
}

/** The citation of a cell. Only a cell that is looked at `alone` has the warnings for its parts. */
export async function citationOf(
  paper: Paper,
  file: Citation['file'],
  place: CitationPlace,
  names: Pick<Names, 'row' | 'heading'> & { readonly alone: boolean },
  platform: FormatPlatform,
): Promise<Citation> {
  const { page } = place
  const {
    madeBy,
    notes: allNotes,
    ...cited
  } = await citeParts(
    paper,
    file,
    page,
    place.context.parts,
    place.context.turn,
    place.notes,
    names,
    platform,
  )
  const { words } = await paper.text(page)
  const { match } = place
  const read =
    !strikeNote(allNotes) &&
    match &&
    printed(
      match.text,
      match,
      words,
      place.context.number,
      await decimalMarkAt(paper, page, cited.regions[0], match.text),
    )
  return {
    ...cited,
    ...(read && 'value' in read ? { value: read.value } : {}),
    notes: read && 'why' in read ? [...allNotes, read.why] : allNotes,
    madeBy,
  }
}

/** Two ways to ask can show the same place. A job uses one picture size and format. */
async function showCell(
  paper: Paper,
  first: Citation,
  platform: FormatPlatform,
  options: CiteOptions,
) {
  const job = options.fonts ? undefined : namesOnly.get(paper)
  const { page = 1 } = first.picture
  const key = job && JSON.stringify([page, first.turn, first.regions, strikeNote(first.notes)])
  if (job?.last && job.last.key === key) {
    const { picture, more } = job.last
    return { picture: copyPicture(picture), more }
  }
  const regions = first.regions.filter((part) => part.page === undefined)
  const { picture, warnings } = await drawCited(
    paper,
    { ...first, regions },
    platform,
    options,
    options.signal,
  )
  const more = await notesOfDrawing(paper, page, regions, warnings)
  if (job && key && picture.bytes.length <= 1 << 20) job.last = { key, picture, more }
  return { picture, more }
}

/** Find a value in a PDF by the names of its row and its column. */
export async function citeNamed(
  paper: Paper,
  file: Citation['file'],
  asked: Asked,
  { near, page }: { readonly near: string | undefined; readonly page: number | undefined },
  platform: FormatPlatform,
  options: CiteOptions,
): Promise<CiteAnswer> {
  const { signal, row, heading } = options
  const most = near === undefined ? mostCitations : mostCompared
  const found = await search(paper, asked, page, signal)
  const crossed = found.places.length ? [] : found.halves.flatMap((one) => one.found.other)
  const cells = found.places.length ? found.places : crossed
  const shown = cells[0]?.page ?? page ?? 1
  if (!cells.length)
    return {
      ...notFound(asked, found),
      overviewTokens: pageTokens(await paper.grid(shown), options),
    }
  const made: NamedPlace[] = []
  for (const cell of cells.slice(0, most)) {
    throwIfAborted(signal)
    const one = found.pages.get(cell.page) ?? (await NamedPage.open(paper, cell.page))
    made.push(await one.place(cell, asked))
  }
  const places = ranked(made, near)
  const citations: Citation[] = []
  for (const { place } of places.slice(0, mostCitations))
    citations.push(
      await citationOf(paper, file, place, { row, heading, alone: !citations.length }, platform),
    )
  const [first, ...others] = citations
  const [best] = places
  if (!first || !best) return { ...notFound(asked, found), overviewTokens: 0 }
  const grids = new Map<number, Grid>()
  for (const { place } of places) grids.set(place.page, await paper.grid(place.page))
  const { picture, more } = await showCell(paper, first, platform, options)
  const answer = crossed.length
    ? {
        found: 'unclear' as const,
        reason: `Where the row ${nameOf(asked.row)} and the heading ${nameOf(asked.heading)} meet stands ${said(best.place)}. These are other names, so look at the page.`,
      }
    : judge(asked, near, places, cells.length, grids)
  const text = await paper.text(best.place.page)
  const doubt =
    text.readBy &&
    (await import('./picture-words.ts')).doubtOfCell(text, first.regions, best.place.named.empty)
  const compared = near === undefined ? cells.length : mostCompared
  const strike = strikeNote(first.notes)
  const rest = [
    ...(best.place.named.continued?.notes ?? []),
    ...(strike ? [strike] : []),
    ...(doubt ? [doubt] : []),
    ...open(found),
    ...(cells.length > compared
      ? [`Only ${compared} of ${cells.length} cells were compared with "near". Set "page".`]
      : []),
  ]
  return {
    found: rest.length ? 'unclear' : answer.found,
    reason: [answer.reason, ...new Set(citations.flatMap(originsOf)), ...rest].join(' '),
    picture,
    overviewTokens: pageTokens(await paper.grid(best.place.page), options),
    citations: [withNotes(first, [...more, ...notesOfNear(best)]), ...others],
    pagesWithoutWords: found.pagesWithoutWords,
    pagesNotRead: found.pagesNotRead,
  }
}
