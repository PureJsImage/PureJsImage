import type { Area } from '../engine/types.ts'
import { bottomOf, holdsX, middleX, type Span } from './boxes.ts'
import { type Cell, cellOf } from './cells.ts'
import type { Placed } from './direction.ts'

/** The words of a turned heading in the order in which they are read. */
function inOrder(words: readonly Placed[]): readonly Placed[] {
  const up = words[0]?.turn !== 270
  const lines: Placed[][] = []
  for (const word of [...words].sort((a, b) => (up ? a.x - b.x : b.x - a.x))) {
    const last = lines.at(-1)
    const before = last?.[0]
    if (last && before && Math.abs(middleX(before) - middleX(word)) < 0.5 * word.width)
      last.push(word)
    else lines.push([word])
  }
  return lines.flatMap((line) => line.sort((a, b) => (up ? b.y - a.y : a.y - b.y)))
}

/**
 * The heading of a narrow column that runs up or down. Two columns must have one, because a turned
 * line at the side of a page is no heading.
 */
export function turnedOver(
  sideways: readonly Placed[],
  columns: readonly Span[],
  firsts: readonly (Area | undefined)[],
  column: number,
  letters: number,
): Cell | undefined {
  const all = columns.map((span, i) => {
    const first = firsts[i]
    if (!first) return []
    const found: Placed[] = []
    let top = first.y
    const above = sideways
      .filter((word) => holdsX(span, middleX(word)) && bottomOf(word) < first.y + 0.5 * letters)
      .sort((a, b) => bottomOf(b) - bottomOf(a))
    for (const word of above) {
      // The heading can stand at the upper side of its cell.
      if (top - bottomOf(word) > (found.length ? 1 : 4) * letters) break
      found.push(word)
      top = Math.min(top, word.y)
    }
    return found
  })
  const own = all[column]
  if (!own?.length || all.filter((words) => words.length).length < 2) return
  return cellOf(inOrder(own))
}
