import { throwIfAborted } from '../abort.ts'
import type { Area } from '../engine/types.ts'
import { quoted } from './choose.ts'
import { type Context, Surroundings } from './context.ts'
import { type Placed, placed } from './direction.ts'
import { type Match, plain, Search } from './match.ts'
import { type Paper, unionOf } from './paper.ts'

/** Places whose row and headings are read. A page of numbers can hold a short one much more often. */
const mostRead = 40
/** Heights of a word within which a word is still near. */
const nearby = 10
/** One word more in the row or a heading makes a place clear. A word that is only close does not. */
export const clear = 2

export interface Place {
  readonly page: number
  readonly match: Match
  readonly context: Context
  /** How well the words of `near` fit: 3 for each in the row, a heading or the title, 1 close by. */
  readonly score: number
  /** Words of `near` that are not around this place. */
  readonly lacking: readonly string[]
  /** Words of `near` that stand close to the table, or in it, and not in the names of this place. */
  readonly outside: readonly string[]
  /** Words of `near` that name another row or column of the same table. */
  readonly elsewhere: readonly string[]
}

/** The words of `near` that a place does not have in its names. */
export type Unmet = Pick<Place, 'lacking' | 'outside' | 'elsewhere'>

/** Whether the words of `near` say another place. A number can be the condition of a test. */
export function isPoor(near: string | undefined, { lacking, outside, elsewhere }: Unmet) {
  if (near === undefined) return false
  const missing = [...lacking, ...elsewhere, ...outside]
  const twice = 2 * missing.length - wantedTerms(near).length
  // Words in the next row or table can be the ones that were meant.
  return missing.some((term) => /\d/u.test(term)) || (outside.length ? twice >= 0 : twice > 0)
}

/** Which words of `near` are missing, and where they stand. */
export function unmetWords({ lacking, outside, elsewhere }: Unmet): readonly string[] {
  const [names, not, out] = [elsewhere, lacking, outside].map((terms) =>
    terms.map(quoted).join(', '),
  )
  return [
    ...(names ? [`Other rows or columns of this table have ${names} in their names.`] : []),
    ...(not ? [`Not around it: ${not}.`] : []),
    ...(out ? [`Not in its row, headings or title: ${out}.`] : []),
  ]
}

export interface Places {
  /** The best one first. */
  readonly places: readonly Place[]
  /** All places with the words, also those that were not read. */
  readonly count: number
  readonly longer: readonly string[]
  readonly searched: readonly number[]
  readonly pagesWithoutWords: readonly number[]
  /** First page whose printed value differs from ActualText. */
  readonly replacedOn?: number
  /** Pages with letters that the file does not name. */
  readonly pagesWithUnknown: readonly number[]
  /** Pages whose words could not be read, for example because of a limit. */
  readonly pagesNotRead: readonly number[]
  /** Pages with a picture that has more words than the file stores. This is empty when a place was found. */
  readonly pagesWithPicture: readonly number[]
  readonly whyNotRead: string | undefined
  /** Pages whose words a function read from the picture, and who did it. */
  readonly pagesFromPicture: readonly number[]
  readonly readBy: string | undefined
}

export interface Hit {
  readonly page: number
  readonly match: Match
  readonly words: readonly Placed[]
}

export const small: ReadonlySet<string> = new Set(
  'a an and are as at be by did do does for from had has have how in is it many much of on or that the there these this those to was were what when where which with'.split(
    ' ',
  ),
)

/** The words of a text without marks, for a comparison. Short codes such as Q2 and 1b stay whole. */
export const termsOf = (text: string) =>
  plain(text).match(
    /(?<![\p{L}\d.,])(?:\p{L}{1,2}\d{1,3}\p{L}?|\d{1,3}[a-f])(?![\p{L}\d]|[.,]\d)|[\p{L}\p{M}]+|\d+(?:[.,]\d+)*/gu,
  ) ?? []

