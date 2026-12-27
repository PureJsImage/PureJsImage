import type { Phrase, Word } from './lines.ts'

/** The lines of a product, from top to bottom. */
export interface Named {
  readonly lines: readonly Phrase[]
}

/** The text without spaces, because programs set them in their own way. */
export const keyOf = (words: readonly Word[]) => words.map(({ text }) => text).join('')

export const currency =
  /[$€£¥₹₽]|\b(?:USD|EUR|GBP|CHF|JPY|CNY|SEK|NOK|DKK|PLN|CZK|CAD|AUD|kr|zł)\b/u
/** A number with a point or comma, such as a price, and a date. */
const amount = /^[^\p{L}\d]*\d[\d ]*(?:[.,'/]\d+)+[^\p{L}\d]*$/u
const digitsIn = (text: string) => text.replace(/\D/gu, '').length

/** `LX5145B`, `P-5171`, `5721-504` and `2722`, but no price, date or `40`. */
const isCode = (text: string) =>
  !amount.test(text) && digitsIn(text) >= (/\p{L}/u.test(text) ? 3 : 4)

export const isValue = ({ text }: Word) => currency.test(text) || amount.test(text)

/** One line, or a line that the writer broke into two or three. A value stands on a line of its own. */
interface Candidate<T> {
  readonly item: T
  readonly words: readonly Word[]
  readonly parts: readonly Phrase[]
  readonly key: string
  readonly shape: string
}

/** The words of a product, each one once, without digits. */
const plain = (text: string) =>
  text
    .toLowerCase()
    .replace(/\d+/gu, '0')
    .replace(/^[^\p{L}0]+|[^\p{L}0]+$/gu, '')

/** Words that many products have, such as `Price:`, `cm` or `stock`. */
function commonWords(items: readonly Named[]) {
  const count = new Map<string, number>()
  for (const { lines } of items)
    for (const word of new Set(lines.flatMap(({ words }) => words.map(({ text }) => plain(text)))))
      count.set(word, (count.get(word) ?? 0) + 1)
  const enough = Math.max(4, 0.3 * items.length)
  return new Set([...count].filter(([, n]) => n >= enough).map(([word]) => word))
}

/** What kind of line it is: common words stay, all other words are equal, and so are all numbers. */
function shapeOf(words: readonly Word[], common: ReadonlySet<string>) {
  const parts: string[] = []
  for (const { text } of words) {
    const own = plain(text)
    const part = isCode(text) ? '#' : common.has(own) || !/\p{L}/u.test(own) ? own : 'a'
    if (part !== 'a' || parts.at(-1) !== 'a') parts.push(part)
  }
  return parts.join(' ')
}

/** The same without the common words, for a line that no other product has in this form. */
const roughly = (shape: string) => shape.replace(/\p{L}+/gu, 'a').replace(/a(?: a)+/gu, 'a')

/** A line of common words and small numbers says something about a product, but does not name it. */
const canName = (shape: string, words: readonly Word[]) =>
  /(?:^| )a(?: |$)/u.test(shape) ||
  (shape.includes('#') && !words.some(({ text }) => currency.test(text)))

function candidatesOf<T extends Named>(items: readonly T[], common: ReadonlySet<string>) {
  const count = new Map<string, number>()
  for (const { words } of items.flatMap(({ lines }) => lines))
    count.set(keyOf(words), (count.get(keyOf(words)) ?? 0) + 1)
  const often = Math.max(2, 0.04 * items.length)
  const isRare = ({ words }: Phrase) => (count.get(keyOf(words)) ?? 0) <= often
  const wide = Math.max(0, ...items.flatMap(({ lines }) => lines.map(({ box }) => box[2])))
  /** The next word did not fit on a line, so the writer broke it there. */
  const goesOn = ({ box: [, , w, h] }: Phrase, next: Phrase | undefined) =>
    !next || w + 0.3 * h + (next.words[0]?.box[2] ?? 0) > 0.85 * wide
  return items.flatMap((item): Candidate<T>[] =>
    item.lines.flatMap((_, at) =>
      [1, 2, 3].flatMap((count) => {
        const parts = item.lines.slice(at, at + count)
        const words = parts.flatMap((part) => part.words)
        if (parts.length < count || !parts.some(isRare)) return []
        if (count > 1 && words.some(isValue)) return []
        if (!parts.every((part, i) => goesOn(part, parts[i + 1]))) return []
        const shape = shapeOf(words, common)
        return canName(shape, words) ? [{ item, words, parts, key: keyOf(words), shape }] : []
      }),
    ),
  )
}

const once = <T>(all: readonly Candidate<T>[]) =>
  new Map(
    [...Map.groupBy(all, ({ key }) => key)].flatMap(([key, [one, ...more]]) =>
      one && !more.length ? [[key, one] as const] : [],
    ),
  )

/** The share of the other words of a product that the other product has too. */
function agreement(one: Candidate<Named>, two: Candidate<Named>) {
  const rest = ({ item, parts }: Candidate<Named>) =>
    item.lines.filter((line) => !parts.includes(line)).flatMap(({ words }) => words)
  const [a, b] = [rest(one), rest(two)]
  if (!a.length || !b.length) return 1
  const left = b.map(({ text }) => text)
  let shared = 0
  for (const { text } of a) {
    const at = left.indexOf(text)
    if (at < 0) continue
    left.splice(at, 1)
    shared++
  }
  return shared / Math.max(a.length, b.length)
}

export interface Pairing<T> {
  readonly partners: ReadonlyMap<T, T>
  /** The line that names a product, also when the other file does not have it. */
  readonly names: ReadonlyMap<T, readonly Phrase[]>
}

/** Such lines are at the wrong products, or many of them changed. */
const leastTrust = 0.25

/**
 * Pairs products by a line that stands once in both files, such as a code. A heading or a price can
 * do so too. The best kind of line is the one whose products have most of their other lines in
 * common.
 */
export function pairNames<T extends Named>(olds: readonly T[], news: readonly T[]): Pairing<T> {
  const common = commonWords([...olds, ...news])
  const [before, after] = [candidatesOf(olds, common), candidatesOf(news, common)]
  const [from, to] = [once(before), once(after)]
  const trusted = (kind: (one: Candidate<T>) => string) => {
    /** The number of products that have such a line. */
    const count = (all: readonly Candidate<T>[]) =>
      new Map(
        [...Map.groupBy(all, kind)].map(([shape, own]) => [
          shape,
          new Set(own.map(({ item }) => item)).size,
        ]),
      )
    const [olds, news] = [count(before), count(after)]
    const sums = new Map<string, number>()
    for (const [key, one] of from) {
      const two = to.get(key)
      if (!two) continue
      const own = 0.2 + 0.8 * agreement(one, two)
      sums.set(kind(one), (sums.get(kind(one)) ?? 0) + own)
    }
    return (one: Candidate<T>) =>
      // A kind that only one or two products have says little.
      (sums.get(kind(one)) ?? 0) /
      (1 + Math.max(olds.get(kind(one)) ?? 0, news.get(kind(one)) ?? 0))
  }
  const [trust, rough] = [trusted(({ shape }) => shape), trusted(({ shape }) => roughly(shape))]
  const best = (all: typeof from, others: typeof from) => {
    const names = new Map<T, Candidate<T>>()
    // Of two lines of one kind, the one that both files have is the name.
    const rank = (one: Candidate<T>) =>
      Math.max(trust(one), 0.9 * rough(one)) + (others.has(one.key) ? 0.001 : 0)
    for (const one of all.values()) {
      const other = names.get(one.item)
      if (rank(one) >= leastTrust && (!other || rank(one) > rank(other))) names.set(one.item, one)
    }
    return names
  }
  const [oldNames, newNames] = [best(from, to), best(to, from)]
  const partners = new Map<T, T>()
  for (const [item, { key }] of oldNames) {
    const [one, two] = [from.get(key), to.get(key)]
    if (one?.item !== item || !two || newNames.get(two.item)?.key !== key) continue
    partners.set(item, two.item).set(two.item, item)
  }
  return {
    partners,
    names: new Map([...oldNames, ...newNames].map(([item, { parts }]) => [item, parts])),
  }
}
