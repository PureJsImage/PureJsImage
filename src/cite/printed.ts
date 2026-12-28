import { quoted } from './choose.ts'
import { type Again, compareValues } from './compare-value.ts'
import type { DecimalMark } from './decimal-mark.ts'
import type { Match } from './match.ts'
import { isQualified, type NumberContext } from './number-context.ts'
import { markOf, possibleMinus, possiblePlus, separateSign } from './number-marks.ts'
import { decimal } from './number-words.ts'
import type { Word } from './paper.ts'
import type { CitedValue, CitedWords } from './types.ts'
import { isUnit, unitOf } from './units.ts'

/** What the words of a place are as a number, or why that is not certain. */
export type Printed = { readonly value: CitedWords } | { readonly why: string } | undefined

const start = 'No number is given: '
/** The note about a text that is no clear number. */
export const noNumber = (text: string, why: string) => `${start}${quoted(text)} ${why}.`
export const isNoNumber = (note: string) => note.startsWith(start)

const signNote = 'Check the sign in the picture.'
const qualified = /^(?:[<>≤≥~≈±∓(] *[$€£¥]? *[.,]?\d|[$€£¥]?\d[\d.,]* *[-+±∓]$)/u
/** The words leave the sign out. In "(30)" or "<5" they show it, so they stay the answer. */
export const isUnclearSign = (note: string) => isNoNumber(note) && note.endsWith(signNote)

export { isUnit }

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

/** A number, a space and a word. A month makes it a date, and one small letter can be a footnote. */
const counted =
  /^([-+\u2212]?)([\d.,]*\d) (?!(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec))(\p{L}[\p{L}/²³]{0,7})$/iu
export function withWord(text: string) {
  const parts = counted.exec(text)
  return parts && !/^\p{Ll}$/u.test(parts[3] ?? '') ? parts : undefined
}

const footnote =
  /^[-+−]?(?:\d[.,\d]*)(?:\s*[a-zA-Z%µμ]+)?\s*([*†‡]+|[a-z]\)|\(\d+\)|\[\d+\]|[¹²³⁰⁴-⁹]+)$/u

/** Point to the line of the note without deciding whether it changes the number. */
function markedLimit(text: string, symbol: string, words: readonly Word[]) {
  const plain = symbol.normalize('NFKC')
  const at = words.findIndex(
    (word, i) =>
      word.line !== words[i - 1]?.line &&
      (word.text === symbol ||
        word.text === plain ||
        word.text === `${plain})` ||
        word.text === `${plain}.`),
  )
  const first = words[at]
  const line =
    first &&
    words
      .slice(at, at + 12)
      .filter((word) => word.line === first.line)
      .map((word) => word.text)
      .join(' ')
  const where =
    first && line && line !== symbol
      ? ` at y=${Math.round(first.y)} on this page, on the line ${quoted(line)}`
      : ' on this page'
  return {
    why: `${start}Check the mark ${quoted(symbol)} after the number in ${quoted(text)}. Look for its note${where}.`,
  }
}

/** Read the whole cell even when the search matched only its digits. */
export function printed(
  find: string,
  match: Match,
  words: readonly Word[],
  facts?: NumberContext,
  decimalMark?: DecimalMark,
  table = false,
): Printed {
  let { text, apart } = match
  const { likeness, raised, words: indexes } = match
  let mark = markOf(words[indexes[0] ?? -1], match)
  const full = facts?.cell
  const longer = full && full.length > text.length && full.includes(text) && isNumeric(plain(text))
  const cell = longer ? full : text
  const symbol = raised ?? footnote.exec(cell)?.[1]
  if (symbol && !/\d\s*(?:[kcmµμn]?m|ft|in)[²³]$/u.test(cell))
    return markedLimit(cell, symbol, words)
  if (longer) {
    if (/^[-+−]/u.test(text) && /\d$/u.test(beside(words, indexes[0], -1)))
      return { why: noNumber(text, 'can be the end of a range') }
    text = full
  }
  let amountText = decimal(plain(withoutBracket(text, words, indexes[0])), indexes, words)
  // The last word can be part of the cell text or just outside it.
  if (table && mark !== possibleMinus) {
    if (apart?.side === 'after' && apart.sign === '+') {
      mark = possiblePlus
      apart = undefined
    } else if (!apart && amountText.endsWith(' +') && words[indexes.at(-1) ?? -1]?.text === '+') {
      amountText = amountText.slice(0, -2)
      mark = possiblePlus
    }
  }
  // A separate sign can also mean an empty cell. Do not compare the bare digits.
  if (apart) return { why: `${noNumber(text, `has ${quoted(apart.sign)} beside it`)} ${signNote}` }
  // A check on the first word sees the dash in a range such as "20 - 23".
  if (mark === separateSign && /\d *[-+±∓] *\d/u.test(amountText)) mark = undefined
  // A plus leaves the amount unchanged. A table can retain it with a warning.
  const plus = mark === possiblePlus && table
  if (plus) mark = undefined
  if (mark === possibleMinus || mark === separateSign || mark === possiblePlus)
    return { why: `${noNumber(text, mark)} ${signNote}` }
  if (qualified.test(amountText)) return { why: noNumber(text, 'is not one plain number') }
  if (!mark && !isNumeric(find === text ? amountText : decimal(plain(find), [], []))) {
    if (longer && isQualified(text)) return { why: noNumber(text, 'is not one plain number') }
    // Tables can infer an unfamiliar unit when it occurs in several cells.
    const word = facts && withWord(text)?.[3]
    if (word) {
      const { why } = unitOf(text, word, facts)
      if (why) return { why: start + why }
    }
    return
  }
  const no = (why: string) => ({ why: noNumber(text, why) })
  if (mark) return no(`${mark}. Look at the picture`)
  if (likeness === 'meaning') return no('can mean something else here')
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
  const after = beside(words, indexes.at(-1), 1)
  const inline =
    rest ||
    currency ||
    (money.test(before) ? before : undefined) ||
    (!longer && isUnit(after) && after !== 'in' && after !== 'A' ? after : undefined)
  const { unit, why } = unitOf(text, inline, facts)
  if (why) return { why: start + why }
  return {
    ...(plus ? { why: signNote } : {}),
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
