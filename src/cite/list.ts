import type { Area } from '../engine/types.ts'
import { bottomOf, rightOf } from './boxes.ts'
import { type Cell, cellOf, hasNumber, type Line } from './cells.ts'
import { cellAt, lineAt } from './places.ts'
import type { Look, TableParts } from './table.ts'

interface Pair {
  readonly name: Cell
  readonly value: Cell
  /** Set when another cell stands before the name or behind the value. */
  readonly more: boolean
}

/** Lines on each side of a place that show whether it stands in a list. */
const around = 16
const fewest = 4
const mostWords = 9

/**
 * The name of a value in a list of names and values, such as "Weight | 4 kg" over "Ports | USB, HDMI".
 * All names start at one place and all values at another one. The values are of all kinds, so the
 * first of them is no heading of the others.
 */
export function listAt({ lines, letters, rules }: Look, place: Area): TableParts | undefined {
  const near = 0.6 * letters
  const isAt = (a: Cell, b: Cell) => Math.abs(a.x - b.x) < near
  const at = lineAt(lines, place)
  const own = cellAt(lines, place)
  if (!own) return
  const block = lines.slice(Math.max(0, at - around), at + around + 1)
  /** Whether two cells belong together. Those of another column of the page stand further away. */
  const isClose = (a: Cell | undefined, b: Cell | undefined) =>
    !!a && !!b && b.x - rightOf(a) < 4 * letters
  const pairs = block.flatMap(({ cells }): readonly Pair[] => {
    const i = cells.findIndex((cell) => isAt(cell, own))
    const [before, name, value, next] = [cells[i - 2], cells[i - 1], cells[i], cells[i + 1]]
    if (!name || !value) return []
    // "Storage and" over "transport" is one name.
    const column = block.flatMap((line) => line.cells.filter((cell) => isAt(cell, name)))
    const goesOn = (upper: Cell | undefined, lower: Cell | undefined) =>
      !!upper && !!lower && lower.y - bottomOf(upper) < near && /^\p{Ll}/u.test(lower.text)
    let [from, to] = [column.indexOf(name), column.indexOf(name)]
    while (goesOn(column[from - 1], column[from])) from--
    while (goesOn(column[to], column[to + 1])) to++
    return [
      {
        name: from < to ? cellOf(column.slice(from, to + 1).flatMap(({ words }) => words)) : name,
        value,
        more: isClose(before, name) || isClose(value, next),
      },
    ]
  })
  const name =
    pairs.find(({ value }) => value === own)?.name ?? nameAbove(pairs, block, own, letters)
  if (!name) return
  const list = pairs.filter((pair) => isAt(pair.name, name))
  const names = list.map((pair) => pair.name)
  const few = (count: number, part: number) => count <= part * list.length
  // Lines of running text end at one place, and names do not.
  const ends = names.map(rightOf)
  const spread = Math.max(...ends) - Math.min(...ends)
  const isName = ({ text, words, value }: Cell) =>
    !value && words.length <= mostWords && /^[\p{Lu}\p{Lo}\d]/u.test(text) && /\p{L}{2}/u.test(text)
  if (
    list.length < fewest ||
    spread < 2 * letters ||
    !isName(name) ||
    !few(names.filter((one) => !isName(one)).length, 0.2) ||
    !few(names.filter(hasNumber).length, 0.5) ||
    !few(list.filter(({ more }) => more).length, 0.25) ||
    !few(list.filter(({ value }) => value.value).length, 0.6) ||
    new Set(names.map(({ text }) => text)).size < 0.8 * list.length
  )
    return
  // Lines between the rows are those of a table, whose first row can hold the headings.
  const [top = 0, bottom = 0] = [names[0]?.y, names.at(-1)?.y]
  const between = rules.across.filter(
    ({ at, from, to }) => at > top && at < bottom && from < rightOf(name) && to > own.x,
  )
  if (between.length > 1) return
  // "Part | Weight" over numbers is no row like the others.
  const [first, ...rest] = list
  const isNumber = ({ value }: Pair) => /^(?:\P{L}|about |ca\. ?)*\d/iu.test(value.text)
  const line = lines.findIndex(({ cells }) => cells.some((cell) => cell === first?.value))
  const above = lines[line - 1]?.cells ?? []
  const isHeading =
    above.length > 1 &&
    above.some((cell) => cell.x < rightOf(own) && rightOf(cell) > own.x) &&
    !above.some(({ text }) => /\d/u.test(text))
  if (isHeading && list.filter(isNumber).length > 0.8 * list.length) return
  if (first && !/\d/u.test(first.value.text) && rest.filter(isNumber).length > 0.8 * rest.length)
    return
  return {
    row: [name, own],
    rest: [],
    label: [name],
    headings: [],
    title: undefined,
    context: undefined,
    corner: [],
    others: () =>
      names
        .filter((one) => one !== name)
        .map(({ text }) => ({ text, own: name.text, exact: [name.text], across: [] })),
    doubts: [],
    list: true,
    area: cellOf(list.flatMap((pair) => [...pair.name.words, ...pair.value.words])),
  }
}

/** The name of a value with several lines, which stands beside the first of them. */
function nameAbove(pairs: readonly Pair[], block: readonly Line[], own: Cell, letters: number) {
  let first = own
  for (const { cells } of block.toReversed()) {
    const pair = pairs.find(({ value }) => value === first)
    if (pair) return pair.name
    const above = cells.find((cell) => Math.abs(cell.x - own.x) < 0.6 * letters && cell.y < first.y)
    if (!above) continue
    if (first.y - bottomOf(above) > 1.5 * letters) return
    first = above
  }
  return pairs.find(({ value }) => value === first)?.name
}
