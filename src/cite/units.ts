import { isUnit as isKnown, units } from '../pdf-pages/units.ts'
import { quoted } from './choose.ts'
import type { NumberContext } from './number-context.ts'

/** What a rate or a density counts in. */
const over =
  /^(?:[kcmµμn]?m[²³]?|(?:ft|in)[²³]?|[mµμ]?[lL]|[kmµμ]?g|[mµμn]?s|min|h|(?:second|minute|hour|day|week|month|year)s?|[kMG]?Hz|K|°C)$/u
/** Level units with a typed "u" for micro. */
const levels = /^(?:dB[uµμmn]?[VAW]|(?:dB)?u[VAW])$/u

/** "dBµV/m" and "L/min" are each one unit. "N/A", "S/N" and "AC/DC" are none. */
function isRate(text: string) {
  const [above = '', below = '', ...more] = text.split('/')
  return !more.length && over.test(below) && (isKnown(above) || levels.test(above))
}
export const isUnit = (text: string) => isKnown(text) || levels.test(text) || isRate(text)

/** Powers of ten of the prefixes of a unit. */
const prefixes: Readonly<Record<string, number>> = {
  p: -12,
  n: -9,
  µ: -6,
  m: -3,
  c: -2,
  k: 3,
  M: 6,
  G: 9,
  T: 12,
}
/** Units that take a prefix. The longer ones come first. */
const bases = /^([pnµmckMGT]?)(bit\/s|bps|Wh|Hz|Pa|eV|VA|W|V|A|Ω|J|F|H|N|T|S|B|g|s|m|L)$/u

/** One way to write a unit: "KHZ" is "kHz", and the two letters for micro and for ohm are the same. */
function plain(unit: string) {
  const text = unit
    .replace(/\u03bc/gu, 'µ')
    .replace(/\u2126/gu, 'Ω')
    .replace(/^(dB)?u(?=[VAWFHLgms])/u, '$1µ')
    .replace(/\s+/gu, ' ')
    .replace(/^\((.*)\)$|^\[(.*)\]$/u, '$1$2')
    .trim()
  const hertz = /^([kKMG]?)[hH][zZ]$/u.exec(text)?.[1]
  if (hertz !== undefined) return `${hertz.replace('K', 'k')}Hz`
  return text.replace('℃', '°C').replace('℉', '°F')
}

/** The number of steps by ten from one unit to another, or nothing when they are not alike. */
export function stepsBetween(from: string, to: string): number | undefined {
  const [a, b] = [plain(from), plain(to)]
  if (a === b) return 0
  const [first, second] = [a.split('/'), b.split('/')]
  if (first.length === 2 && second.length === 2 && first[1] === second[1])
    return stepsBetween(first[0] ?? '', second[0] ?? '')
  const [one, other] = [bases.exec(a), bases.exec(b)]
  if (!one || !other || one[2] !== other[2]) return
  return (prefixes[one[1] ?? ''] ?? 0) - (prefixes[other[1] ?? ''] ?? 0)
}

/** The heading of a column of units, such as "Unit(s)", "UOM" or "Measurement unit". */
export const unitColumn =
  /^[([]?(?:(?:meas(?:ur(?:ement|ing|ed))?|eng(?:ineering)?|si)\.? )?units?(?:\(s\))?(?: of (?:meas(?:ure(?:ment)?)?\.?|quantity))?[)\]]?:?$|^u\.? ?o\.? ?m\.?$|^u\/m$/iu

const declared =
  /\bunits?\s*[:=]\s*|\b(?:values|readings|numbers|figures|amounts)\b.{0,32}\bin\s+/iu
/** The digits are a part of the value: "×10³", "in thousands" or "tenths of a watt". */
const factor =
  /(?:(?<!\d\s*)[×*]|\bx|(?<=[a-z])x(?=10))\s*\d|\b10\s*[\^⁻⁰-⁹²³]|\b(?:tenths?|hundredths?|thousandths?|millionths?|hundreds|thousands?|millions?|billions?)\b|(?<![\d,.])[’']?000s?\b/iu
const amount =
  /(?:[([]\s*(?:in\s+)?|\bin\s+|[:=]\s*)(\d[\d.,]*)\s*([^\s\d()[\],;:]+?)\.?\s*(?:[)\]]|$)/iu
const tens = /^(?:0[.,]0*1|10+|1(?:[.,]000)+)$/u

/** "(1000 USD)" is a scale. "(6 dB)" and "dBm in 100 kHz" are conditions of a test. */
export function hasScale(text: string, hasUnit = false) {
  if (factor.test(text)) return true
  const [, count = '', unit = ''] = amount.exec(text) ?? []
  if (!isUnit(unit)) return false
  return declared.test(text) || (!hasUnit && tens.test(count) && !unitsIn(text).length)
}

export const declaresUnit = (text: string) => declared.test(text) && unitsIn(text).length > 0

/** What follows a unit in brackets and changes it, as in "(W)/m²", "(W) per hour" or "(W m⁻²)". */
function hasDivisor(text: string) {
  if (!unitsIn(text).length) return false
  if (/[⁻−-][¹²³]|[\p{L}]-[123](?=[\s)\]]|$)/u.test(text)) return true
  return [...text.matchAll(/(?:(^|[^\s/]*)\/|\bper)\s*([^\s()[\],;:]+)/giu)].some(
    ([, above, below = '']) =>
      over.test(below) && !(above && isUnit(`${above.replace(/^[([]+/u, '')}/${below}`)),
  )
}

