import { middleY } from './boxes.ts'
import { type Cell, cellOf } from './cells.ts'
import type { Placed } from './direction.ts'
import { cellsOf } from './places.ts'
import { endDoubts, noOthers } from './support.ts'
import type { Look, TableParts } from './table.ts'
import { around, type Model, type Row } from './table-model.ts'

/** Lines of one list. Two of them can be a coincidence. */
const leastLines = 3
/** Words of a name and of a value. A sentence with a colon has more. */
const mostName = 6
const mostValue = 12
/** From one line to the next, in heights of a word. */
const mostGap = 3

type Pair = readonly [name: Cell, value: Cell]

/** "Model: NX-200" as a name and a value. */
function pairIn(cell: Cell): Pair | undefined {
  const at = cell.words.findIndex(({ text }) => /[:：]$/u.test(text))
  const [name, value] = [cell.words.slice(0, at + 1), cell.words.slice(at + 1)]
  const isShort = name.length <= mostName && value.length > 0 && value.length <= mostValue
  if (at < 0 || !isShort || !name.some(({ text }) => /\p{L}{2}/u.test(text))) return
  return [cellOf(name), cellOf(value)]
}

/** The names and values as a table of one column. */
function modelOf(look: Look, pairs: readonly Pair[]): Model {
  const rows = pairs.map(([name, cell]): Row => {
    const table: TableParts = {
      row: [name, cell],
      rest: [],
      label: [name],
      headings: [],
      title: undefined,
      context: undefined,
      corner: [],
      others: noOthers,
      doubts: endDoubts(look, name, cell),
      list: true,
    }
    const plain = { empty: false, drawn: false, isName: false, shared: false, between: false }
    return {
      names: [name],
      group: undefined,
      values: [{ cell, table, column: 0, rows: [], headings: [], ...plain }],
    }
  })
  return {
    list: true,
    drawn: false,
    area: around(pairs.flat()),
    title: undefined,
    left: [],
    remarks: [],
    columns: [[]],
    rows,
  }
}

/**
 * Lists whose names and values have only a space between them. A list is some lines below each other
 * that start at the same place, and each one has a name with a colon. `taken` has the words of
 * the tables of this page.
 */
export function pairLines(look: Look, taken: ReadonlySet<Placed>): readonly Model[] {
  const { lines, letters } = look
  const lists: Pair[][] = []
  const open: { readonly x: number; y: number; readonly pairs: Pair[] }[] = []
  for (const cell of cellsOf(lines)) {
    if (cell.words.some((word) => taken.has(word))) continue
    const pair = pairIn(cell)
    const at = open.findLastIndex(({ x }) => Math.abs(x - cell.x) < 0.3 * letters)
    const list = open[at]
    if (list && pair && middleY(cell) - list.y < mostGap * letters) {
      list.pairs.push(pair)
      list.y = middleY(cell)
      continue
    }
    // A line without a name ends the list.
    if (list) open.splice(at, 1)
    if (!pair) continue
    const pairs = [pair]
    lists.push(pairs)
    open.push({ x: cell.x, y: middleY(cell), pairs })
  }
  return lists.filter(({ length }) => length >= leastLines).map((pairs) => modelOf(look, pairs))
}
