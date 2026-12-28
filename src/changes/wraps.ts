import type { Phrase } from './lines.ts'
import { isValue, keyOf } from './names.ts'

interface Lines {
  readonly lines: readonly Phrase[]
}

/** The next word did not fit on a line, so the writer broke it there. */
export function fullLines(items: readonly Lines[]) {
  let wide = 0
  for (const { lines } of items) for (const { box } of lines) wide = Math.max(wide, box[2])
  return ({ box: [, , w, h] }: Phrase, next: Phrase | undefined) =>
    !next || w + 0.3 * h + (next.words[0]?.box[2] ?? 0) > 0.85 * wide
}

/** Two lines follow each other this often before they count as one. */
const enough = 3
/** A small letter goes on with the words of the line before. */
const isRest = ({ words }: Phrase) => /^\p{Ll}/u.test(words[0]?.text ?? '')
const formOf = ({ words }: Phrase) => keyOf(words).replace(/\d+/gu, '0')

/**
 * Finds lines that a writer broke into two at all products, such as `Ships in 7` and `days.` Each of
 * the two never comes without the other one.
 */
export function brokenLines(items: readonly Lines[]) {
  const isFull = fullLines(items)
  const next = new Map<string, Set<string>>()
  const last = new Map<string, Set<string>>()
  const count = new Map<string, number>()
  const add = (all: Map<string, Set<string>>, key: string, other: string) =>
    all.set(key, (all.get(key) ?? new Set()).add(other))
  for (const { lines } of items)
    for (const [i, line] of lines.entries()) {
      const key = formOf(line)
      const after = lines[i + 1]
      const goesOn = after && isFull(line, after) && !line.words.some(isValue)
      count.set(key, (count.get(key) ?? 0) + 1)
      add(next, key, goesOn ? formOf(after) : '')
      if (i === 0) add(last, key, '')
      if (after) add(last, formOf(after), key)
    }
  return (one: Phrase, two: Phrase) => {
    const [a, b] = [formOf(one), formOf(two)]
    return (
      isRest(two) &&
      (count.get(a) ?? 0) >= enough &&
      next.get(a)?.size === 1 &&
      last.get(b)?.size === 1 &&
      !!next.get(a)?.has(b)
    )
  }
}