interface Source {
  readonly unit: string
  readonly place: string
}

/** Compare all the places that give a unit, including a separately cited column. */
export function commonUnit(sources: readonly Source[]) {
  const first = sources[0]
  if (!first) return {}
  const other = sources.find(
    ({ unit }) => unit !== first.unit && stepsBetween(unit, first.unit) !== 0,
  )
  if (other) return { why: `The units disagree. Check ${first.place} and ${other.place}.` }
  return { unit: first.unit }
}

/** Units in brackets, behind a comma or a slash at the end, in a declaration, or as the last word. */
export function unitsIn(text: string) {
  const found = new Set<string>()
  const add = (word: string) => {
    const unit = word.replace(/\.$/u, '')
    if (isUnit(unit) || /^Δ[°℃℉]/u.test(unit)) found.add(unit)
  }
  // "(min)" can say that these are the minimum values, and "(A or B)" names two things.
  // A raised 3 can stand somewhere else for "(ft /s)".
  for (const [, word = '', after = ''] of text.matchAll(
    /[([]\s*(?:in\s+)?([^\s()[\],;:]+)\s*(.?)/giu,
  ))
    if (word !== 'min' && (word.length > 1 ? !/[\d/]/u.test(after) : /^[)\],;]?$/u.test(after)))
      add(word)
  for (const [, word = ''] of text.matchAll(/\b(?:in|units?\s*[:=])\s*([^\s()[\],;:]+)/giu))
    add(word)
  const [, sign, last = ''] = /(,|\s\/|)\s*(\S+)\s*$/u.exec(text) ?? []
  if (sign ? last !== 'min' : isPlain(last) && !/\d\s+\S+\s*$/u.test(text)) add(last)
  return [...found]
}

/** A single capital at the end can be a name, as in "Model A" or "Vitamin A". */
const isPlain = (word: string) => !/^\p{Lu}$/u.test(word) && (units.test(word) || isRate(word))

/** The unit of a number from its cell, its headings and the unit column, or why that is not clear. */
export function unitOf(text: string, inline: string | undefined, facts?: NumberContext) {
  const cell = `the cell ${quoted(text)}`
  const sources: Source[] = inline ? [{ unit: inline, place: cell }] : []
  if (!facts) return commonUnit(sources)
  let issue: string | undefined
  const doubt = (name: string, place: string) => {
    if (hasScale(name, sources.length > 0))
      issue = inline
        ? `Check the scale in ${place} before using ${cell}.`
        : `${quoted(name)} says that this is only a part of the value.`
    else if (hasDivisor(name)) issue = `Check the divisor in ${place} before using ${cell}.`
  }
  for (const name of facts.headings) {
    const place = `the heading ${quoted(name)}`
    for (const unit of unitsIn(name)) sources.push({ unit, place })
    doubt(name, place)
    // "Voltage V" says nothing alone, and it says something beside "45 mV".
    const [, last] = /\s(\p{Lu})\s*$/u.exec(name) ?? []
    if (last && sources.some(({ unit }) => stepsBetween(unit, last)))
      sources.push({ unit: last, place })
  }
  // These can be about other columns. They count when they have the same unit with another prefix.
  const compare = (unit: string | undefined, place: string) => {
    if (unit && sources.some((one) => stepsBetween(one.unit, unit))) sources.push({ unit, place })
  }
  if (facts.column) compare(facts.column, `the unit column ${quoted(facts.column)}`)
  for (const name of facts.titles) {
    const place = `the title or line above the table ${quoted(name)}`
    const [unit, ...others] = unitsIn(name)
    if (!others.length) compare(unit, place)
    doubt(name, place)
  }
  return issue ? { why: issue } : commonUnit(sources)
}
