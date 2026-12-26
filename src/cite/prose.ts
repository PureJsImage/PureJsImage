import type { Area } from '../engine/types.ts'
import { bottomOf, rightOf } from './boxes.ts'
import { type Cell, cellOf, sameLine } from './cells.ts'
import { holds } from './columns.ts'
import type { Look } from './table.ts'

/** Lines before and after the one with the place. A longer sentence is cut. */
const mostLines = 3

const ends = /[.!?。！？]["'”’)\]]*$/u
/** "e.g.", "No." and initials do not end a sentence. */
const short =
  /^(?:\p{L}|e\.g|i\.e|no|nos|fig|figs|eq|eqs|sec|ref|refs|vol|approx|ca|cf|vs|al|etc|mr|mrs|dr|prof|st)\.$/iu

/** Whether a place is the small raised number that a footnote starts with. It is no value of a table. */
export function isFootnoteMark({ lines, letters }: Look, place: Area) {
  const words = lines
    .flatMap(({ cells }) => cells)
    .flatMap((cell) => (sameLine(cell, place) ? cell.words : []))
    .sort((a, b) => a.x - b.x)
  const at = words.findIndex((word) => Math.abs(word.x - place.x) < 1)
  const [before, next, ...more] = [words[at - 1], ...words.slice(at + 1, at + 4)]
  if (at < 0 || !next || (before && place.x - rightOf(before) < letters)) return false
  const isRaised =
    place.height < 0.8 * next.height && bottomOf(place) < bottomOf(next) - 0.15 * next.height
  const isText = [next, ...more].filter(({ text }) => /\p{L}{3}/u.test(text)).length > 1
  return isRaised && isText && next.x - rightOf(place) < 0.3 * letters
}

const mostName = 8

/**
 * Whether short words stand below each other on the left of a place, as the names of the rows of a
 * table do. Two columns of running text have long lines there. A word with a colon right before the
 * place can be its name too.
 */
export function hasNames({ lines, letters }: Look, place: Area) {
  const cells = lines.flatMap((line) => line.cells)
  const own = cells.find((cell) => holds(cell, place))
  if (!own) return false
  const near = cells.filter(({ y }) => Math.abs(y - own.y) < 12 * letters)
  const beside = near
    .filter((cell) => rightOf(cell) < own.x - letters && Math.abs(cell.y - own.y) < letters)
    .sort((a, b) => b.x - a.x)
  const before = own.words.findLast((word) => rightOf(word) <= place.x + 1) ?? beside[0]
  if (before && /[\p{L})\]]\s?:$/u.test(before.text)) return true
  const isAt = (a: Cell, b: Cell) =>
    Math.abs(a.x - b.x) < 0.6 * letters || Math.abs(rightOf(a) - rightOf(b)) < 0.6 * letters
  return beside.some((name) => {
    const names = near.filter((cell) => isAt(cell, name))
    const short = names.filter(({ words, text }) => words.length <= mostName && /\p{L}/u.test(text))
    return names.length > 2 && short.length > 0.7 * names.length
  })
}

/** The lines of the sentence around a place in running text. */
export function sentenceAt({ lines, letters }: Look, place: Area): Cell | undefined {
  const isOwn = (cell: Cell) =>
    place.x + place.width / 2 >= cell.x - 1 &&
    place.x + place.width / 2 <= cell.x + cell.width + 1 &&
    sameLine(cell, place)
  const at = lines.findIndex(({ cells }) => cells.some(isOwn))
  const own = lines[at]?.cells.find(isOwn)
  if (!own) return
  const text: Cell[] = [own]
  /** The next line of the same paragraph above or below. */
  const beside = (cell: Cell, step: 1 | -1) => {
    for (let i = at; i >= 0 && i < lines.length; i += step)
      for (const next of lines[i]?.cells ?? []) {
        const gap = step > 0 ? next.y - cell.y - cell.height : cell.y - next.y - next.height
        if (gap > 0.8 * letters) return
        const shared = Math.min(next.x + next.width, cell.x + cell.width) - Math.max(next.x, cell.x)
        const after =
          step > 0 ? next.y > cell.y + 0.5 * cell.height : next.y < cell.y - 0.5 * cell.height
        const alike = Math.abs(next.height - cell.height) < 0.3 * cell.height
        if (after && alike && shared > 0.5 * Math.min(next.width, cell.width)) return next
      }
    return
  }
  const isEnd = ({ words }: Cell, index: number) => {
    const word = words[index]?.text ?? ''
    return ends.test(word) && !short.test(word)
  }
  // Words before the place, back to the end of the sentence before it.
  const own0 = own.words.findIndex((word) => word.x + word.width > place.x + 1)
  let begun = own.words.some((_, i) => i < own0 && isEnd(own, i))
  for (let i = 0, first = own; i < mostLines && !begun; i++) {
    const before = beside(first, -1)
    if (!before || isEnd(before, before.words.length - 1)) break
    text.unshift(before)
    first = before
    begun = before.words.some((_, j) => j < before.words.length - 1 && isEnd(before, j))
  }
  const right = place.x + place.width - 1
  let done = own.words.some((word, i) => word.x + word.width >= right && isEnd(own, i))
  for (let i = 0, last = own; i < mostLines && !done; i++) {
    const after = beside(last, 1)
    if (!after) break
    text.push(after)
    last = after
    done = after.words.some((_, j) => isEnd(after, j))
  }
  return cellOf(text.flatMap(({ words }) => words))
}
