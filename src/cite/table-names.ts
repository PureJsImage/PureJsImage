import type { Area } from '../engine/types.ts'
import { isBar } from './bars.ts'
import { bottomOf, middleX, middleY, rightOf } from './boxes.ts'
import { type Cell, cellOf, hasNumber, holds, type Line, sameLine } from './cells.ts'
import { isRemark } from './group-end.ts'
import { namesIn } from './labels.ts'
import { remembered } from './once.ts'
import type { Table } from './rows.ts'
import type { Look } from './table.ts'
import { boxOf } from './zone.ts'

const mostName = 20

/** The cells of the row, with the further lines of a cell that runs over several lines. */
export function rowOf(table: Table, at: number, place: Area, body: number): readonly Cell[] {
  const { lines, look, columns, numeric } = table
  const own = lines[at]
  if (!own) return []
  const { top, bottom } = boxOf(look.rules, place)
  const inBand = (line: Line | undefined) =>
    !!line && !!top && !!bottom && middleY(line) > top.at && middleY(line) < bottom.at
  let [first, last] = [at, at]
  if (top && bottom) {
    while (first > body && inBand(lines[first - 1])) first--
    while (last < lines.length - 1 && inBand(lines[last + 1])) last++
    // Several values below each other are several rows between two lines of the drawing.
    const band = lines.slice(first, last + 1)
    const several = [...columns.keys()].some(
      (column) =>
        band.flatMap((line) => table.cellIn(line, column) ?? []).filter(({ value }) => value)
          .length > 1,
    )
    if (several) [first, last] = [at, at]
  }
  const parts: Cell[] = []
  const inside = Map.groupBy(
    lines.slice(first, last + 1).flatMap(({ cells }) => cells),
    (cell) => table.columnAt(middleX(cell)),
  )
  for (const column of columns.keys()) {
    const cells = inside.get(column) ?? []
    if (numeric.size && !numeric.has(column) && first === last) continue
    if (cells.length) parts.push(cellOf(cells.flatMap(({ words }) => words)))
  }
  return parts
}

const firsts = remembered<Table, number>()
const phrases = remembered<Table, boolean>()

/** Whether the phrases of a column differ in their numbers only, as in "About 1500 sheets". */
function holdsPhrases(table: Table, column: number, body: number) {
  const cells = table.lines.slice(body).flatMap((one) => table.cellIn(one, column) ?? [])
  const starts = cells.map(({ text }) =>
    text
      .replace(/\d[\d.,]*/gu, '0')
      .split(' ', 2)
      .join(' '),
  )
  const usual = Math.max(...starts.map((text) => starts.filter((one) => one === text).length))
  return cells.filter(hasNumber).length > 0.5 * cells.length && usual > 0.5 * cells.length
}

/** The cells on the left that name a row. */
export function labelOf(
  table: Table,
  at: number,
  row: readonly Cell[],
  place: Area,
  body: number,
): readonly Cell[] {
  const { lines, numeric, columns } = table
  const own = table.columnAt(middleX(place))
  const line = lines[at]
  if (!line || own <= 0) return []
  const before = line.cells.filter((cell) => table.columnAt(middleX(cell)) < own)
  const near = before.at(-1)
  const led = line.cells.findIndex((cell) => cell.led && holds(cell, place))
  if (led > 0) return ledFrom(table.look, line.cells, led)
  // In a form, the name of a value ends with a colon, which can stand alone.
  if (near && /[:=]$/u.test(near.text)) {
    const isSign = near.words.length === 1 && near.text.length === 1
    const name = isSign ? before.at(-2) : undefined
    // "Main: | Tx: | 12": a name without a value of its own stands for all values in its line.
    const group = before.at(isSign ? -3 : -2)
    const own = name ? cellOf([...name.words, ...near.words]) : near
    return group && /\p{L}:$/u.test(group.text) ? [group, own] : [own]
  }
  const used = firsts(table, body, () =>
    columns.findIndex((_, column) => lines.slice(body).some((one) => table.cellIn(one, column))),
  )
  if (used === own) return []
  const isOfValues = (column: number) =>
    phrases(table, `${column} ${body}`, () => holdsPhrases(table, column, body))
  if (!numeric.size) {
    return row
      .filter((cell, i) => {
        const column = table.columnAt(middleX(cell))
        return column < own && i < 2 && (column === used || !isOfValues(column))
      })
      .slice(0, 2)
  }
  const index = table.rows(body).indexOf(line)
  const value = line.cells.find((cell) => holds(cell, place))
  const above = lines[at - 1]
  // Lines of an index stand beside each other too, so more columns need a heading. Words far below
  // the last row are the foot of the page.
  const isPlain =
    index < 0 &&
    (!above || line.y - above.y - above.height < 3 * line.height) &&
    (at > body || (at === body && columns.length === 2)) &&
    !!value &&
    value.words.length < 5
  const cells: Cell[] = []
  let several = false
  for (let column = used; column < own && cells.length < 3; column++) {
    if (column > used && isOfValues(column)) break
    if (column > used && numeric.has(column)) {
      // A name of several rows leaves open which one is meant. A column of "Yes" and "No" tells it.
      const own = several ? table.cellIn(line, column) : undefined
      const names = own ? lines.slice(body).flatMap((one) => table.cellIn(one, column) ?? []) : []
      if (own && names.some(({ text }) => /\p{L}{2}/u.test(text))) cells.push(own)
      break
    }
    const names = namesIn(table, column, body)
    const name = names.find(({ rows }) => rows.includes(index))
    if (name) {
      cells.push(name.cell)
      several = name.rows.length > 1
      continue
    }
    // "Model | BF 17": a row whose value has no number, below rows with numbers.
    const own = isPlain && !cells.length ? table.cellIn(line, column) : undefined
    const isPart = names.some(({ cell }) => cell.words.some((word) => own?.words.includes(word)))
    if (own && !isPart && /\p{L}{2}/u.test(own.text)) cells.push(own)
  }
  return cells
}