/** The same for words of a file, where the small 2 of CO2 can be a word of its own. */
const storedTerms = (text: string) => {
  const terms = termsOf(text)
  const codes = terms.flatMap((term, i) => {
    const next = terms[i + 1] ?? ''
    return /^\p{L}{1,2}$/u.test(term) && /^\d{1,3}$/u.test(next) ? [term + next] : []
  })
  return [...terms, ...codes]
}

/** Small words that stand in capitals, such as the name of row "A" or of a department "IT". */
function namesIn(text: string): readonly string[] {
  const words = text.match(/[\p{L}\p{M}]+/gu) ?? []
  return words
    .filter(
      (word, i) =>
        small.has(word.toLowerCase()) &&
        word === word.toUpperCase() &&
        // "A fan" starts with a small word too.
        (i > 0 || word.length > 1 || words.length === 1),
    )
    .map((word) => word.toLowerCase())
}

export function wantedTerms(near: string): readonly string[] {
  const all = [...new Set(termsOf(near))]
  const names = /\p{Ll}/u.test(near) ? namesIn(near) : []
  const main = all.filter((term) => !small.has(term) || names.includes(term))
  return main.length ? main : all
}

const isPlural = (many: string, one: string) =>
  one.length > 2 && /\p{L}$/u.test(one) && (many === `${one}s` || many === `${one}es`)
/** "measure" agrees with "measured", and "12" only with "12". */
const agrees = (term: string, word: string) =>
  term === word ||
  isPlural(term, word) ||
  isPlural(word, term) ||
  (Math.min(term.length, word.length) > 3 &&
    !/\d/u.test(term) &&
    (word.startsWith(term) || term.startsWith(word)))

const has = (terms: readonly string[], term: string) => terms.some((word) => agrees(term, word))

/** Chinese and Japanese have no spaces, and a file can store each letter as a word. */
const isAsian = (term: string) => /[\u3040-\u30ff\u3400-\u9fff]/u.test(term)
const joined = (texts: readonly string[]) => plain(texts.join('')).replace(/\s/gu, '')
const holds = (text: string, term: string) =>
  has(storedTerms(text), term) || (isAsian(term) && joined([text]).includes(term))

/** Whether some letters start at a word, and can go on in the next words of its line. */
function startsAt(words: readonly Placed[], from: number, term: string) {
  const line = words[from]?.line
  let text = ''
  for (let i = from; words[i]?.line === line && text.length < term.length; i++)
    text += joined([words[i]?.text ?? ''])
  return text.startsWith(term) || joined([words[from]?.text ?? '']).includes(term)
}

/**
 * How a word of `near` stands around a place. `other`: it names another row or column. `outside`: it is
 * close, but not in the table or not in the names of this place.
 */
export type Fit = 'exact' | 'form' | 'close' | 'outside' | 'other' | 'none' | 'unsaid'

/** "highest" fits "High" only when no other place has the word itself. */
export function scoresOf(fits: readonly (readonly Fit[])[]) {
  const exact = fits[0]?.map((_, term) => fits.some((fit) => fit[term] === 'exact')) ?? []
  const values = { exact: 3, form: 3, close: 1, outside: 1, other: 0, none: 0, unsaid: 0 }
  return fits.map((fit) =>
    fit.reduce((sum, one, term) => sum + (one === 'form' && exact[term] ? 1 : values[one]), 0),
  )
}

/** The words of a match in the order of the page. */
const wordsOf = ({ match, words }: Hit) =>
  match.words.flatMap((index) => {
    const word = words[index]
    return word ? [word] : []
  })

/** Distance on the page in heights of a word. Words in the same line or column are nearer. */
function distance(a: Placed, b: Placed) {
  const across = Math.max(0, b.x - a.x - a.width, a.x - b.x - b.width)
  const down = Math.max(0, b.y - a.y - a.height, a.y - b.y - b.height)
  return (Math.min(across, down) * 4 + Math.max(across, down)) / Math.max(1, a.height)
}

