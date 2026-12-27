import type { Area } from '../engine/types.ts'
import { quoted } from './choose.ts'
import { type Again, compareValues } from './compare-value.ts'
import type { DecimalMark } from './decimal-mark.ts'
import type { Match } from './match.ts'
import { marks } from './number-marks.ts'
import { decimal } from './number-words.ts'
import type { Word } from './paper.ts'
import { wordsIn } from './picture.ts'
import type { CitedRegion, CitedValue, CitedWords } from './types.ts'

/** What the words of a place are as a number, or why that is not certain. */
export type Printed = { readonly value: CitedWords } | { readonly why: string } | undefined

const start = 'No number is given: '
/** The note about a text that is no clear number. */
export const noNumber = (text: string, why: string) => `${start}${quoted(text)} ${why}.`
export const isNoNumber = (note: string) => note.startsWith(start)

/** Units that are clear anywhere. The case counts, because mW is not MW. */
const units =
  /^(?:[%‰°℃℉]|°[CF]|[kKMG]H[zZ]|[mµμnp]C|[kMGTmµμnp]?(?:Hz|W|V|A|Ω|J|Pa|F)|[kMG]?bit\/s|[kMG]bps|[kMGT]i?B|[kMGT]?Wh|dB(?:m|i|c|d|µV|μV|A|C)?|V[AD]C|(?:kilo|centi|milli)?met(?:er|re)s?|inch(?:es)?|feet|miles|hours|minutes|seconds|days|months|years|[kcmµμn]m[²³]?|[kmµμ]?g|[mµμ]?[lL]|[mµμn]s|mmol|kcal|psi|pp[mb]|rpm|kg|lbs?|oz|USD|EUR|GBP|[kcmµμn]?[mg]?\/[kcmµμ]?(?:m[²³]?|[lLgsh])|W\/m[²³]?|W\/kg|V\/m|A\/m|dBm\/[kM]?Hz)$/u
/** Other uses of these are common, so they count only in some places. */
const letters = /^(?:m[²³]?|[shKNTHS]|min|in|ft|yd|mi|cal|bar|mol|[$€£¥])$/u
export const isUnit = (text: string) => units.test(text) || letters.test(text)
const money = /^[$€£¥]$/u

/** Sign, currency, sign, digits, power of ten, space, rest. */
const parts =
  /^([-+]?)([$€£¥]?) ?([-+]?)([\d.,]*\d)(e[-+]?\d{1,3})?( ?)([^\d\s]\S*?)??[.,;:*†‡]*$/iu
const plain = (text: string) =>
  text
    .replace(/[\u2010-\u2015\u2212]/gu, '-')
    .replace(/\s+/gu, ' ')
    .trim()

/** Someone looks for a number, and not for a name or a sentence that has one. */
function isNumeric(text: string) {
  const rest = (parts.exec(text) ?? [])[7]
  return /^[^\p{L}]*\d[^\p{L}]*$/u.test(text) || (parts.test(text) && (!rest || isUnit(rest)))
}

/** The heading says that its column holds thousands or a power of ten of the value. */
const factor =
  /[×x*]\s*10|\b10\s*[\^⁻⁰-⁹²³]|\b(?:thousands?|millions?|billions?)\b|(?<![\d,.])[’']?000s?\b/iu

const marked = {
  '.': /^(?:0|[1-9]\d*|[1-9]\d{0,2}(?:,\d{3})+)?(?:\.\d+)?$/u,
  ',': /^(?:0|[1-9]\d*|[1-9]\d{0,2}(?:\.\d{3})+)?(?:,\d+)?$/u,
}

/**
 * The digits as JavaScript reads them, or why they are not clear. `mark` is the decimal mark when
 * other numbers of the table or the page show it.
 */
export function digitsOf(
  text: string,
  mark?: DecimalMark,
): { readonly digits: string } | { readonly why: string } {
  if (mark && marked[mark].test(text))
    return { digits: text.replaceAll(mark === '.' ? ',' : '.', '').replace(',', '.') }
  const isGrouped = /^[1-9]\d{0,2}(?:,\d{3})+(?:\.\d+)?$/u.test(text)
  // The dot of 1.234 can separate thousands. The dots of 0.385 and of 1234.567 cannot.
  if (/^[1-9]\d{0,2}\.\d{3}$/u.test(text))
    return { why: 'has a decimal point or a dot for thousands' }
  if (/^(?:0|[1-9]\d*)?(?:\.\d+)?$/u.test(text)) return { digits: text }
  if (isGrouped && (text.includes('.') || text.indexOf(',') !== text.lastIndexOf(',')))
    return { digits: text.replaceAll(',', '') }
  if (/^\d+,\d+$/u.test(text)) return { why: 'has a decimal comma or a comma for thousands' }
  return { why: 'is not one plain number' }
}

/** The unit of a heading: the only one in brackets, or behind a comma at its end, or its last word. */
function unitOf(heading: string) {
  const inside = [...heading.matchAll(/[([]\s*([^()[\]]{1,16}?)\s*[)\]]/gu)].map(
    ([, text = '']) => text,
  )
  // "(min)" can say that these are the minimum values.
  const [unit, ...others] = inside.filter((text) => isUnit(text) && text !== 'min')
  if (inside.length) return others.length ? undefined : unit
  const [, comma, word = ''] = /(,?)\s*(\S+)\s*$/u.exec(heading) ?? []
  return units.test(word) && (comma || !/^\p{Lu}$/u.test(word)) ? word : undefined
}

/** The next word of the line in some direction, when it is close. */
function beside(words: readonly Word[], index: number | undefined, step: 1 | -1) {
  if (index === undefined) return ''
  const [a, b] = [words[index], words[index + step]]
  if (!a || !b || a.line !== b.line) return ''
  const gap = Math.max(
    Math.max(a.x, b.x) - Math.min(a.x + a.width, b.x + b.width),
    Math.max(a.y, b.y) - Math.min(a.y + a.height, b.y + b.height),
  )
  return gap < 0.6 * Math.min(a.width, a.height) ? b.text.replace(/[.,;:)]+$/u, '') : ''
}

