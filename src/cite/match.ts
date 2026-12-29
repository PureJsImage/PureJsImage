import { limitExceeded } from '../errors.ts'
import { isRaised } from './cells.ts'
import type { Placed } from './direction.ts'
import { touching } from './number-words.ts'
import type { Word } from './paper.ts'

/** Words of a page that say what was looked for. */
export interface Match {
  /** Indexes into the words of the page, in reading order. */
  readonly words: readonly number[]
  /** What the file says, with a space between its words. */
  readonly text: string
  /**
   * - `same`: the same letters.
   * - `form`: only case, spaces, dashes, separators or hyphenation differ.
   * - `meaning`: a sign, a comparison or a unit stands next to it, so it can say something else.
   */
  readonly likeness: 'same' | 'form' | 'meaning'
  /** Small raised digits right behind the last word. */
  readonly raised?: string
  readonly mark?: string
  /** Whether the sign check used the vertical rules of the cell. */
  readonly ruled?: boolean
  /** A sign that stands beside the number with a gap. It can also mean an empty cell. */
  readonly apart?: { readonly sign: string; readonly side: 'before' | 'after' }
  /** The words behind an empty check box. They are not chosen. */
  readonly notChosen?: string
}

export interface Found {
  readonly matches: readonly Match[]
  /** Longer numbers and codes that contain the one that was looked for. */
  readonly longer: readonly string[]
}

const dashes = /[\u2010-\u2015\u2212\ufe58\ufe63\uff0d]/gu
const unseen = /[\u00ad\u200b-\u200d\u2060\ufeff]/gu
const space = /[\s\u00a0\u2007\u2009\u202f]+/gu

/** The digits of each script stand in order from zero. */
function digitOf(letter: string) {
  const code = letter.codePointAt(0) ?? 0
  let value = 0
  while (value < 9 && /\p{Nd}/u.test(String.fromCodePoint(code - value - 1))) value++
  return `${value}`
}

/** One spelling for case, width, dashes, quotes, digits and letters that nobody sees. */
export const plain = (text: string) =>
  /\P{ASCII}/u.test(text) ? normalized(text) : text.toLowerCase()

const normalized = (text: string) =>
  text
    .replace(unseen, '')
    // A footnote mark, an exponent or a fraction is not one more digit.
    .replace(/(?<=\d)(?=[\u00b2\u00b3\u00b9\u2070-\u2079\u00bc-\u00be\u2150-\u215e])/gu, '^')
    .normalize('NFKC')
    .replace(/[^\P{Nd}0-9]/gu, digitOf)
    .replace(/\u066b/gu, '.')
    .replace(/\u066c/gu, ',')
    .replace(/\u2044/gu, '/')
    .replace(dashes, '-')
    .replace(/[\u2018\u2019\u02bc]/gu, "'")
    .replace(/[\u201c\u201d]/gu, '"')
    // `text` prints check boxes in this way.
    .replace(/[☑☒]/gu, '[x]')
    .replace(/☐/gu, '[]')
    .toLowerCase()

const isDigit = (letter: string | undefined) =>
  letter !== undefined && letter >= '0' && letter <= '9'