export class Near {
  readonly #terms: readonly string[]
  /** Small words. They count only where they are a name in the table, as in "fan a" for row "A". */
  readonly #small: readonly string[]
  /** Places of each term on a page, so that many hits on one page need one look. */
  readonly #pages = new Map<readonly Placed[], readonly (readonly Placed[])[]>()

  constructor(near: string | undefined) {
    this.#terms = near === undefined ? [] : wantedTerms(near)
    this.#small = [...new Set(termsOf(near ?? ''))].filter((term) => !this.#terms.includes(term))
  }

  #found(words: readonly Placed[]) {
    const known = this.#pages.get(words)
    if (known) return known
    const terms = words.map(({ text }) => termsOf(text))
    const found = this.#terms.map((term) => {
      const asian = isAsian(term)
      return words
        .filter((_, i) => (asian ? startsAt(words, i, term) : has(terms[i] ?? [], term)))
        .slice(0, 500)
    })
    this.#pages.set(words, found)
    return found
  }

  /** A first order without looking at tables: small when all terms are close. */
  rough(hit: Hit) {
    const [first] = wordsOf(hit)
    if (!first) return Infinity
    let sum = 0
    for (const words of this.#found(hit.words)) {
      let least = 500
      for (const word of words) least = Math.min(least, distance(first, word))
      sum += least
    }
    return sum
  }

  fits(hit: Hit, context: Context) {
    const own = new Set(hit.match.words)
    const texts = [context.row, ...context.headings, context.around]
    const around = texts.flatMap(storedTerms)
    const rest = storedTerms(context.rest)
    // "Total revenue" has a word of "the total net income", and "Net income" has more of them.
    // The "profit" of the row "Gross profit" does not count for the column "Profit".
    const rivals = context
      .others()
      .filter(({ text, own, across }) => this.#count(text, across) > this.#count(own, across))
    // A title or a wide heading can name every column, as in "Power and noise". When another name has
    // the word, only a name of this place that is as exact says that it is meant.
    const isOther = (term: string, within: (text: string, term: string) => boolean) =>
      rivals.some(
        ({ text, exact, across }) =>
          within(text, term) && ![...exact, ...across].some((name) => within(name, term)),
      )
    const [first] = wordsOf(hit)
    const small = this.#small.map((term): Fit => {
      if (isOther(term, (name) => namesIn(name).includes(term))) return 'other'
      return context.names.some((name) => namesIn(name).includes(term)) ? 'exact' : 'unsaid'
    })
    const fits = this.#terms.map((term, i): Fit => {
      if (!holds(context.beside, term) && isOther(term, holds)) return 'other'
      if (around.includes(term)) return 'exact'
      if (isAsian(term) && texts.some((text) => joined([text]).includes(term))) return 'exact'
      if (has(around, term)) return 'form'
      if (has(rest, term)) return 'close'
      const close =
        first &&
        this.#found(hit.words)[i]?.some(
          (word) =>
            word.turn === first.turn &&
            !own.has(hit.words.indexOf(word)) &&
            Math.abs(word.y - first.y) < nearby * first.height,
        )
      return close ? (context.table ? 'outside' : 'close') : 'none'
    })
    return [...fits, ...small]
  }

  /** How many words of `near` a name has that the names in the other direction do not have. */
  #count(name: string, across: readonly string[]) {
    const names = namesIn(name)
    return (
      this.#terms.filter((term) => holds(name, term) && !across.some((one) => holds(one, term)))
        .length + this.#small.filter((term) => names.includes(term)).length
    )
  }

  /** The words with some fit. */
  #with = (fits: readonly Fit[], fit: Fit) =>
    [...this.#terms, ...this.#small].filter((_, i) => fits[i] === fit)
  unmet = (fits: readonly Fit[]): Unmet => ({
    lacking: this.#with(fits, 'none'),
    outside: this.#with(fits, 'outside'),
    elsewhere: this.#with(fits, 'other'),
  })
}

