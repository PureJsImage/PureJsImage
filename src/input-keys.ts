import { invalidInput } from './errors.ts'

// Matching pairs of letters also find short names like "axes" in "displayAxes".
export function validNames(key: string, allowed: readonly string[]): string {
  const typed = key.slice(0, 64).toLowerCase()
  const names = [...allowed]
  let best = 0
  let first = 0
  for (const [index, name] of names.entries()) {
    const lower = name.toLowerCase()
    let score = 0
    for (let i = 1; i < typed.length; i++) {
      if (lower.includes(typed.slice(i - 1, i + 1))) score++
    }
    if (score > best) {
      best = score
      first = index
    }
  }
  names.unshift(...names.splice(first, 1))
  return names.join(', ') || 'none'
}

export function checkKeys(value: object, allowed: readonly string[], what = 'field') {
  for (const key of Object.keys(value))
    if (!allowed.includes(key))
      throw invalidInput(
        `Unknown ${what} "${key.slice(0, 64)}". Valid ${what}s: ${validNames(key, allowed)}.`,
      )
}

export function checkedTolerance(value: unknown): boolean | 'partial' {
  if (typeof value === 'boolean' || value === 'partial') return value
  throw invalidInput('Set "tolerantDecoding" to true, false or "partial".')
}
