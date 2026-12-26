import type { Area } from '../engine/types.ts'
import { rightOf } from './boxes.ts'
import { type Cell, cellOf } from './cells.ts'
import { holds } from './columns.ts'
import type { Look, TableParts } from './table.ts'

type Word = Cell['words'][number]

/** Lines on each side that show whether a line is one of a list of names and values. */
const around = 4
const mostName = 6
const mostValue = 12
/** Words between the colon and the place, as in "Phone: +52 555 0100". */
const mostBetween = 5
/** Lists with bullets or in two columns can have other lines between them. */
const fewestBeside = 2

interface Named {
  readonly name: readonly Word[]
  readonly value: readonly Word[]
}

/** The name before a colon and the words behind it. A bullet belongs to neither of them. */
function namedIn(words: readonly Word[]): Named | undefined {
  const from = words.findIndex(({ text }) => /[\p{L}\d]/u.test(text))
  const colon = words.findIndex(({ text }, i) => i >= from && /:$/u.test(text))
  if (from < 0 || colon < 0 || colon - from >= mostName) return
  const name = words.slice(from, colon + 1)
  const text = name.map((word) => word.text).join(' ')
  // A sentence goes on with a small letter.
  return /^[\p{Lu}\p{Lo}\d]/u.test(text) && /\p{L}/u.test(text)
    ? { name, value: words.slice(colon + 1) }
    : undefined
}

/**
 * The name of a value in a list such as "Phone: 555 0100" over "Fax: 555 0101", which is not set as a
 * table. A single line like that can be the start of a sentence, so it needs others near it.
 */
export function formAt({ lines, letters }: Look, place: Area): TableParts | undefined {
  const at = lines.findIndex(({ cells }) => cells.some((cell) => holds(cell, place)))
  const cells = lines[at]?.cells ?? []
  const own = cells.findIndex((cell) => holds(cell, place))
  // The value can stand in a cell of its own, right behind the name.
  const joined = (row: readonly Cell[], i: number) => {
    const [cell, before] = [row[i], row[i - 1]]
    if (!cell) return
    const isBehind = !!before && /:$/u.test(before.text) && cell.x - rightOf(before) < 4 * letters
    return isBehind ? [...before.words, ...cell.words] : cell.words
  }
  const words = joined(cells, own)
  const found = words && namedIn(words)
  const start = words?.[0]
  if (!found || !start || found.value.length > mostValue) return
  const index = found.value.findIndex((word) => rightOf(word) > place.x + 1)
  if (index < 0 || index > mostBetween) return
  const beside = lines
    .slice(Math.max(0, at - around), at + around + 1)
    .filter(({ cells: row }, i) => {
      if (i === Math.min(at, around)) return false
      return row.some((cell, j) => {
        const other = namedIn(joined(row, j) ?? cell.words)
        const near = Math.abs((other?.name[0]?.x ?? Infinity) - (found.name[0]?.x ?? 0))
        return near < 0.5 * letters && (other?.value.length ?? 0) > 0
      })
    })
  if (beside.length < fewestBeside) return
  const name = cellOf(found.name)
  return {
    row: [name, cellOf(found.value)],
    rest: [],
    label: [name],
    headings: [],
    title: undefined,
    context: undefined,
    corner: [],
    others: [],
    doubts: [],
    list: true,
  }
}