/** The words that were looked for, as they stand at one place now. Undefined when they are not there. */
export async function placeAt(paper: Paper, page: number, find: string, area: Area) {
  const grid = await paper.grid(page)
  const { words: stored } = await paper.text(page)
  const words = placed(stored, grid)
  let best: { readonly hit: Hit; readonly shared: number } | undefined
  for (const match of new Search(find).in(words).matches) {
    const hit = { page, match, words }
    const box = unionOf(match.words.flatMap((index) => stored[index] ?? []))
    const shared = box ? sharedBy(box, area) : 0
    if (shared > (best?.shared ?? 0)) best = { hit, shared }
  }
  if (!best) return
  const { match } = best.hit
  const context = await new Surroundings(paper, page, grid, words).of(wordsOf(best.hit))
  return { page, match, context }
}

/** The part of both that they share, from 0 to 1. */
function sharedBy(a: Area, b: Area) {
  const width = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)
  const height = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y)
  if (width <= 0 || height <= 0) return 0
  const both = width * height
  return both / (a.width * a.height + b.width * b.height - both)
}

/** Look for words on all pages, or on one, and read what stands around each place. */
export async function findPlaces(
  paper: Paper,
  find: string,
  {
    near,
    page,
    signal,
  }: {
    readonly near: string | undefined
    readonly page: number | undefined
    readonly signal: AbortSignal | undefined
  },
): Promise<Places> {
  const search = new Search(find)
  const terms = near === undefined ? [] : wantedTerms(near)
  const searched =
    page === undefined ? Array.from({ length: paper.count }, (_, i) => i + 1) : [page]
  const pagesWithoutWords: number[] = []
  let replacedOn: number | undefined
  const pagesWithUnknown: number[] = []
  const pagesNotRead: number[] = []
  const pagesFromPicture: number[] = []
  let pagesWithPicture: readonly number[] = []
  let whyNotRead: string | undefined
  let reader: string | undefined
  const longer = new Set<string>()
  const hits: Hit[] = []
  for (const number of searched) {
    throwIfAborted(signal)
    const { words: stored, unread, readBy, blank, notes } = await paper.text(number)
    if (notes.some((note) => note.includes('ActualText differs'))) replacedOn ??= number
    if (unread !== undefined) {
      pagesNotRead.push(number)
      whyNotRead ??= unread
      continue
    }
    const words = placed(stored, await paper.grid(number))
    if (readBy) {
      pagesFromPicture.push(number)
      reader = readBy
    } else if (!words.length && !blank) pagesWithoutWords.push(number)
    if (words.some(({ text }) => text.includes('\ufffd'))) pagesWithUnknown.push(number)
    const found = search.in(words)
    for (const match of found.matches) hits.push({ page: number, match, words })
    for (const text of found.longer) longer.add(text)
    // The words of a page stay in memory only while a place on it can be chosen.
    if (!found.matches.length) paper.forget(number)
  }
  if (!hits.length) pagesWithPicture = await paper.unreadPictures(searched)
  const around = new Map<number, Surroundings>()
  const compare = new Near(near)
  const read = async (hit: Hit) => {
    throwIfAborted(signal)
    const known = around.get(hit.page)
    const place = known ?? new Surroundings(paper, hit.page, await paper.grid(hit.page), hit.words)
    if (!known) {
      // Drawings of a few pages are enough, because the hits come in the order of the pages.
      if (around.size > 3) around.delete([...around.keys()][0] ?? 0)
      around.set(hit.page, place)
    }
    const context = await place.of(wordsOf(hit))
    return { page: hit.page, match: hit.match, context, fits: compare.fits(hit, context) }
  }
  let seen: Awaited<ReturnType<typeof read>>[] = []
  let scores: readonly number[] = []
  // The same letters count before other forms of them, and these before a number with a sign.
  for (const likeness of ['same', 'form', 'meaning'] as const) {
    let some = hits.filter(({ match }) => match.likeness === likeness)
    if (terms.length && some.length > mostRead) {
      const rough = new Map(some.map((hit) => [hit, compare.rough(hit)]))
      some = some
        .sort((a, b) => (rough.get(a) ?? 0) - (rough.get(b) ?? 0))
        .slice(0, mostRead)
        .sort((a, b) => a.page - b.page)
    }
    for (const hit of some.slice(0, terms.length ? mostRead : 8)) seen.push(await read(hit))
    scores = scoresOf(seen.map(({ fits }) => fits))
    // When a word of `near` is missing around all of them, a looser one can be the right place.
    if (seen.length && !terms.length) break
    if (seen.some(({ fits }) => fits.every((fit) => fit === 'exact' || fit === 'unsaid'))) break
  }
  // A looser one counts only when it has more of these words.
  const bestOf = (likeness: Match['likeness']) =>
    Math.max(0, ...seen.map(({ match }, i) => (match.likeness === likeness ? (scores[i] ?? 0) : 0)))
  const strict = seen[0]?.match.likeness
  if (strict) {
    const most = bestOf(strict)
    const kept = seen.map(
      ({ match }) => match.likeness === strict || bestOf(match.likeness) >= most + clear,
    )
    scores = scores.filter((_, i) => kept[i])
    seen = seen.filter((_, i) => kept[i])
  }
  const places = seen
    .map(
      ({ fits, ...place }, i): Place => ({
        ...place,
        score: scores[i] ?? 0,
        ...compare.unmet(fits),
      }),
    )
    .sort((a, b) => b.score - a.score)
  const best = places[0]?.match.likeness
  return {
    places,
    count: Math.max(places.length, hits.filter(({ match }) => match.likeness === best).length),
    longer: [...longer].slice(0, 5),
    searched,
    pagesWithoutWords,
    ...(replacedOn && { replacedOn }),
    pagesWithUnknown,
    pagesNotRead,
    pagesWithPicture,
    whyNotRead,
    pagesFromPicture,
    readBy: reader,
  }
}