/** The name before the dots that lead to a value, with its number and the lines above that it began in. */
export function ledFrom(look: Look, cells: readonly Cell[], led: number): readonly Cell[] {
  const { letters } = look
  const last = cells[led - 1]
  if (!last) return []
  const words = [...last.words]
  let first = last
  const own = look.lines.findIndex((line) => line.cells.some((cell) => sameLine(cell, last)))
  for (let i = own - 1; i >= Math.max(0, own - 3); i--) {
    const line = look.lines[i]?.cells ?? []
    const index = line.findIndex((cell) => Math.abs(cell.x - first.x) < letters)
    const above = line[index]
    if (
      !above ||
      above.value ||
      /[.…·]{3}/u.test(above.text) ||
      first.y - bottomOf(above) > 0.6 * letters
    )
      break
    if (Math.abs(above.height - last.height) > 0.15 * last.height || line[index + 1]?.led) break
    if (line.slice(index + 1).some((cell) => cell.value && cell.x < rightOf(cells[led] ?? last)))
      break
    words.unshift(...above.words)
    first = above
  }
  const number = cells[led - 2]
  const isNumber = number && !number.led && /^\d+(?:\.\d+)*\.?$/u.test(number.text)
  return isNumber && last.x - rightOf(number) < 5 * letters
    ? [number, cellOf(words)]
    : [cellOf(words)]
}

/** Marks and long texts beside a value are no name of its row. */
export const withoutMarks = (label: readonly Cell[]) =>
  label.filter(({ text, words }) => /[\p{L}\d]/u.test(text) && words.length <= mostName)

const isWrapped = ({ words }: Cell) =>
  words.some((word) => middleY(word) > bottomOf(words[0] ?? word))

const wraps = remembered<Table, ReadonlySet<Cell['words'][number]>>()

/** The name of a group of rows that has a line of its own. */
export function sectionOf(
  table: Table,
  at: number,
  label: readonly Cell[],
  body: number,
): Cell | undefined {
  const { lines, numeric } = table
  const words = new Set(label.flatMap((cell) => cell.words))
  // A line of a name with several lines stands alone too.
  let wrapped: ReadonlySet<Cell['words'][number]> | undefined
  for (let i = at - 1; i >= body; i--) {
    const [only, ...others] = lines[i]?.cells ?? []
    if (!only || others.length || only.value || isRemark(only)) continue
    wrapped ??= wraps(
      table,
      body,
      () =>
        new Set(namesIn(table, 0, body).flatMap(({ cell }) => (isWrapped(cell) ? cell.words : []))),
    )
    const parts = wrapped
    if (only.words.some((word) => parts.has(word))) continue
    // The last line of a cell of the row above.
    const above = lines[i - 1]?.cells.find(({ x }) => Math.abs(x - only.x) < 2)
    if (above && only.y - bottomOf(above) < 0.5 * table.look.letters && /^\p{Ll}/u.test(only.text))
      continue
    if (
      !isBar(table.look, only) &&
      numeric.has(table.columnAt(middleX(only))) &&
      table.kind(lines[i] ?? { y: 0, height: 0, cells: [] }) !== 'other'
    )
      continue
    if (!only.words.some((word) => words.has(word))) return only
  }
  return
}
