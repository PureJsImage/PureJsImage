import type { Area } from '../engine/types.ts'
import { median, middleX, middleY, shared, spanOf } from './boxes.ts'
import { type Cell, cellOf, linesOf, sameLine } from './cells.ts'
import type { Placed } from './direction.ts'
import { type Box, Grid } from './drawn.ts'
import { type Asked, type Beside, compared, fitIn, isFit, type Read } from './fits.ts'
import { keyOf } from './name-ties.ts'
import { fitOf } from './names.ts'
import { type Look, tableAt } from './table.ts'

/** Crossings of a row and a column that are looked at when no cell has both names. */
const mostCrossings = 24
/** Places at which only an empty cell counts. Most of them have words, which is quick to see. */
const mostPlaces = 1000

const nothing: Beside = { left: [], above: [], groups: [] }
const isOver = (a: Area, b: Area) => shared(spanOf(a), spanOf(b)) > 0 && sameLine(a, b)
const isInside = (x: number, area: Area) => x > area.x && x < area.x + area.width
const heightOf = ({ top, bottom }: Box) => bottom - top
const widthOf = ({ left, right }: Box) => right - left

/** What is known about the names before the crossings are looked at. */
interface Found {
  /** Cells that have the name of the row, and cells that have the heading. */
  readonly rows: readonly Read[]
  readonly headings: readonly Read[]
  /** Cells with words of the names. */
  readonly rowNames: readonly Cell[]
  readonly headNames: readonly Cell[]
  /** Cells that have both names already. Then only empty cells are looked for. */
  readonly both: readonly Read[]
}

export interface Crossed {
  /** Empty cells, and drawn cells that go over several rows or columns. */
  readonly both: readonly Read[]
  /** Cells at a crossing whose own names are others. */
  readonly other: readonly Read[]
}

/** Put a mark where a row and a column meet, and read its names like those of any number. */
export function crossings(look: Look, found: Found, asked: Asked): Crossed {
  const { rows, headings } = found
  /** Whole names that no value was found for. A row or a column can have empty cells only. */
  const others = (names: readonly Cell[], parts: readonly string[], known: readonly Cell[]) => {
    const words = new Set(known.flatMap((cell) => cell.words))
    return names.filter((name) => {
      const { missing, level } = fitIn(parts, name)
      return (
        !missing.length &&
        (!known.length || level === 3) &&
        !name.words.some((word) => words.has(word))
      )
    })
  }
  const labels = rows.flatMap(({ table }) => table.label)
  const lines = [
    ...rows.map(({ table, cell }) => ({ at: table.label.at(-1) ?? cell, label: table.label })),
    ...others(found.rowNames, asked.row, labels).map((name) => ({ at: name, label: [name] })),
  ]
  const heads = headings.flatMap(({ table }) => table.headings)
  const columns = [
    ...headings.map(({ table, cell }) => ({ at: cell, names: table.headings })),
    ...others(found.headNames, asked.heading, heads).map((name) => ({ at: name, names: [name] })),
  ]
  const grid = Grid.of(look)
  const letters = median(columns.map(({ at }) => at.height)) ?? look.letters
  const cells = look.lines.flatMap((line) => line.cells)
  const words = cells.flatMap((cell) => cell.words)
  const turn = words[0]?.turn ?? 0
  const both: Read[] = []
  const other: Read[] = []
  const tried: Area[] = []
  let places = 0
  const isKnown = (mark: Area) => found.both.some(({ cell }) => isOver(cell, mark))
  for (const line of lines)
    for (const column of columns) {
      const mark: Placed = {
        text: '0',
        line: -1,
        turn,
        x: middleX(column.at) - 0.3 * letters,
        y: middleY(line.at) - 0.5 * letters,
        width: 0.6 * letters,
        height: letters,
      }
      if (tried.length >= mostCrossings || tried.some((area) => isOver(area, mark))) continue
      if (found.both.length) {
        if (++places > mostPlaces) return { both, other }
        if (isKnown(mark) || words.some((word) => isOver(word, mark))) continue
      }
      tried.push(mark)
      const heading = column.names.at(-1)
      const wide = heading && wideCell(grid, mark, line.at, heading)
      if (wide) {
        const own = tableAt(look, wide)
        if (!own) continue
        const table = { ...own, label: line.label, headings: column.names }
        const fits = compared(asked, table, nothing)
        if (isFit(fits.row) && isFit(fits.heading))
          both.push({ cell: wide, table, ...fits, empty: false })
        continue
      }
      // The value can stand at one side of its column, and the middle of the heading beside it.
      const drawn = grid.at(middleX(mark), middleY(mark))
      const inBox = drawn ? grid.lines(drawn).flatMap(({ cells }) => cells) : []
      const [only, ...more] = inBox.filter((one) => sameLine(one, mark))
      const met =
        words.find((word) => isOver(word, mark)) ?? (more.length ? undefined : only?.words[0])
      if (met) {
        const cell = cells.find((one) => one.words.includes(met))
        const table = cell && tableAt(look, cell)
        const isName =
          lines.some(({ at }) => at === cell) ||
          columns.some(({ at }) => at === cell) ||
          (cell && fitOf([cell.text], [...asked.row, ...asked.heading]).level > 1)
        if (cell && table && !isName)
          other.push({ cell, table, ...compared(asked, table, nothing), empty: false })
        continue
      }
      const at = { ...look, lines: linesOf([...words, mark], look.rules.down) }
      const cell = at.lines
        .flatMap((one) => one.cells)
        .find((one) => one.words.some((word) => word === mark))
      if (!cell || cell.words.length > 1) continue
      const read = tableAt(at, cell)
      if (!read) continue
      // The mark is no word of the page.
      const table = {
        ...read,
        row: read.row.flatMap((one) => {
          const own = one.words.filter((word) => word !== mark)
          return own.length ? [own.length < one.words.length ? cellOf(own) : one] : []
        }),
      }
      const fits = compared(asked, table, nothing)
      if (!isFit(fits.row) || !isFit(fits.heading)) continue
      // The other cells of the row have the same name, and those of the column the same headings.
      const inRow = rows.some((one) => keyOf(one.table.label) === keyOf(table.label))
      const inColumn = headings.some((one) => keyOf(one.table.headings) === keyOf(table.headings))
      if (!(inRow || fits.row?.full) || !(inColumn || fits.heading?.full)) continue
      // The place is as wide as the other values, when nothing else stands there.
      const area = { ...cell, x: column.at.x, width: column.at.width }
      const isFree = !words.some((word) => isOver(word, area))
      const own =
        isFree || drawn
          ? undefined
          : cells.find((one) => sameLine(one, mark) && isInside(middleX(one), column.at))
      const ownTable = own && tableAt(look, own)
      if (own && ownTable) {
        const read = { cell: own, table: ownTable, ...compared(asked, ownTable, nothing) }
        other.push({ ...read, empty: false })
      } else both.push({ cell: isFree ? area : cell, table, ...fits, empty: true })
    }
  return { both, other }
}

