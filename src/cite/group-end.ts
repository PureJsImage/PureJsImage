import { bottomOf, median, middleX, middleY, shared, spanOf } from './boxes.ts'
import { type Cell, type Line, numberOf } from './cells.ts'
import type { Placed } from './direction.ts'
import { type Box, Grid, rowOf } from './drawn.ts'
import { remembered } from './once.ts'
import { styleOf } from './rules.ts'
import { openGroup } from './support.ts'
import type { Look, TableParts } from './table.ts'

/** Rows of a group that are looked at. */
const mostRows = 2_000

/** A line over all columns that says something about the values. It names no rows. */
export const isRemark = ({ text, words }: Cell) =>
  /^[*\u2020\u2021\u00a7]+\s*\p{L}/u.test(text) ||
  /^(?:notes?|remarks?|remarque|nota|hinweis|anmerkung)\s*\d*\s*[:.]/iu.test(text) ||
  (words.length > 5 && /[^.][.!]$/u.test(text))

/** Lines above a remark that show where the columns are. */
const nearLines = 6
/** A longer text below a table is no remark of one of its rows. */
const mostLines = 8

/** Whether a drawn cell below a row of several cells has only a remark, and goes over all of them. */
function isRemarkBox(grid: Grid, box: Box) {
  const lines = grid.lines(box)
  if (lines.length > mostLines || lines.some(({ cells }) => cells.length > 1)) return false
  const upper = grid.at(box.left + 2 * grid.near, box.top - grid.near)
  const cell = grid.cell(box)
  if (!cell || !upper || !isRemark(cell) || rowOf(grid, box).length > 1) return false
  const row = rowOf(grid, upper)
  return (
    row.length > 1 &&
    row.every(({ left, right }) => left > box.left - grid.near && right < box.right + grid.near)
  )
}

const remarks = remembered<readonly Line[], ReadonlySet<Placed>>()

/**
 * The words of all remarks that go over several columns of a table, from the first one on. The last
 * line of a long text in one cell can look like a remark, and stands in one column.
 */
export const remarksOf = (look: Look): ReadonlySet<Placed> =>
  remarks(look.lines, '', () => {
    const { lines } = look
    const grid = Grid.of(look)
    const known = new Map<Box, boolean>()
    return new Set(
      lines.flatMap(({ cells: [only, ...others] }, i) => {
        if (!only || others.length) return []
        const box = grid.at(middleX(only), middleY(only))
        if (box) {
          if (!known.has(box)) known.set(box, isRemarkBox(grid, box))
          return known.get(box) ? only.words : []
        }
        if (!isRemark(only)) return []
        const [near] = lines
          .slice(Math.max(0, i - nearLines), i)
          .filter(({ cells }) => cells.length > 1)
          .slice(-1)
        const [first, ...more] = (near?.cells ?? []).toSorted((a, b) => a.x - b.x)
        const isOver = (cell: Cell | undefined) => !!cell && shared(spanOf(cell), spanOf(only)) > 0
        // Two parts of a text can stand beside each other. A row has a number.
        const isRow = near?.cells.some(({ value }) => value)
        return isRow && isOver(first) && more.some(isOver) ? only.words : []
      }),
    )
  })

const total =
  /^(?:grand |over ?all |sub-?)?totals?\b|^(?:sum|overall|combined)\b|^all\s+\p{L}|^(?:insgesamt|gesamt|summe|somme|totale|totaal|suma|celkem|razem)\b|^[合总總]\s*[计計]/iu
const mean = /^(?:averages?|mean|avg|durchschnitt|mittelwert|moyenne|media|promedio)\b/iu
const ofGroup = /^(?:sub-?\s?totals?|zwischensumme|sous-total)|^小\s*[计計]/iu

/** Whether a row belongs to the group above it. */
type Place = 'in' | 'out' | 'open'

interface Row {
  readonly name: Cell
  readonly cells: readonly Cell[]
}

/** The rows of some lines, with the cell where the names of a group stand. */
const rowsOf = (lines: readonly Line[], left: number): readonly Row[] =>
  lines.flatMap(({ cells }) => {
    const [name, ...others] = cells.filter(({ x }) => x >= left).toSorted((a, b) => a.x - b.x)
    return name && others.length ? [{ name, cells: others }] : []
  })

/** Whether a number is the sum, or the mean, of the numbers above it. */
function fits(value: Cell, rows: readonly Row[], isMean: boolean) {
  const numbers = rows.flatMap(({ name, cells }) =>
    total.test(name.text) || mean.test(name.text)
      ? []
      : cells
          .filter((cell) => cell.value && shared(spanOf(cell), spanOf(value)) > 0)
          .map(({ text }) => numberOf(text)),
  )
  if (numbers.length < 2) return false
  const sum = numbers.reduce((all, one) => all + one, 0) / (isMean ? numbers.length : 1)
  return sum !== 0 && Math.abs(numberOf(value.text) - sum) <= 0.006 * Math.abs(sum)
}

