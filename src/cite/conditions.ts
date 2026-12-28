import { isUnit, stepsBetween } from './units.ts'

/** A number with what changes its meaning: "-20 °C" is not "20 °C", and "115 Hz" is not "115 V". */
export interface Amount {
  /** As the text says it, with its sign and unit. */
  readonly text: string
  readonly digits: string
  readonly sign: string
  /** Empty when no unit stands behind it. */
  readonly unit: string
  /** AC or DC right behind the unit. */
  readonly current: string
  /** The other end of a range, as 240 in "100-240 V". */
  readonly end?: string
  readonly from: number
  readonly to: number
}

const names: Readonly<Record<string, string>> = {
  volt: 'V',
  watt: 'W',
  amp: 'A',
  ampere: 'A',
  hertz: 'Hz',
  ohm: 'Ω',
  percent: '%',
}

/** One spelling for dashes, signs in words and units in words. The case stays, because mW is not MW. */
export const spelled = (text: string) =>
  text
    .replace(/[º˚⁰](?=\s?[CF](?!\p{L}))/gu, '°')
    // A small 2 or 3 belongs to the unit or to a power of ten.
    .replace(/[^¹²³⁰-⁹⁺⁻]+/gu, (part) => part.normalize('NFKC'))
    .replace(/[\u2010-\u2015\u2212]/gu, '-')
    .replace(/\+\s?\/\s?-/gu, '±')
    .replace(/[<>]=/gu, (sign) => (sign === '<=' ? '≤' : '≥'))
    .replace(/\b(?:minus|negative)\s+(?=\d)/giu, '-')
    .replace(/\b(?:plus|positive)\s+(?=\d)/giu, '+')
    .replace(
      /\b(?:(less than|below)|(more than|greater than|above)|(at most|up to)|(at least)|(?:not|except|other than)(?: (?:at|for))?)\s+(?=[-+±]?\d)/giu,
      (_, less?: string, more?: string, most?: string, least?: string) =>
        less ? '<' : more ? '>' : most ? '≤' : least ? '≥' : '≠',
    )
    .replace(
      /(?<=\d)\s?[x×·]\s?10(?:\^\s?([-+]?\d+)|([⁺⁻]?[⁰¹²³⁴-⁹]+))/gu,
      (_, typed: string, small = '') =>
        `e${(typed ?? small.normalize('NFKC').replace('\u2212', '-')).replace('+', '')}`,
    )
    .replace(/\b([ad])\.\s?c\b\.?/giu, '$1c')
    .replace(/(?<![\p{L}])([kmµμ]?[VA])[ -]?([ad]c)(?!\p{L})/giu, '$1 $2')
    .replace(
      /(?<=\d[ -]?)(volt|watt|amp|ampere|hertz|ohm|percent)s?(?!\p{L})/giu,
      (_, name: string) => names[name.toLowerCase()] ?? name,
    )
    .replace(
      /(?<=\d\s?)(?:° ?|deg(?:rees?|\.)? ?)(?:(c)(?:elsius)?|f(?:ahrenheit)?)(?!\p{L})/giu,
      (_, c?: string) => (c ? '°C' : '°F'),
    )

/** "5 ghz" is typed for "5 GHz", and "20 C" for "20 °C". */
function unitFrom(text: string) {
  const unit = text.replace(/\.$/u, '')
  if (unit === 'C' || unit === 'F') return `°${unit}`
  if (isUnit(unit)) return unit
  const [, prefix = '', base = ''] = /^([kmgt]?)(hz|v|w)$/iu.exec(unit) ?? []
  if (base.length === 2)
    return `${prefix.toLowerCase().replace(/[mgt]/u, (p) => p.toUpperCase())}Hz`
  if (base) return prefix.toLowerCase() + base.toUpperCase()
  if (/^db[mic]?$/iu.test(unit)) return `dB${unit.slice(2).toLowerCase()}`
  const [above = '', below = ''] = unit.split('/')
  // "115 V/60 Hz" has two conditions, and "W/unit" is one unit that is not known.
  return isUnit(above) && below ? (/^\d/u.test(below) ? above : unit) : ''
}