/** A cell with lines around it that is higher than its row or wider than one column. */
function wideCell(grid: Grid, mark: Placed, name: Cell, heading: Cell): Cell | undefined {
  const [x, y] = [middleX(mark), middleY(mark)]
  const box = grid.at(x, y)
  const cell = box && grid.cell(box)
  if (!box || !cell || cell.words.length > 30) return
  if (cell.words.some((word) => isOver(word, mark))) return
  if (grid.lines(box).some(({ cells }) => cells.length > 1)) return
  // Another table can stand beside this one. The cell must lead to both names.
  const holds = (one: Box, inner: Cell) =>
    middleX(inner) > one.left &&
    middleX(inner) < one.right &&
    middleY(inner) > one.top &&
    middleY(inner) < one.bottom
  const row = grid.walk(box, 'left', y).find((one) => holds(one, name))
  const column = grid.walk(box, 'up', x).find((one) => holds(one, heading))
  if (!row || !column) return
  const isHigh = heightOf(box) > 1.5 * heightOf(row)
  const isWide = widthOf(box) > 1.5 * widthOf(column)
  return isHigh || isWide ? cell : undefined
}

/** The names of all rows beside a drawn cell that is higher than one row. */
export function rowsBeside(look: Look, { cell, table }: Read): readonly string[] {
  const grid = Grid.of(look)
  const name = table.label.at(-1)
  const box = grid.at(middleX(cell), middleY(cell))
  const own = name && grid.at(middleX(name), middleY(name))
  if (!box || !own || heightOf(box) < 1.5 * heightOf(own)) return []
  const x = (own.left + own.right) / 2
  return [...grid.walk(own, 'up', x).toReversed(), own, ...grid.walk(own, 'down', x)].flatMap(
    (one) => {
      const middle = (one.top + one.bottom) / 2
      const text = middle > box.top && middle < box.bottom ? grid.cell(one)?.text : undefined
      return text === undefined ? [] : [text]
    },
  )
}
