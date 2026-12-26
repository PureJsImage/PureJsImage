import type { Area } from '../engine/types.ts'
import { bottomOf, middleX, middleY, rightOf } from './boxes.ts'
import type { Cell } from './cells.ts'
import { holds } from './columns.ts'
import type { Look, TableParts } from './table.ts'

export const firstRow = 'nothing marks the headings, so the first row is taken for them'
export const noHeading = 'a table with several columns should have one'

const lap = (a: Area, b: Area) => Math.min(rightOf(a), rightOf(b)) - Math.max(a.x, b.x)

/**
 * What a page leaves open about the names of a value: plain facts, one doubt for each of them. The
 * names of a list need no lines, headings or title.
 */
export function doubtsOf(look: Look, place: Area, table: TableParts, drawn: boolean) {
  const { label, headings, title, context, corner, list } = table
  const cells = look.lines.flatMap((line) => line.cells)
  const own = cells.find((cell) => holds(cell, place)) ?? place
  const size = Math.max(place.height, look.letters)
  const x = middleX(own)
  const [lowest] = headings.toSorted((a, b) => bottomOf(b) - bottomOf(a))
  const top = Math.min(...headings.map((cell) => cell.y))
  const known = new Set(
    [...label, ...headings, ...corner, title, context].flatMap((cell) => cell?.words ?? []),
  )
  const isAbove = (cell: Cell) =>
    lap(cell, own) > 0 &&
    bottomOf(cell) <= top + 0.3 * size &&
    top - bottomOf(cell) < 1.2 * size &&
    !cell.words.some((word) => known.has(word))
  const isRuled = look.rules.across.some(
    ({ at, from, to }) =>
      !!lowest && at > middleY(lowest) && at < middleY(place) && from <= x && to >= x,
  )
  const isNumber = label.length > 0 && !label.some(({ text }) => /\p{L}{2}/u.test(text))
  const isBeside = !!lowest && lap(lowest, own) < 0.8 * Math.min(lowest.width, own.width)
  const found: readonly (readonly [boolean, string])[] = [
    [!drawn && !list, 'no lines are drawn around its cells'],
    [!isRuled && !list, lowest ? 'no line sets off the headings' : 'no heading was found'],
    [!title && !list, 'the table has no title'],
    [cells.some(isAbove), 'more words stand right above the headings'],
    [isNumber, 'the name of the row is a number'],
    [isBeside, 'the heading does not stand right over the value'],
  ]
  return [...found.flatMap(([is, text]) => (is ? [text] : [])), ...table.doubts]
}

/** One doubt is common on pages that are read right. A list has fewer facts that can speak for it. */
export const noteOf = ({ doubts, list }: TableParts) =>
  doubts.length > (list ? 0 : 1)
    ? [`The names for this row and column are not sure: ${doubts.join(', ')}. Look at the page.`]
    : []