/** "(limit: 45.0 W)" ends with a bracket that is no part of its number. */
function withoutBracket(text: string, words: readonly Word[], first: number | undefined) {
  const line = words[first ?? -1]?.line
  if (line === undefined || !/^[^([]*[)\]][.,;:]*$/u.test(text)) return text
  const before = words
    .slice(0, first)
    .map((word) => (word.line === line ? word.text : ''))
    .join(' ')
  return /[([][^)\]]*$/u.test(before) ? text.replace(/[)\]][.,;:]*$/u, '') : text
}

/** Read the words of a match as a number. What can have two meanings has none. */
export function printed(
  find: string,
  match: Match,
  words: readonly Word[],
  regions: readonly (Area & Pick<CitedRegion, 'role'>)[],
  decimalMark?: DecimalMark,
): Printed {
  const textsOf = (role: CitedRegion['role']) =>
    regions.flatMap((part) =>
      part.role === role
        ? wordsIn(words, part)
            .map(({ text }) => text)
            .join(' ')
        : [],
    )
  return numberIn(find, match, words, textsOf, decimalMark)
}

/** The same when the texts of the headings and of the title are known. */
export function numberIn(
  find: string,
  { text, likeness, raised, apart, words: indexes, mark }: Match,
  words: readonly Word[],
  textsOf: (role: 'heading' | 'title') => readonly string[],
  decimalMark?: DecimalMark,
): Printed {
  const first = words[indexes[0] ?? -1]
  mark ??= first && marks.get(first)
  const amountText = decimal(plain(withoutBracket(text, words, indexes[0])), indexes, words)
  if (!mark && !isNumeric(find === text ? amountText : decimal(plain(find), [], []))) return
  const no = (why: string) => ({ why: noNumber(text, why) })
  if (mark) return no(`${mark}. Look at the picture`)
  if (likeness === 'meaning') return no('can mean something else here')
  if (raised !== undefined || apart !== undefined) return no('has another mark beside it')
  const [, sign = '', currency = '', inner = '', amount = '', power = '', gap = '', rest = ''] =
    parts.exec(amountText) ?? []
  // The A of 23A can be a part of a name.
  const isName = !gap && /^[A-Z]$/u.test(rest) && !/^[VW]$/u.test(rest)
  if (!amount || (sign && inner) || (rest && (currency || isName || !isUnit(rest))))
    return no('is not one plain number')
  const before = beside(words, indexes[0], -1)
  if (sign && /\d$/u.test(before)) return no('can be the end of a range')
  const read = digitsOf(amount, decimalMark)
  if ('why' in read) return no(read.why)
  const { digits } = read
  if (digits.replace('.', '').replace(/^0+/u, '').length > 15) return no('has too many digits')
  const value = Number(`${sign || inner}${digits}${power}`)
  if (!Number.isFinite(value) || (value === 0 && /[1-9]/u.test(digits)))
    return no('is outside the range of JavaScript numbers')
  const headings = textsOf('heading')
  const times = [...headings, ...textsOf('title')].find((text) => factor.test(text))
  if (times !== undefined)
    return { why: `${start}${quoted(times)} says that this is only a part of the value.` }
  const after = beside(words, indexes.at(-1), 1)
  const [above, ...others] = new Set(headings.flatMap((heading) => unitOf(heading) ?? []))
  const unit =
    rest ||
    currency ||
    (money.test(before) ? before : undefined) ||
    // "5 in" and "2023 A" can go on as a sentence.
    (isUnit(after) && after !== 'in' && after !== 'A' ? after : undefined) ||
    (others.length ? undefined : above)
  return {
    value: {
      kind: 'words',
      value,
      ...(unit ? { unit } : {}),
    },
  }
}

/** Read the number of a page again. `now` is left out when its words could not be compared. */
export function printedAgain(then: CitedValue | undefined, now: Printed): Again | undefined {
  if (!then) return
  const unsure = (doubt: string): Again => ({ wrong: [], doubts: [doubt] })
  if (then.kind !== 'words')
    return unsure(
      `"kind" is ${quoted(then.kind)} in the citation, and a page of a PDF has only "words".`,
    )
  if (!now) return unsure('"value" is not checked, because no number was looked for here.')
  if ('why' in now) return unsure(`"value" is not confirmed. ${now.why}`)
  return { value: now.value, ...compareValues(then, now.value) }
}
