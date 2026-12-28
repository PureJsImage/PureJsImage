import { small, termsOf } from './find.ts'
import { plain } from './match.ts'

/** How the names of a cell answer the names that someone asked for. */
export interface Fit {
  /** Asked words that no name of the cell has. */
  readonly missing: readonly string[]
  /** Words in brackets of the question, such as a unit, that the cell does not have. */
  readonly without: readonly string[]
  /** Asked words that stand beside or above the cell, and not in its names. */
  readonly around: readonly string[]
  /** Asked words that stand for a longer or another form, as "max." for "maximum". */
  readonly loose: readonly string[]
  /** Words of the names that were not asked for, without units in brackets. */
  readonly extra: readonly string[]
  /** Asked words that the names have themselves, without those in brackets. */
  readonly own: number
  /** The names say the same as the question, or only leave out its brackets, or have more of them. */
  readonly full: boolean
  /** The same with capital and small letters. */
  readonly exact: boolean
  /**
   * How far the names answer the question.
   *
   * - 3: they are the question.
   * - 2: they have all of its words, and more.
   * - 1: a word stands in another form or only around the names, or a number was not asked for.
   * - 0: a word is missing.
   */
  readonly level: 0 | 1 | 2 | 3
}

const asian = /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/u
const brackets = /[([\uff08][^()[\]\uff08\uff09]*[)\]\uff09]/gu
/** Letters and digits only, with the signs that change a number. */
const squeezed = (text: string) => plain(text).replace(/[^\p{L}\p{M}\p{N}\p{S}%#+/<>.,-]/gu, '')
const bare = (text: string) => squeezed(text.replace(brackets, ' '))

/** Marks that tell two names apart: G' is not G''. */
const marksOf = (text: string) =>
  (
    text
      .normalize('NFKC')
      .replace(/[\u2032\u2019]/gu, "'")
      .replace(/[\u2033"]/gu, "''")
      .match(/[%#]|(?<=\p{L})'+(?!\p{L})/gu) ?? []
  ).join('')

/** The signs of a text: "-3 dB" is another row than "+3 dB", and "D+" another one than "D-". */
function signsOf(text: string) {
  const signs = new Map<string, string>()
  for (const [, word = '', sign = ''] of plain(text).matchAll(/(\p{L}+)([-+])(?![\p{L}\d])/gu))
    signs.set(word, sign)
  for (const [, sign = '', number = ''] of plain(text).matchAll(
    /(?<![\p{L}\d)\]])\s?([-+<>\u2264\u2265\u00b1]=?)?\s?(?<![\d.,])(\d+(?:[.,]\d+)*)/gu,
  ))
    signs.set(number, sign)
  return signs
}

/** Short forms that leave out the second letter. */
const known: Readonly<Record<string, string>> = {
  no: 'number',
  nr: 'number',
  qty: 'quantity',
  wt: 'weight',
  ht: 'height',
  hr: 'hour',
}
/** "avg." for "average": the letters come in the same order, from the first two on. */
function shortens(short: string, long: string) {
  if (known[short] === long) return true
  if (short.length < 2 || short.length >= long.length || short.slice(0, 2) !== long.slice(0, 2))
    return false
  let at = 0
  for (const letter of long) if (letter === short[at]) at++
  return at === short.length
}

const isPlural = (many: string, one: string) =>
  one.length > 2 && /\p{L}$/u.test(one) && (many === `${one}s` || many === `${one}es`)

interface Term {
  readonly text: string
  /** A point stands behind it, so it can be a short form. */
  readonly pointed: boolean
}
const termsIn = (text: string): readonly Term[] => {
  const all = plain(text)
  return termsOf(text).map((term) => ({ text: term, pointed: all.includes(`${term}.`) }))
}

/** "5 GHz" is "5GHz", and a file can store the small 2 of "m\u00b2" as a word of its own. */
function glued(text: string, other: readonly Term[]): readonly Term[] {
  const all = plain(text)
  const result: Term[] = []
  for (const term of termsIn(text)) {
    const before = result.at(-1)?.text ?? ''
    const whole = before + term.text
    const isPair =
      /^(?:\p{L}+\d+|\d+\p{L}+)$/u.test(whole) &&
      all.includes(`${before} ${term.text}`) &&
      other.some(({ text }) => text === whole)
    if (isPair && before) result.pop()
    result.push(isPair ? { ...term, text: whole } : term)
  }
  return result
}

type Likeness = 'same' | 'form' | 'none'
function likeness(asked: Term, word: Term): Likeness {
  const [a, b] = [asked.text, word.text]
  if (a === b) return 'same'
  if (/\d/u.test(a) || /\d/u.test(b)) return 'none'
  if (isPlural(a, b) || isPlural(b, a)) return 'form'
  const [short, long] = a.length < b.length ? [asked, word] : [word, asked]
  if (short.text.length > 2 && long.text.startsWith(short.text)) return 'form'
  return short.pointed && shortens(short.text, long.text) ? 'form' : 'none'
}

/** Compare names. `around` are the words beside or above the cell. They count less than its names. */
export function fitOf(
  asked: readonly string[],
  names: readonly string[],
  around: readonly string[] = [],
): Fit {
  const question = asked.join(' ')
  const name = names.join(' ')
  // "Power (dBm)" can be "Power" in the file, but no "Power (W)". A number in brackets always counts.
  const hasBrackets = !!name.match(brackets)
  const optional = new Set(
    (hasBrackets ? [] : (question.match(brackets) ?? []))
      .flatMap((text) => termsOf(text))
      .filter((term) => !/\d/u.test(term)),
  )
  const own = glued(name, termsIn(question))
  const outside = new Set(
    glued(question.replace(brackets, ' '), termsIn(name)).map(({ text }) => text),
  )
  let others: readonly Term[] | undefined
  const [askedSigns, ownSigns] = [signsOf(question), signsOf(name)]
  const letters = squeezed(name)
  const taken = new Set<string>()
  let count = 0
  const result = {
    missing: [] as string[],
    without: [] as string[],
    around: [] as string[],
    loose: [] as string[],
  }
  const inBrackets = new Set((name.match(brackets) ?? []).flatMap((text) => termsOf(text)))
  const wanted = glued(question, termsIn(name)).filter(
    ({ text }, i, all) => all.findIndex((one) => one.text === text) === i,
  )
  // "From" and "To" can be the names of two columns.
  const asNames = new Set(
    asked.flatMap((part) => {
      const terms: readonly string[] = termsOf(part)
      // The A of "Pump A" tells it from pump B, and is no article.
      const [letter] = /(?<=[\p{L}\d)] )[A-Z](?=[,;:)]|$)/u.exec(part.trim()) ?? []
      if (letter) return [letter.toLowerCase()]
      return terms.every((term) => small.has(term)) ? terms : []
    }),
  )
  const isMain = (text: string) => !small.has(text) || asNames.has(text)
  const main = wanted.filter(({ text }) => isMain(text))
  for (const term of main.length ? main : wanted) {
    const best = (words: readonly Term[]) => {
      let found: Likeness = 'none'
      for (const word of words) {
        const like = likeness(term, word)
        if (like === 'none') continue
        if (words === own) taken.add(word.text)
        if (like === 'same' || found === 'none') found = like
      }
      return found
    }
    let like = best(own)
    if (like === 'none' && asian.test(term.text) && letters.includes(term.text)) like = 'same'
    if (like !== 'none' && askedSigns.has(term.text)) {
      const [a = '', b = ''] = [askedSigns.get(term.text), ownSigns.get(term.text)]
      if (a && b && a !== b) {
        result.missing.push(term.text)
        continue
      }
      if (a !== b) like = 'form'
    }
    if (like === 'form') result.loose.push(term.text)
    if (like !== 'none') {
      if (outside.has(term.text) || !outside.size) count++
      continue
    }
    others ??= around.flatMap(termsIn)
    if (best(others) !== 'none') result.around.push(term.text)
    else if (optional.has(term.text) && !outside.has(term.text)) result.without.push(term.text)
    else result.missing.push(term.text)
  }
  const extra = [...new Set(own.map(({ text }) => text))].filter(
    (text) => !taken.has(text) && !small.has(text) && !inBrackets.has(text),
  )
  const full =
    !!name &&
    (squeezed(question) === letters ||
      (!question.match(brackets) && !!bare(name) && squeezed(question) === bare(name)))
  // Without letters and digits, as in "%", only the same text will do.
  const isNothing = !wanted.length && !full
  const { missing, around: far, loose, without } = result
  const isFit = !isNothing && !missing.length && count > 0
  const isWeak =
    far.length + loose.length + without.length > 0 || extra.some((one) => /\d/u.test(one))
  // The same words in another order.
  const smallOf = (terms: readonly Term[]) =>
    [...new Set(terms.map(({ text }) => text).filter((text) => small.has(text)))].sort().join(' ')
  const exact =
    full &&
    question.normalize('NFKC').replace(/\s/gu, '') === name.normalize('NFKC').replace(/\s/gu, '')
  const isSame =
    isFit &&
    (exact || letters.length > 2) &&
    !isWeak &&
    !extra.length &&
    marksOf(question) === marksOf(name) &&
    smallOf(wanted) === smallOf(own)
  // "f" and "F" are two names. A name that has other words is not the one with those around it.
  const isOther = far.length > 0 && extra.length > 0
  const isAlike = full && marksOf(question) === marksOf(name) && (exact || letters.length > 2)
  return {
    ...result,
    missing: isNothing ? [question] : full ? [] : missing,
    extra: full ? [] : extra,
    own: count,
    full,
    exact,
    level: isAlike || isSame ? 3 : full ? 2 : !isFit || isOther ? 0 : isWeak ? 1 : 2,
  }
}

/**
 * For names made of letters, a digit joined to a word cannot help. Either the
 * whole name fits (even in pieces) or each required term occurs on the page.
 * A dense page can warn about too many cells with even one matching term.
 */
export function mayName(row: readonly string[]) {
  const name = row.join(' ')
  if (!/^[a-zA-Z ./]+$/u.test(name)) return
  const wanted = termsIn(name)
  if (!wanted.length) return
  const main = wanted.filter(({ text }) => !small.has(text))
  const required = main.length ? main : wanted
  const full = plain(name).replace(/[^a-z]/gu, '')
  return (terms: readonly string[], partial: boolean) => {
    // A cell can start or end with a fragment of the name. Words can be out of order.
    if (terms.some((word) => full.startsWith(word)) && terms.some((word) => full.endsWith(word)))
      return true
    // Allow a point after every word. The cell decides if it is a short form.
    const has = (term: Term) =>
      terms.some(
        (text) => term.text[0] === text[0] && likeness(term, { text, pointed: true }) !== 'none',
      )
    return partial ? wanted.some(has) : required.every(has)
  }
}
