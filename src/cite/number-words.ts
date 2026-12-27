import type { Placed } from './direction.ts'
import type { Match } from './match.ts'
import type { Word } from './paper.ts'

/** Word order is already visual, even when a file draws the last digit first. */
export function touching(a: Word, b: Word) {
  const h = a.height
  return (
    a.line === b.line &&
    Math.abs(a.y - b.y) < 0.08 * h &&
    Math.abs(a.height - b.height) < 0.1 * h &&
    Math.abs(b.x - a.x - a.width) < 0.13 * Math.min(a.width, b.width) &&
    /^\d$/u.test(a.text) &&
    /^\d$/u.test(b.text)
  )
}

/** Keep the printed spelling in the citation. Only the calculation uses this form. */
export function decimal(text: string, indexes: readonly number[], words: readonly Word[]) {
  const last = words[indexes.at(-1) ?? -1]
  const base = words[indexes.at(-2) ?? -1]
  if (
    base &&
    last &&
    /[x×·⋅*] ?10 [-+]?\d+$/iu.test(text) &&
    last.height < 0.85 * base.height &&
    last.y < base.y
  )
    text = text.replace(/10 (?=[-+]?\d+$)/u, '10^')
  if (
    /^[-+]?\d+(?: \d+)+$/u.test(text) &&
    indexes.length > 1 &&
    indexes.every((i, k) => {
      const a = words[indexes[k - 1] ?? -1],
        b = words[i]
      return !k || (a && b && touching(a, b))
    })
  )
    return text.replaceAll(' ', '')
  return text
    .replace(
      /([x×·⋅*] ?10)([⁺⁻]?[⁰¹²³⁴⁵⁶⁷⁸⁹]+)/giu,
      (_, prefix: string, n: string) => `${prefix}^${n.normalize('NFKC').replace('−', '-')}`,
    )
    .replace(/(\d) ?[x×·⋅*] ?10 ?(?:\^ ?|(?=[-+]))([-+]?\d+)/iu, '$1e$2')
    .replace(/(\d) ?e ?([-+]?\d+)/iu, '$1e$2')
    .replace(/^([-+]?[$€£¥]?[1-9]\d{0,2}(?: \d{3})+)(?!\d)/u, (s) => s.replaceAll(' ', ''))
}

export function besideNumber(a: Placed, b: Placed) {
  return a.line === b.line && b.x - a.x - a.width <= 0.65 * Math.max(a.height, b.height)
}

/** A numbered word may have been split at a space or a change of font. */
export function continuation(words: readonly Placed[], match: Match) {
  const end = match.words.at(-1)
  if (end === undefined || !/\d$/u.test(match.text)) return
  let tail = ''
  for (let i = end + 1; i <= end + 5; i++) {
    const a = words[i - 1],
      b = words[i]
    if (!a || !b || !besideNumber(a, b)) break
    tail += b.text
    if (/^(?:[x×·⋅*]10(?:\^|[-+−]|[⁺⁻⁰¹²³⁴⁵⁶⁷⁸⁹])|[eE][-+−]?\d|\d+\/\d+|[-–−±~:/]\d)/u.test(tail))
      return i
    if (/^[x×·⋅*]10$/iu.test(tail)) {
      const next = words[i + 1]
      if (
        next &&
        besideNumber(b, next) &&
        next.height < 0.85 * b.height &&
        next.y < b.y &&
        /^[-+−]?\d+$/u.test(next.text)
      )
        return i + 1
    }
  }
}