/** Where a row with a total belongs: to its group, or to all rows of the table. */
function ofTotal({ name, cells }: Row, own: readonly Row[], before: readonly Row[]): Place {
  if (!before.length || ofGroup.test(name.text)) return 'in'
  // Each group has a row with this name.
  if (before.some((row) => row.name.text === name.text)) return 'in'
  if (own.some((row) => row.name.text === name.text)) return 'out'
  const values = cells.filter(({ value }) => value)
  const isOf = (rows: readonly Row[]) =>
    values.some((value) => fits(value, rows, mean.test(name.text)))
  const [isAll, isOwn] = [isOf([...before, ...own]), isOf(own)]
  return isAll === isOwn ? 'open' : isAll ? 'out' : 'in'
}

/** Whether an empty row stands between two rows: two lines, and no words between them. */
function isApart({ rules }: Look, upper: Row, lower: Row) {
  const x = middleX(lower.name)
  const top = Math.max(...[upper.name, ...upper.cells].map(bottomOf))
  const between = rules.across.filter(
    ({ at, from, to }) => at > top - 2 && at < lower.name.y + 2 && from <= x && to >= x,
  )
  const [first, last] = [between[0], between.at(-1)]
  return !!first && !!last && last.at - first.at > 4
}

const inks = remembered<Cell, number>()
const groups = remembered<Cell, ReadonlyMap<Cell['words'][number], Place>>()

/** All rows below the name of a group, until its end, by the first word of each row. */
function placesOf(look: Look, group: Cell, top: number) {
  const { lines, letters, plane } = look
  const at = lines.findIndex(({ cells }) => cells.some((cell) => cell.words[0] === group.words[0]))
  const left = group.x - 2 * letters
  const before = rowsOf(
    lines.slice(0, Math.max(0, at)).filter((line) => middleY(line) > top),
    left,
  )
  const below = lines.slice(at + 1, at + 1 + mostRows)
  const isRemarked = remarksOf(look)
  const grid = Grid.of(look)
  const breaks = below.flatMap(({ cells: [only] }) =>
    only?.words[0] && isRemarked.has(only.words[0]) ? [only] : [],
  )
  const ink = (cell: Cell) => inks(cell, '', () => styleOf(plane, cell.words).ink)
  const known = new Map<Cell['words'][number], Place>()
  const own: Row[] = []
  let last: Place = 'in'
  for (const row of rowsOf(below, left)) {
    const { name } = row
    const [word] = name.words
    const upper = own.at(-1)
    if (!word) continue
    let place: Place = last
    if (upper && last !== 'out') {
      const names = own.slice(-6).map((one) => one.name)
      // A name in the middle of a high cell stands lower than the first row that it names.
      const box = grid.at(middleX(name), middleY(name))
      const isBeside = !!box && box.top < middleY(upper.name)
      const isOut =
        !isBeside &&
        Math.abs(name.x - group.x) < 0.3 * letters &&
        names.every((one) => one.x > group.x + 0.5 * letters)
      // The letters of the row are those of the name of the group, and other rows have thinner ones.
      const usual = median(names.map(ink)) ?? 1
      const isStrong = own.length > 1 && ink(group) > 1.2 * usual && ink(name) > 1.2 * usual
      if (isOut) place = 'out'
      else if (total.test(name.text) || mean.test(name.text)) place = ofTotal(row, own, before)
      else if (
        isStrong ||
        isApart(look, upper, row) ||
        breaks.some((one) => one.y > upper.name.y && one.y < name.y)
      )
        place = 'open'
    }
    known.set(word, place)
    // A total of the group is followed by other rows of the table.
    last = place
    own.push(row)
  }
  return known
}

/**
 * A group ends at the next one, and nothing marks the end of the last group. A total of all rows does
 * not belong to it. When that is not certain, the row says so.
 */
export function withGroupEnd(look: Look, table: TableParts): TableParts {
  const { context, label, headings } = table
  const [name] = label
  if (!context || !name || context.words[0] === name.words[0]) return table
  const top = headings.length ? Math.max(...headings.map(bottomOf)) : (table.area?.y ?? context.y)
  const places = groups(context, '', () => placesOf(look, context, top))
  const word = name.words.find((one) => places.has(one))
  const place = (word && places.get(word)) ?? 'in'
  if (place === 'in') return table
  return place === 'out'
    ? { ...table, context: undefined, outside: true }
    : { ...table, doubts: [...table.doubts, openGroup] }
}
