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

/** Move the point of a number by some places. The digits stay, so nothing is rounded twice. */
export function moved(value: number | string, steps: number): number | string {
  if (!steps) return value
  const amount = decimal(value)
  if (!amount) return value
  const exact = `${amount.digits}e${amount.power + steps}`
  const number = Number(exact)
  return compareNumbers(number, exact) === 0 ? number : exact
}

/** A finite sample or an exact integer, as digits times a power of ten. */
function decimal(value: number | string) {
  const match = /^([+-]?)(\d+)(?:\.(\d+))?(?:e([+-]?\d{1,3}))?$/iu.exec(String(value))
  if (!match || match[0].length > 64) return
  const [, sign, whole, fraction = '', power = '0'] = match
  return { digits: BigInt(`${sign}${whole}${fraction}`), power: Number(power) - fraction.length }
}

export function compareNumbers(left: number | string, right: number | string) {
  const a = decimal(left)
  const b = decimal(right)
  if (!a || !b) return
  const power = Math.min(a.power, b.power)
  const difference =
    a.digits * 10n ** BigInt(a.power - power) - b.digits * 10n ** BigInt(b.power - power)
  return difference < 0n ? -1 : difference > 0n ? 1 : 0
}
