import { isUnit, units } from '../pdf-pages/units.ts'
import { quoted } from './choose.ts'
import type { NumberContext } from './number-context.ts'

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
  const [one, other] = [bases.exec(a), bases.exec(b)]
  if (!one || !other || one[2] !== other[2]) return
  return (prefixes[one[1] ?? ''] ?? 0) - (prefixes[other[1] ?? ''] ?? 0)
}

export const unitColumn = /^units?(?: of (?:measure(?:ment)?|quantity))?$/iu

/** A scale or a divisor changes what the digits measure. */
export const declaration =
  /\bunits?\s*[:=]|\b(?:values|readings|numbers|results|figures|measurements|amounts)\b.{0,32}\bin\b/iu
export const factor =
  /(?:[×*]|\bx|(?<=[a-z])x(?=10))\s*\d|(?:[([]|\bunits?\s*[:=]|\bin\b)\s*\d+(?:[.,]\d+)?\s+\p{L}|\b10\s*[\^⁻⁰-⁹²³]|\b(?:tenths?|hundredths?|thousandths?|millionths?|hundreds?|thousands?|millions?|billions?)\b|(?<![\d,.])[’']?000s?\b/iu
const divisor = /\/|\bper\b|[⁻−-][¹²³]/iu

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

/** Units in brackets, after a comma, in a declaration or at the end of a heading. */
export function namedUnits(text: string) {
  const found: string[] = []
  for (const [, word = ''] of text.matchAll(
    /(?:[([,]|\b(?:in\b|units?\s*[:=]))\s*([^\s()[\],;:]+)/giu,
  )) {
    const unit = word.replace(/\.$/u, '')
    if ((isUnit(unit) && unit !== 'min') || /^Δ[°℃℉]/u.test(unit)) found.push(unit)
  }
  const words = text.trim().split(/\s+/u)
  const last = words.at(-1) ?? ''
  const before = words.at(-2) ?? ''
  // "Model A" names a model. "At 230 V" gives the test conditions.
  const label =
    /^(?:model|type|serial|group|class|version|code|id|part|table|column|test|case|section|appendix|phase)$/iu
  if (
    units.test(last) &&
    !found.includes(last) &&
    !/\d$/u.test(before) &&
    !(label.test(before) && /^\p{Lu}$/u.test(last))
  )
    found.push(last)
  return found
}

export function unitOf(text: string, inline: string | undefined, facts?: NumberContext) {
  const cell = `the cell ${quoted(text)}`
  const sources: Source[] = inline ? [{ unit: inline, place: cell }] : []
  let issue: string | undefined
  const check = (name: string, where: string, column = false) => {
    const place = `${where} ${quoted(name)}`
    if (factor.test(name))
      issue = sources.length
        ? `Check the scale in ${place} before using ${sources[0]?.place}.`
        : `${quoted(name)} says that this is only a part of the value.`
    const names = column ? [name] : namedUnits(name)
    if (!names.length && declaration.test(name) && !issue)
      issue = `Check the unit in ${place} before using ${cell}.`
    if (
      divisor.test(name) &&
      (names.length ||
        declaration.test(name) ||
        /[([][^)\]]{0,32}\/|\bper\s+\p{L}|\b\w+\/\w+[²³]/iu.test(name))
    )
      issue = `Check the divisor in ${place} before using ${cell}.`
    for (const unit of names) sources.push({ unit, place })
  }
  if (facts) {
    for (const heading of facts.headings) check(heading, 'the heading')
    for (const title of facts.titles) check(title, 'the title or line above the table')
    for (const name of facts.columns) check(name, 'the unit column', true)
  }
  if (inline && divisor.test(inline)) issue = `Check the divisor in ${cell} before comparing.`
  if (issue) return { why: issue }
  return commonUnit(sources)
}