/** A match can lie below a heading printed on another page. Only the joined table can say so. */
export async function earlierHeading(paper: Paper, { page, match, context }: Place) {
  // A heading on the same page is the right one, and it takes long to read the pages before.
  if (page < 2 || context.parts.some(({ role }) => role === 'heading')) return
  const { RunningLines } = await import('./running.ts')
  const { carriedInto, sidesOf } = await import('./table-sides.ts')
  const running = new RunningLines(paper)
  const before = await carriedInto(paper, running, page)
  if (!before || before.turn !== context.turn) return
  const { words, turns, sideOf } = await sidesOf(paper, page, await running.on(page))
  const first = turns.get(context.turn)?.[0]
  if (!first) return
  const { scale, place, all } = await sideOf(context.turn, first)
  const { goOn } = await import('./table-pages.ts')
  const more = goOn(before, place, all)
  if (!more) return
  const { model, joined, goesOn } = more
  const value = model.rows
    .flatMap((row) => row.values)
    .find(({ cell }) =>
      match.words.every((index) => {
        const target = words[index]
        return (
          target &&
          cell.words.some((word) => {
            const own = joined.origins.get(word) ?? word
            return (
              own.line === target.line &&
              own.text === target.text &&
              Math.abs(own.x - target.x * scale) < 1 &&
              Math.abs(own.y - target.y * scale) < 1
            )
          })
        )
      }),
    )
  if (!value) return
  const note = `The table goes on from page ${goesOn.page}.`
  if (!goesOn.isSure)
    return `The table may go on from page ${goesOn.page}. Check the headings there.`
  const { headings } = value.table
  if (
    !goesOn.headingsOn ||
    !headings.length ||
    value.between ||
    !headings.every((cell) => cell.words.every((word) => joined.foreign.has(word)))
  )
    return note
  const name = headings.map((cell) => cell.text).join(' > ')
  return `${note} Check the heading ${quoted(name)} on page ${goesOn.headingsOn}.`
}