/** A number or a sign can start here. After another word, a dash only separates. */
const starts =
  /(?:^|[(:=,;@/~]|(?<!\p{L})(?:at|of|to|is|from|and|or|by|for|with|until|near|between))\s*$/iu
/** The number behind these is a name. */
const counts =
  /(?<!\p{L})(?:table|tab|fig(?:ure)?|test|no|nr|run|sample|section|mode|channel|ch|annex|page|step|case|part|item|model|type|class|phase|version|rev|day|grade|level|group|size)s?\.?\s*(?:no\.?\s*|#\s*)?$/iu

function signAt(before: string) {
  // The file can have a sign without saying which one.
  const [all = '', sign = '', gap = ''] = /([-+±<>≤≥≠\ufffd])(\s*)$/u.exec(before) ?? []
  if (sign !== '-') return sign === '+' ? '' : sign
  const text = before.slice(0, before.length - all.length)
  if (gap) return starts.test(text) ? '-' : ''
  return /[\p{L}\p{N}°%)\]]$|\d\s+$/u.test(text) ? '' : '-'
}

/** The numbers of a text that `spelled` made. */
export function amountsIn(text: string): readonly Amount[] {
  const found: Amount[] = []
  const all = [
    ...text.matchAll(
      /(?<![A-Za-z\d_]|\d[.,])(?:(?<![\p{L}\p{N})])\.)?\d+(?:[.,]\d+)*(?:[eE][-+]?\d+(?!\p{L}))?/gu,
    ),
  ]
  for (const { 0: digits, index } of all.reverse()) {
    const [before, after] = [text.slice(0, index), text.slice(index + digits.length)]
    const [behind = '', word = ''] =
      /^[ -]?([%‰]|°?[^\s\d,;:()[\]{}=<>±+~-][^\s,;:()[\]{}=<>±+~-]*)/u.exec(after) ?? []
    // "2 in parallel" has no inches.
    const isIn = word === 'in' && /^\s*\p{L}/u.test(after.slice(behind.length))
    // The letter in "grade 5 A" is a name too.
    const isName = /^\p{L}$/u.test(word) && counts.test(before)
    let unit = isIn || isName ? '' : unitFrom(word)
    // "1b" and "802.11b" are names.
    if (!unit && /^\p{L}/u.test(after)) continue
    let to = index + digits.length + (unit ? behind.replace(/\.$/u, '').length : 0)
    if (unit && word.includes('/') && !unit.includes('/'))
      to = index + digits.length + behind.indexOf('/')
    let current = /^[kmµ]?[VA]$/u.test(unit)
      ? (/^[ -]?(ac\/dc|dc\/ac|[ad]c)(?!\p{L})/iu.exec(text.slice(to))?.[1] ??
        /(?<!\p{L})([ad]c) $/iu.exec(before)?.[1] ??
        '')
      : ''
    let end: string | undefined
    const next = found.at(-1)
    const [joint = '', kind = ''] =
      /^\s*(-|to|through|\.{2,3}|\/|and|or|&|±)\s*[-+]?$/iu.exec(
        next ? text.slice(to, next.from) + (/^[-+]/u.exec(text.slice(next.from))?.[0] ?? '') : '',
      ) ?? []
    const isRange = /^(?:-|to|through|\.+)$/iu.test(kind)
    if (next?.unit && joint && (unit ? isRange && same(unit, next.unit) : !counts.test(before))) {
      // "Fan 3 - 115 V" is a name and a condition, and "100 - 240 V" is a range.
      const isWide = digits.length > 1 && Number(digits) < Number(next.digits)
      if (unit || kind !== '-' || !/\s/u.test(joint) || isWide || starts.test(before)) {
        unit ||= next.unit
        current ||= next.current
        if (isRange) {
          end = next.digits
          to = next.to
          found[found.length - 1] = { ...next, end: digits }
        }
      }
    }
    const sign = signAt(before)
    const from = sign ? before.search(/[-+±<>≤≥≠\ufffd]\s*$/u) : index
    const own = `${sign}${text.slice(index, to)}${current && !end ? ` ${current}` : ''}`
    found.push({
      text: own.trim(),
      digits,
      sign,
      unit,
      current: current.toLowerCase(),
      from,
      to,
      ...(end === undefined ? {} : { end }),
    })
  }
  return found.reverse()
}