const isLetter = (letter: string | undefined) => letter !== undefined && /\p{L}/u.test(letter)
const isMark = (letter: string | undefined) => letter === '.' || letter === ','
/** What joins two numbers to something else: a time, a date, a fraction, a range or a power. */
const joinedBefore = /\d(?:[-:/'^×·⋅_~\u301c]|\*{1,2}|\.{2,3})$/u
const joinedAfter = /^(?:[-:/'^×·⋅_~\u301c]|\*{1,2}|\.{2,3})\d/u
/** A decimal point of British journals is a raised one. */
const isPoint = (letter: string | undefined) => isMark(letter) || letter === '·'
/** A point is left out, because 23.410 is not 23410. */
const isSeparator = (letter: string | undefined) => letter === ',' || letter === "'"

/** Three digits and no fourth one follow. */
const isGroup = (text: string, at: number) =>
  isDigit(text[at]) && isDigit(text[at + 1]) && isDigit(text[at + 2]) && !isDigit(text[at + 3])
const groups = /(?:\d{3})+(?!\d)/uy
/** One or more groups of three digits follow, such as the end of 1 234 567. */
function areGroups(text: string, at: number) {
  groups.lastIndex = at
  return groups.test(text)
}

/** Work for one page. A page with 200,000 words and a long question stays below it. */
const mostSteps = 20_000_000
const mostMatches = 2000

/** `23.4` and `.38`. */
const isNumber = (text: string, at = 0) =>
  isDigit(text[at]) || (isMark(text[at]) && isDigit(text[at + 1]))

/** What stands before a number and changes it. */
const signs = /^[-+<>≤≥~≈±∓∼≃≅≠≪≫≲≳△▲▽▼]$/u
const money = /[\p{Sc}\s]+$/u
/** `×10³`, `E+03` and other ways to go on with a power of ten. */
const power = /^(?:[x×*·⋅]10(?!\d)|e[-+]?\d|\^)/u
/** How a number goes on in the next word: ` – 45` or ` 1/2`. */
const longerNumber = /^(?:[-~\u301c]|\.{2,3})\d|^±\d|^\d+\/\d{1,2}(?![\d/])/u
/** A number with a unit, and how a unit goes on: `5 m` in `5 m/s`. */
const measure = /\d ?\p{L}{1,4}$/u
const longerUnit = /^[/·⋅]\p{L}/u
/** The 5 of $5M is not 5 dollars. */
const thousands = /^(?:k|mm?|bn?|tn?)(?![\p{L}\d])/u
const ideographs = /[\u3040-\u30ff\u3400-\u9fff]$/u

interface Step {
  /** Words after this one. */
  readonly rest: readonly number[]
  readonly end: number
}

// Each number in a table starts a new search in the same page reading.
function prepare(words: readonly Placed[]) {
  const spelled = words.map(({ text }) => plain(text))
  const follow = followers(words)
  const boxes = new Set(words.flatMap(({ text }, i) => (/^[☐☑☒]$/u.test(text) ? [i] : [])))
  return { spelled, follow, boxes }
}
const prepared = new WeakMap<readonly Placed[], ReturnType<typeof prepare>>()

/**
 * Look for words in the stored words of a page. They can be split or joined in another way there and
 * run over two lines. A number never matches a part of a longer number.
 */
export class Search {
  readonly #query: string
  /** Positions in the query that had a space before them. */
  readonly #breaks: ReadonlySet<number>
  readonly #given: string

  constructor(find: string) {
    this.#given = find.trim().replace(space, ' ')
    const breaks = new Set<number>()
    let query = ''
    for (const part of this.#given.split(' ')) {
      if (query) breaks.add(query.length)
      query += plain(part)
    }
    this.#query = query
    this.#breaks = breaks
  }

  in(words: readonly Placed[]): Found {
    const query = this.#query
    if (!query) return { matches: [], longer: [] }
    let page = prepared.get(words)
    if (!page) {
      page = prepare(words)
      if (words.length <= 6000 && page.spelled.every((word) => word.length <= 256))
        prepared.set(words, page)
    }
    const { spelled, follow, boxes } = page
    /** The words after this one. A check box between two words is passed over, unless it is asked for. */
    const next = (index: number, isBox: boolean) =>
      isBox || !boxes.size
        ? follow(index)
        : follow(index).flatMap((one) =>
            boxes.has(one.word)
              ? follow(one.word).map((after) => ({ ...after, below: after.below || one.below }))
              : [one],
          )
    const known = new Map<number, Step | undefined>()
    const longer = new Set<string>()
    let steps = 0

    /** Whether the query from `at` continues at the start of a word. */
    const from = (index: number, at: number): Step | undefined => {
      const key = index * (query.length + 1) + at
      if (known.has(key)) return known.get(key)
      // A word that leads back to itself never matches.
      known.set(key, undefined)
      const step = along(index, 0, at)
      known.set(key, step)
      return step
    }

    /** Compare a word from one of its letters on. */
    const along = (index: number, start: number, at: number): Step | undefined => {
      const text = spelled[index] ?? ''
      let i = start
      let q = at
      while (q < query.length && i < text.length) {
        if (++steps > mostSteps)
          throw limitExceeded('This page has too many similar words. Look for a longer text.')
        const [a, b] = [text[i], query[q]]
        // Two numbers of the question are not one longer number, unless the second is a group.
        if (
          this.#breaks.has(q) &&
          i > start &&
          isDigit(text[i - 1]) &&
          isDigit(a) &&
          !areGroups(query, q)
        )
          return
        if (a === b) {
          i++
          q++
        } else if (isSeparator(a) && isDigit(text[i - 1]) && isDigit(b) && isGroup(text, i + 1)) i++
        else if (isSeparator(b) && isDigit(query[q - 1]) && isDigit(a) && isGroup(query, q + 1)) q++
        else if (
          isPoint(a) &&
          isPoint(b) &&
          isDigit(text[i - 1]) &&
          isDigit(text[i + 1]) &&
          (a === '·' || !isGroup(text, i + 1))
        ) {
          // A decimal comma or a raised point in place of a point.
          i++
          q++
        } else break
      }
      if (q === query.length)
        return this.#ends(words, spelled, index, i, longer) ? { rest: [], end: i } : undefined
      const hyphen = i === text.length - 1 && text[i] === '-' && isLetter(text[i - 1])
      if (i < text.length && !hyphen) return
      const inNumber = isDigit(text[i - 1]) && isDigit(query[q])
      for (const { word, below, gap } of next(index, query[q] === '[')) {
        const broken = this.#breaks.has(q)
        // A sign stands close to its number. Without a space in the question, a word that is split
        // has a narrow gap, or a line of a script without spaces ends there.
        if (isDigit(query[q]) && signs.test(text) && (below || gap > 0.6)) continue
        if (!broken && !hyphen && (below ? !ideographs.test(text) : gap > (inNumber ? 0.65 : 0.6)))
          continue
        // Digits of two words are one number only in groups of three, and close to each other. Two
        // cells with 12 and 345 are not 12 345.
        const one = areGroups(query, q) && (!broken || /(?<!\d)\d{1,3}$/u.test(query.slice(0, q)))
        const a = words[index],
          b = words[word]
        if (inNumber && !(a && b && touching(a, b)) && (one ? below || gap > 0.65 : !broken))
          continue
        if (hyphen && !below) continue
        const exponent =
          query[q] === '^' &&
          /[x×·⋅*]10$/u.test(query.slice(0, q)) &&
          a &&
          b &&
          b.height < 0.85 * a.height &&
          b.y < a.y
        const rest = from(word, exponent ? q + 1 : q)
        if (rest) return { rest: [word, ...rest.rest], end: rest.end }
      }
      return
    }

    const matches: Match[] = []
    for (let index = 0; index < words.length && matches.length < mostMatches; index++) {
      const text = spelled[index] ?? ''
      for (
        let start = text.indexOf(query[0] ?? '');
        start >= 0;
        start = text.indexOf(query[0] ?? '', start + 1)
      ) {
        const step = along(index, start, 0)
        if (!step) continue
        if (!this.#starts(text, start)) {
          longer.add(words[index]?.text ?? '')
          continue
        }
        matches.push(this.#match(words, spelled, index, start, step))
        break
      }
    }
    return { matches: distinct(matches, words), longer: [...longer].slice(0, 5) }
  }

  /** Whether a match can begin inside of a word. */
  #starts(text: string, start: number) {
    const before = text[start - 1]
    const first = this.#query[0]
    if (before === undefined) return true
    // The minus of `23-45` and of `COVID-19` is no sign.
    if (first && signs.test(first) && isNumber(this.#query, 1))
      return !isDigit(before) && !isLetter(before)
    if (isDigit(first)) {
      if (isDigit(before) || isLetter(before)) return false
      const earlier = text[start - 2]
      if (isSeparator(before) && isDigit(earlier) && isGroup(text, start)) return false
      // `.38` is a number of its own. The point of `No.38` and of dot leaders belongs to the text.
      return !isMark(before) || (earlier !== undefined && /[\p{L}.)\]]/u.test(earlier))
    }
    // `.38` is the same as `0.38` and not as `10.38`.
    // The point of `No.5` belongs to the text.
    if (isNumber(this.#query))
      return !/[\d\p{L}]$/u.test(text.slice(0, start).replace(/(?<![\d\p{L}])0$/u, ''))
    return !(isLetter(first) && (isLetter(before) || isDigit(before)))
  }

  /** Whether a match can end inside of a word. */
  #ends(
    words: readonly Placed[],
    spelled: readonly string[],
    index: number,
    end: number,
    longer: Set<string>,
  ) {
    const text = spelled[index] ?? ''
    const last = this.#query.at(-1)
    const after = text[end]
    let good = true
    if (isDigit(last)) {
      if (isDigit(after)) good = false
      else if ((isSeparator(after) || isMark(after)) && isDigit(text[end + 1])) good = false
      else if (after === 'e' && /^e[-+]?\d/u.test(text.slice(end))) good = false
    } else if (isLetter(last)) good = !isLetter(after) && !isDigit(after)
    if (!good) longer.add(words[index]?.text ?? '')
    return good
  }

  #match(
    words: readonly Placed[],
    spelled: readonly string[],
    index: number,
    start: number,
    { rest, end }: Step,
  ): Match {
    const all = [index, ...rest]
    const text = all.map((i) => words[i]?.text ?? '').join(' ')
    const first = spelled[index] ?? ''
    const last = spelled[all.at(-1) ?? index] ?? ''
    const number = isNumber(this.#query)
    const at = all.at(-1) ?? index
    const digits = isDigit(this.#query.at(-1))
    /** The next word of the line in some direction, when it is close. */
    const beside = (from: number, step: 1 | -1) => {
      const [a, b] = [words[from], words[from + step]]
      return a && b && a.line === b.line && gapOf(a, b) < 0.65 ? from + step : undefined
    }
    // `-$66` and `- 66` are negative too.
    let sign = first.slice(0, start)
    if (isMark(this.#query[0]) && /(?<!\d)0$/u.test(sign)) sign = sign.slice(0, -1)
    sign = sign.replace(money, '')
    let left = index
    while (number && !sign) {
      const previous = beside(left, -1)
      if (previous === undefined) break
      left = previous
      sign = (spelled[previous] ?? '').replace(money, '')
      if (sign && !signs.test(sign)) sign = ''
      if (sign || !/^\p{Sc}+$/u.test(spelled[previous] ?? '')) break
    }
    if (number && signs.test(sign.at(-1) ?? '')) {
      const signed = left === index || !sign ? all : [left, ...all]
      return {
        words: signed,
        text: signed.map((i) => words[i]?.text ?? '').join(' '),
        likeness: 'meaning',
      }
    }
    // What follows, without spaces: ` × 10³` or ` – 45`.
    const follows = [...all]
    let tail = last.slice(end)
    const isMeasure = measure.test(this.#given)
    const goesOn = () =>
      digits ? longerNumber.test(tail) || power.test(tail) : isMeasure && longerUnit.test(tail)
    for (let i = 0; (digits || isMeasure) && i < 3 && !goesOn(); i++) {
      const right = beside(follows.at(-1) ?? at, 1)
      if (right === undefined) break
      follows.push(right)
      tail += spelled[right] ?? ''
    }
    if (goesOn())
      return {
        words: follows,
        text: follows.map((i) => words[i]?.text ?? '').join(' '),
        likeness: 'meaning',
      }
    const joined =
      (number && joinedBefore.test(first.slice(0, start))) ||
      (number && this.#isLoss(words, spelled, [index, start], [at, end])) ||
      (digits &&
        // A letter right after a number can be a unit or the rest of a code.
        ((isLetter(last[end]) && !isUnit(last.slice(end))) ||
          // A part of a time, of a date or of a range is not the whole of it.
          joinedAfter.test(last.slice(end)) ||
          (/\p{Sc}[\d.,' ]*$/u.test(`${first.slice(0, start)}${this.#query}`) &&
            thousands.test(last.slice(end))) ||
          last.slice(end) === '-'))
    if (joined || otherUnit(this.#given, text)) return { words: all, text, likeness: 'meaning' }
    const raised = digits && end === last.length ? raisedBehind(words, at) : undefined
    const apart = number && !start ? signApart(words, index, at) : undefined
    const raw = text.normalize('NFC')
    const notChosen = isNotChosen(words, index)
      ? index
      : rest.find((i) => words[i - 1]?.text === '☐' && !all.includes(i - 1))
    return {
      words: all,
      text,
      likeness: raw.includes(this.#given.normalize('NFC')) ? 'same' : 'form',
      ...(raised === undefined ? {} : { raised }),
      ...(apart === undefined ? {} : { apart }),
      ...(notChosen === undefined
        ? {}
        : {
            notChosen: all
              .slice(all.indexOf(notChosen))
              .map((i) => words[i]?.text ?? '')
              .join(' '),
          }),
    }
  }

  /** Whether brackets can say that an amount is negative. They can be words of their own. */
  #isLoss(
    words: readonly Placed[],
    spelled: readonly string[],
    [index, start]: readonly [number, number],
    [at, end]: readonly [number, number],
  ) {
    let [from, to] = [index, at]
    let before = (spelled[index] ?? '').slice(0, start)
    let after = (spelled[at] ?? '').slice(end)
    const [previous, next] = [words[index - 1], words[at + 1]]
    if (!before && previous?.line === words[index]?.line) before = spelled[--from] ?? ''
    if (!/\)/u.test(after) && next?.line === words[at]?.line) after += spelled[++to] ?? ''
    if (!/^\p{Sc}?\(\p{Sc}?$/u.test(before) || !/^%?\)/u.test(after)) return false
    // A year in brackets is only a year, and in a sentence brackets often hold a remark.
    if (/^(?:19|20)\d\d$/u.test(this.#query)) return false
    return /^\p{Sc}/u.test(before) || alone(words, from, to)
  }
}

/** Whether the words belong to an empty check box. They can stand later in its label. */
function isNotChosen(words: readonly Placed[], index: number) {
  for (let at = index; at > index - 12; at--) {
    const [own, before] = [words[at], words[at - 1]]
    if (!own || /^[☑☒]/u.test(own.text)) return false
    // Nobody needs the note who asks for the empty box itself.
    if (/^[☐□]/u.test(own.text)) return at < index || own.text.length > 1
    if (before?.line !== own.line) return false
    // A box can stand farther away than a word.
    if (!/^[☐□]$/u.test(before.text) && gapOf(before, own) > 1) return false
  }
  return false
}

// In accounts a sign can stand at the left edge of its cell. The unit is the height of a word.
// A drawn border shows the real end of the cell and replaces these limits.
const farthestSign = 6
const farthestAfter = 2
const numeric = /^[$€£¥(+−-]?[.,]?\d/u

// A soft hyphen inside a word can disappear. A separate printed one is a dash.
const signOf = ({ text }: Word) => (text === '\u00ad' ? '-' : plain(text))

/** A dash beyond the aligned right edge can start the next column, even if it is empty. */
function inNextColumn(words: readonly Word[], end: Word, sign: Word, right: number, next?: Word) {
  if (signOf(sign) !== '-' || gapOf(end, sign) < 1 || /^\p{L}/u.test(next?.text ?? '')) return false
  // Before a distant word or sign, the dash needs its own column at the same position.
  const distant = next && gapOf(sign, next) > 2
  const edge = end.x + end.width
  return words.some((word, i) => {
    const other = words[i + 1]
    return (
      word.line !== end.line &&
      other?.line === word.line &&
      Math.abs(word.y - end.y) <= 8 * end.height &&
      Math.abs(word.x + word.width - edge) < 0.15 * end.height &&
      other.x >= sign.x - 0.15 * end.height &&
      other.x < right &&
      /[\p{L}\p{N}]/u.test(other.text) &&
      (!distant || (numeric.test(other.text) && other.x <= sign.x + 0.15 * end.height))
    )
  })
}

/** The nearest word to the left on the page. */
export function leftOf(words: readonly Word[], own: Word) {
  let nearest: Word | undefined
  for (const word of words)
    if (
      word.x + word.width <= own.x &&
      word.x + word.width > (nearest ? nearest.x + nearest.width : -Infinity) &&
      word.y < own.y + own.height &&
      word.y + word.height > own.y
    )
      nearest = word
  return nearest
}

/** The nearest word to the right on the page. A reader can put it on a line of its own. */
export function rightOf(words: readonly Word[], own: Word) {
  let nearest: Word | undefined
  for (const word of words)
    if (
      word.x >= own.x + own.width &&
      word.x < (nearest?.x ?? Infinity) &&
      word.y < own.y + own.height &&
      word.y + word.height > own.y
    )
      nearest = word
  return nearest
}

/** A unit or a percent sign can stand between a number and the sign after it. */
export const isAfterNumber = (text: string) => isUnit(text) || /^[%‰°]$/u.test(text)

/** A cell can stop just short of a separate sign, even when a search includes it. */
export function signApart(
  words: readonly Word[],
  first: number,
  last: number,
  allLines = false,
  left = -Infinity,
  right = Infinity,
): Match['apart'] {
  const own = words[first]
  if (!own) return
  let end = words[last]
  const beside = (word: Word | undefined, at: number) => {
    if (allLines) return word && rightOf(words, word)
    return words[at]?.line === end?.line ? words[at] : undefined
  }
  let after = beside(end, last + 1)
  if (after && after.x < right && isAfterNumber(after.text)) {
    end = after
    last++
    after = beside(end, last + 1)
  }
  if (end && after && after.x + after.width / 2 < right && /^[-+±∓)]$/u.test(signOf(after))) {
    const near = gapOf(end, after) <= farthestAfter
    const next = beside(after, last + 2)
    const isEmpty = (following?: Word) =>
      inNextColumn(words, end, after, right, following) || emptyColumn(words, after, own)
    const isSign =
      right < Infinity && signOf(after) === '-'
        ? near || !isEmpty()
        : near && (!next || gapOf(end, after) <= gapOf(after, next)) && !isEmpty(next)
    if (isSign) return { sign: after.text, side: 'after' }
  }
  return signBefore(words, first, allLines, left)
}

function signBefore(
  words: readonly Word[],
  first: number,
  allLines: boolean,
  left: number,
): Match['apart'] {
  const own = words[first]
  if (!own) return
  let at = first - 1
  while (words[at]?.line === own.line && /^\p{Sc}+$/u.test(words[at]?.text ?? '')) at--
  // Search only needs a hint. Check the whole gap once for each selected reading.
  if (allLines) {
    let edge = left > -Infinity ? left : own.x - farthestSign * own.height
    at = -1
    for (let i = 0; i < words.length; i++) {
      const word = words[i]
      if (
        !word ||
        word.x >= own.x ||
        word.x + word.width < edge ||
        word.y >= own.y + own.height ||
        word.y + word.height <= own.y ||
        /^\p{Sc}+$/u.test(word.text)
      )
        continue
      edge = word.x + word.width
      at = i
    }
  }
  const sign = words[at]
  if (
    !sign ||
    sign.x + sign.width / 2 < left ||
    (!allLines && sign.line !== own.line) ||
    (sign.text !== '(' && !signs.test(signOf(sign)))
  )
    return
  const gap = gapOf(sign, own)
  const near = gap <= farthestSign
  // A far plus leaves the amount as it is.
  if (!near && (left === -Infinity || sign.text === '+')) return
  // A label or a dash in the preceding cell cannot take this sign.
  const before = words[at - 1]
  if (before?.line === sign.line && before.x >= left && gapOf(before, sign) < gap) {
    // A name can end in a dash. Between amounts check the column on either side,
    // since a merged cell can leave a reading on only one of the rows.
    const prior = words[at - 2]
    const amount =
      prior && prior.line === before.line && isUnit(before.text) && gapOf(prior, before) < 0.6
        ? prior
        : before
    if (!numeric.test(amount.text) || emptyColumn(words, sign, amount)) return
  }
  // An outer border can hold several columns, so a far dash can be an empty one of them.
  return (left === -Infinity || !near) && emptyColumn(words, sign, own)
    ? undefined
    : { sign: sign.text, side: 'before' }
}

/** Look for two neighboring rows with both amounts, or headings over both columns. */
export function emptyColumn(words: readonly Word[], sign: Word, own: Word) {
  if (signOf(sign) !== '-') return false
  const over = (a: Word, b: Word) => a.x < b.x + b.width && b.x < a.x + a.width
  const beside = new Map<number, Word>()
  let between = false
  for (const word of words) {
    // Between two amounts the left heading can belong to the first amount.
    if (word.line === own.line && word.x < sign.x && sign.x < own.x)
      between = numeric.test(word.text) || (between && isUnit(word.text))
    if (
      word.line !== own.line &&
      Math.abs(word.y - own.y) <= 8 * own.height &&
      over(word, own) &&
      !over(word, sign)
    )
      beside.set(word.line, word)
  }
  let first: number | undefined
  for (let i = 0; i < words.length; i++) {
    const word = words[i]
    if (!word || over(word, own)) continue
    const neighbor = beside.get(word.line)
    if (!neighbor) continue
    if (
      !between &&
      word.y < own.y &&
      gapOf(word, neighbor) > 1 &&
      gapOf(word, sign) < 0.35 &&
      /^\p{L}/u.test(word.text) &&
      /^\p{L}/u.test(neighbor.text)
    )
      return true
    if (!over(word, sign) || !numeric.test(neighbor.text)) continue
    // A right-aligned dash can stand under the unit of another reading.
    const amount = words[i - 1]
    if (
      !numeric.test(word.text) &&
      !(
        amount &&
        amount.line === word.line &&
        gapOf(amount, word) < 0.6 &&
        numeric.test(amount.text) &&
        !over(amount, own) &&
        /^[\p{L}%/²³]{1,8}$/u.test(word.text)
      )
    )
      continue
    if (first !== undefined && first !== word.line) return true
    first = word.line
  }
  return false
}

const units =
  /^(?:[kmgµμnp]?(?:hz|w|wh|v|va|a|ah|b|bit|bps|s|m|m2|m3|g|l|pa|bar|ohm|ω|f|h|j|n|t)|dbm|dbi|dbc|dbµv|db|cm|mm|km|in|ft|yd|mi|lb|lbs|oz|°c|°f|c|f|k|rpm|ppm|ppb|min|sec|hr|hrs|x|pt|px|eur|usd|psi|mol|cal|kcal)(?![\p{L}\d])/iu
export const isUnit = (rest: string) => units.test(rest)
/** Another case of these letters is only another way to write them. */
const plainUnits =
  /^(?:db.*|mm|k?hz|ghz|kg|km|cm|k?v|k?wh?|rpm|pp[mb]|usd|eur|in|ft|yd|mi|lbs?|oz|psi|hrs?)$/u
/** Another first letter, as in mW and MW, or bits and bytes. Mhz and mL are clear. */
const differs = (a: string, b: string) =>
  a[0] !== b[0] || (/^[kmgt]b$/iu.test(a) && a.at(-1) !== b.at(-1))

/** Units right behind numbers, such as mW in 5 mW. */
const unitsIn = (text: string): readonly string[] =>
  text.normalize('NFKC').match(/(?<=\d ?)\p{L}{1,4}(?!\p{L})/gu) ?? []

/** Whether only the case of a unit differs and makes it another one, as in 5 mW and 5 MW. */
function otherUnit(given: string, text: string) {
  // $5m and $5M are the same amount.
  if (/\p{Sc}/u.test(text)) return false
  const stored = unitsIn(text)
  return unitsIn(given).some((unit) => {
    const lower = unit.toLowerCase()
    if (stored.includes(unit) || !isUnit(unit) || plainUnits.test(lower)) return false
    // Nobody writes mhz to say that it is not MHz.
    if (unit.length > 2 && (unit === lower || unit === unit.toUpperCase())) return false
    return stored.some((other) => other.toLowerCase() === lower && differs(unit, other))
  })
}

/** Whether nothing else but a currency stands in the cell, as in a column of amounts. */
const alone = (words: readonly Placed[], from: number, to: number) => {
  const far = (a: Placed | undefined, b: Placed | undefined) =>
    !a ||
    !b ||
    a.line !== b.line ||
    gapOf(a, b) >= 0.6 ||
    /^\p{Sc}+$/u.test(a.text) ||
    // A footnote mark.
    b.height < 0.8 * a.height
  return far(words[from - 1], words[from]) && far(words[to], words[to + 1])
}

/** A small number that stands higher right behind a word: an exponent or a footnote mark. */
function raisedBehind(words: readonly Placed[], at: number) {
  const own = words[at]
  if (!own) return
  return words.find((word) => isRaised(word, own) && /^\d{1,3}$/u.test(word.text))?.text
}

/** The gap between two words of a line, where 1 is the height of a word. */
const gapOf = (a: Word, b: Word) =>
  Math.max(b.x - a.x - a.width, a.x - b.x - b.width) / Math.max(1e-6, a.height, b.height)

interface Follower {
  readonly word: number
  readonly below: boolean
  readonly gap: number
}

/**
 * The words that can come after a word: the next one of its line, and the first one of the line below
 * when it is the last one of its line or cell.
 */
function followers(words: readonly Placed[]) {
  /** The first word of each piece of a line. */
  const heads: number[] = []
  for (const [index, word] of words.entries()) {
    const before = words[index - 1]
    if (!before || before.line !== word.line || gapOf(before, word) > 1) heads.push(index)
  }
  const tailOf = (head: number) => {
    let last = head
    for (;;) {
      const [a, b] = [words[last], words[last + 1]]
      if (!a || !b || a.line !== b.line || gapOf(a, b) > 1) return last
      last++
    }
  }
  const sorted = heads
    .map((head) => ({ head, tail: tailOf(head) }))
    .flatMap(({ head, tail }) => {
      const [a, b] = [words[head], words[tail]]
      return a && b
        ? [
            {
              head,
              tail,
              y: a.y,
              x0: Math.min(a.x, b.x),
              x1: Math.max(a.x + a.width, b.x + b.width),
            },
          ]
        : []
    })
    .sort((a, b) => a.y - b.y)
  const pieceOf = new Map(sorted.map((piece) => [piece.tail, piece]))
  const belowOf = (index: number) => {
    const piece = pieceOf.get(index)
    const word = words[index]
    if (!piece || !word) return
    let low = 0
    let high = sorted.length
    while (low < high) {
      const middle = (low + high) >> 1
      if ((sorted[middle]?.y ?? 0) <= word.y + 0.5 * word.height) low = middle + 1
      else high = middle
    }
    for (let i = low; i < sorted.length; i++) {
      const other = sorted[i]
      const first = other && words[other.head]
      if (!first || first.y > word.y + 2.2 * word.height) return
      const similar =
        first.turn === word.turn && Math.abs(first.height - word.height) < 0.35 * word.height
      if (similar && other.x0 < piece.x1 && piece.x0 < other.x1) return other.head
    }
    return
  }
  return (index: number): readonly Follower[] => {
    const [a, b] = [words[index], words[index + 1]]
    const list: Follower[] = []
    if (a && b && a.line === b.line) list.push({ word: index + 1, below: false, gap: gapOf(a, b) })
    const below = belowOf(index)
    if (below !== undefined && below !== index) list.push({ word: below, below: true, gap: 1 })
    return list
  }
}

/** Letters that are printed twice for a bold look give one place. */
function distinct(matches: readonly Match[], words: readonly Placed[]) {
  const kept: Match[] = []
  for (const match of matches) {
    const a = words[match.words[0] ?? 0]
    const twice = kept.some((other) => {
      const b = words[other.words[0] ?? 0]
      return (
        a &&
        b &&
        (a === b ||
          (Math.abs(a.x - b.x) < 0.3 * a.height &&
            Math.abs(a.y - b.y) < 0.3 * a.height &&
            a.text === b.text))
      )
    })
    if (!twice) kept.push(match)
  }
  return kept
}
