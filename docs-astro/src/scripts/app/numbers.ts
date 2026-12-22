// How numbers and names are written on the page.
const whole = new Intl.NumberFormat('en-US')
export const count = (value: number) => whole.format(value)

/** Few digits, but never fewer than a whole number has. */
export function short(value: number, digits = 4): string {
  if (!Number.isFinite(value)) return Number.isNaN(value) ? 'missing' : String(value)
  if (Number.isInteger(value) && Math.abs(value) < 1e15) return whole.format(value)
  const size = Math.abs(value)
  if (size >= 10 ** digits) return whole.format(Math.round(value))
  if (size < 1e-4) return value.toExponential(digits - 1)
  return String(Number(value.toPrecision(digits)))
}

export function bytes(value: number) {
  if (value < 1000) return `${value} B`
  if (value < 1e6) return `${short(value / 1000, 3)} KB`
  return value < 1e9 ? `${short(value / 1e6, 3)} MB` : `${short(value / 1e9, 3)} GB`
}

export const size = (width: number, height: number) => `${count(width)} × ${count(height)}`

export const plural = (value: number, word: string) =>
  `${count(value)} ${word}${value === 1 ? '' : 's'}`

/** A unit that suits a value, so that 0.000001363 m reads as 1363 nm. */
export interface Unit {
  readonly name: string
  /** Multiply a stored value with this before showing it. */
  readonly factor: number
}
const lengths: readonly (readonly [size: number, name: string, factor: number])[] = [
  [1, 'm', 1],
  [1e-3, 'mm', 1e3],
  [1e-6, 'µm', 1e6],
  [0, 'nm', 1e9],
]
const areas: typeof lengths = [
  [1, 'm²', 1],
  [1e-6, 'mm²', 1e6],
  [1e-12, 'µm²', 1e12],
  [0, 'nm²', 1e18],
]

/** `largest` is the largest value that will be shown. */
export function unitFor(name: string | undefined, largest: number): Unit {
  const units =
    name === 'm' ? lengths : name === 'm²' || name === 'm^2' || name === 'm2' ? areas : []
  // Heights of a few micrometres are easier to compare in nanometres.
  const found = units.find(([size]) => largest * (name === 'm' && largest < 1e-4 ? 0.1 : 1) >= size)
  return found ? { name: found[1], factor: found[2] } : { name: name ?? '', factor: 1 }
}

export const shown = (value: number, { name, factor }: Unit, digits?: number) =>
  `${short(value * factor, digits)}${name ? ` ${name}` : ''}`

/** `touchingEdge` as `touching edge`. */
export const words = (key: string) =>
  key
    .replace(/([a-z\d])([A-Z])/gu, (_, before, after) => `${before} ${after.toLowerCase()}`)
    .replace(/^[A-Z](?=[a-z])/u, (first) => first.toLowerCase())

export const firstSentence = (text: string) => /^.*?\.(?=\s|$)/su.exec(text)?.[0] ?? text