const same = (a: string, b: string) => stepsBetween(a, b) === 0
/** "115.0" is 115, and "1,000" is 1000. The point in "1.000" can separate thousands too. */
const numberOf = (digits: string) =>
  /^[1-9]\d{0,2}(?:,\d{3})+(?:\.\d+)?$/u.test(digits)
    ? Number(digits.replaceAll(',', ''))
    : /,|[1-9]\.\d{3}$/u.test(digits)
      ? Number.NaN
      : Number(digits)
const isEqual = (a: string, b: string) => a === b || numberOf(a) === numberOf(b)

/**
 * Whether a text has an amount of a question. `bare`: only its number stands there, so the unit must
 * come from somewhere else.
 */
export function saysAmount(
  found: readonly Amount[],
  asked: Amount,
  all: readonly Amount[],
): 'yes' | 'bare' | 'no' {
  let answer: 'bare' | 'no' = 'no'
  for (const one of found) {
    if (!isEqual(one.digits, asked.digits) || one.sign !== asked.sign) continue
    // One end of a range is another condition than the whole range.
    if (one.end !== undefined && !all.some(({ digits }) => digits === one.end)) continue
    // Without its own "AC", the word can still stand elsewhere, but not behind another amount.
    const current = one.current || (found.some((other) => other.current) ? 'other' : asked.current)
    if (asked.current && !current.includes(asked.current)) continue
    if (!asked.unit || same(asked.unit, one.unit)) return 'yes'
    if (!one.unit) answer = 'bare'
  }
  return answer
}

/** What the text says in place of an amount: the same number with another sign or unit. */
export const insteadOf = (found: readonly Amount[], asked: Amount) =>
  found.find(({ digits }) => isEqual(digits, asked.digits))?.text

/** Other amounts of the same kind, such as "230 V" for "115 V" and for "115 mV". */
export const rivalsOf = (found: readonly Amount[], asked: Amount, all: readonly Amount[]) =>
  asked.unit
    ? found.filter(
        (one) =>
          // "230 V ±10 V" has one voltage.
          one.sign !== '±' &&
          stepsBetween(one.unit, asked.unit) !== undefined &&
          !all.some((other) => saysAmount([one], other, all) === 'yes'),
      )
    : []

const opposites = [
  'ac dc',
  'high low',
  'max min',
  'maximum minimum',
  'on off',
  'open closed',
  'before after',
  'with without',
  'hot cold',
  'wet dry',
  'input output',
  'horizontal vertical',
  'left right',
  'upper lower',
  'inner outer',
  'indoor outdoor',
  'peak average',
  'forward reverse',
  'loaded unloaded',
].map((pair) => pair.split(' '))

const denied = (text: string) =>
  new Set(
    [...text.matchAll(/(?<!\p{L})(?:no|not|non)[ -]+(\p{L}+)/giu)].map(([, word = '']) =>
      word.toLowerCase(),
    ),
  )

/** Pairs of words where the question says one thing and the file the opposite. */
export function against(
  asked: { readonly text: string; readonly terms: readonly string[] },
  file: { readonly text: string; readonly terms: readonly string[] },
): readonly (readonly [string, string])[] {
  const [no, never] = [denied(asked.text), denied(file.text)]
  return asked.terms.flatMap((word) => {
    const pair = opposites.find((one) => one.includes(word))
    const other = pair?.find((one) => one !== word)
    if (
      other &&
      !file.terms.includes(word) &&
      file.terms.includes(other) &&
      !asked.terms.includes(other)
    )
      return [[word, other] as const]
    if (!file.terms.includes(word) || no.has(word) === never.has(word)) return []
    return [no.has(word) ? ([`no ${word}`, word] as const) : ([word, `no ${word}`] as const)]
  })
}
