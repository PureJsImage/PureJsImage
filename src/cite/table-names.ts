import type { Area } from '../engine/types.ts'
import { bottomOf, middleX, middleY, rightOf } from './boxes.ts'
import { type Cell, cellOf, type Line, sameLine } from './cells.ts'
import { holds } from './columns.ts'
import { goesOn } from './headings.ts'
import { namesIn } from './labels.ts'
import type { Table } from './rows.ts'
import type { Look } from './table.ts'
import { boxOf } from './zone.ts'

const mostName = 20

/** The cells of the row, with the further lines of a cell that runs over several lines. */
export function rowOf(table: Table, place: Area, body: number): readonly Cell[] {
  const { lines, at, look, columns, numeric } = table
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
    else {
      // Lines at the top and the bottom only hold all rows of a table. Each of them starts anew.
      const starts = band.flatMap((line, i) => (startsRow(line, band[i - 1], table) ? [i] : []))
      if (starts.length > 1 && starts[0] === 0) {
        const mine = starts.findLast((i) => first + i <= at) ?? 0
        const next = starts.find((i) => first + i > at)
        last = next === undefined ? last : first + next - 1
        first += mine
      }
    }
  }
  const parts: Cell[] = []
  for (const column of columns.keys()) {
    const cells = lines
      .slice(first, last + 1)
      .flatMap(({ cells }) => cells.filter((cell) => table.columnAt(middleX(cell)) === column))
    if (numeric.size && !numeric.has(column) && first === last) continue
    if (cells.length) parts.push(cellOf(cells.flatMap(({ words }) => words)))
  }
  return parts
}

/** Whether no cell of a line goes on from the line above, as wrapped words do. */
function startsRow({ cells }: Line, above: Line | undefined, table: Table) {
  const isNew = (cell: Cell) => {
    const before = above && table.cellIn(above, table.columnAt(middleX(cell)))
    return /^[\p{Lu}\p{N}+±<>≤≥−-]/u.test(cell.text) && !(before && goesOn(before.text, cell.text))
  }
  return cells.length > 1 && cells.length > 0.6 * table.columns.length && cells.every(isNew)
}

/** The cells on the left that name a row. */
export function labelOf(
  table: Table,
  row: readonly Cell[],
  place: Area,
  body: number,
): { cells: readonly Cell[]; missing: boolean; unsure: boolean } {
  const none = { cells: [], missing: false, unsure: false }
  const { lines, at, numeric, columns } = table
  const own = table.columnAt(middleX(place))
  const line = lines[at]
  if (!line || own <= 0) return none
  const before = line.cells.filter((cell) => table.columnAt(middleX(cell)) < own)
  const near = before.at(-1)
  const led = line.cells.findIndex((cell) => cell.led && holds(cell, place))
  if (led > 0) return { ...none, cells: ledFrom(table.look, line.cells, led) }
  // In a form, the name of a value ends with a colon, which can stand alone.
  if (near && /[:=]$/u.test(near.text)) {
    const isSign = near.words.length === 1 && near.text.length === 1
    const name = isSign ? before.at(-2) : undefined
    // "Main: | Tx: | 12": a name without a value of its own stands for all values in its line.
    const group = before.at(isSign ? -3 : -2)
    const own = name ? cellOf([...name.words, ...near.words]) : near
    return { ...none, cells: group && /\p{L}:$/u.test(group.text) ? [group, own] : [own] }
  }
  const used = columns.findIndex((_, column) =>
    lines.slice(body).some((one) => table.cellIn(one, column)),
  )
  if (used === own) return none
  if (!numeric.size) {
    const cells = row.filter((cell) => table.columnAt(middleX(cell)) < own).slice(0, 2)
    return { ...none, cells, missing: !cells.length }
  }
  const index = table.rows(body).indexOf(line)
  const cells: Cell[] = []
  let unsure = false
  let several = false
  for (let column = used; column < own && cells.length < 3; column++) {
    if (column > used && numeric.has(column)) {
      // A name of several rows leaves open which one is meant. A column of "Yes" and "No" tells it.
      const own = several ? table.cellIn(line, column) : undefined
      const names = lines.slice(body).flatMap((one) => table.cellIn(one, column) ?? [])
      if (own && names.some(({ text }) => /\p{L}{2}/u.test(text))) {
        cells.push(own)
        several = false
      }
      break
    }
    const name = namesIn(table, column, body).find(({ rows }) => rows.includes(index))
    if (!name) continue
    cells.push(name.cell)
    several = name.rows.length > 1
    if (!name.sure) unsure = true
  }
  return { cells, missing: !cells.length, unsure: unsure || several }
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
export function named(label: ReturnType<typeof labelOf>): ReturnType<typeof labelOf> {
  const cells = label.cells.filter(
    ({ text, words }) => /[\p{L}\d]/u.test(text) && words.length <= mostName,
  )
  return cells.length === label.cells.length ? label : { ...label, cells, missing: !cells.length }
}

const isWrapped = ({ words }: Cell) =>
  words.some((word) => middleY(word) > bottomOf(words[0] ?? word))

/** The name of a group of rows that has a line of its own. */
export function sectionOf(table: Table, label: readonly Cell[], body: number): Cell | undefined {
  const { lines, at, numeric } = table
  const words = new Set(label.flatMap((cell) => cell.words))
  // A line of a name with several lines stands alone too.
  const wrapped = new Set(
    namesIn(table, 0, body).flatMap(({ cell }) => (isWrapped(cell) ? cell.words : [])),
  )
  for (let i = at - 1; i >= body; i--) {
    const [only, ...others] = lines[i]?.cells ?? []
    if (!only || others.length || only.value) continue
    if (only.words.some((word) => wrapped.has(word))) continue
    // The last line of a cell of the row above.
    const above = lines[i - 1]?.cells.find(({ x }) => Math.abs(x - only.x) < 2)
    if (above && only.y - bottomOf(above) < 0.5 * table.look.letters && /^\p{Ll}/u.test(only.text))
      continue
    if (
      numeric.has(table.columnAt(middleX(only))) &&
      table.kind(lines[i] ?? { y: 0, height: 0, cells: [] }) !== 'other'
    )
      continue
    if (!only.words.some((word) => words.has(word))) return only
  }
  return
}

/**
 * A name between the name of the row and the value, with numbers on both of its sides. This can be a
 * second table beside the first one.
 */
export function namesBeside(table: Table, label: readonly Cell[], body: number, own: number) {
  const { lines, at, numeric } = table
  const [name] = label
  if (!name || !numeric.size) return
  for (let column = own - 1; column > table.columnAt(middleX(name)) + 1; column--) {
    if (numeric.has(column)) continue
    const before = [...numeric].some((one) => one < column)
    const names = lines
      .slice(body)
      .flatMap((line) => table.cellIn(line, column) ?? [])
      .filter(({ text }) => /\p{L}{3}/u.test(text))
    // Units and answers such as "Pass" come again and again.
    const different = new Set(names.map(({ text }) => text)).size
    if (!before || names.length < 3 || different < 0.7 * names.length) continue
    const near = lines[at] && table.cellIn(lines[at], column)
    return near ?? names.findLast((cell) => cell.y <= (lines[at]?.y ?? 0)) ?? names[0]
  }
  return
}

/** Whether a line right above or below a name seems to belong to it. */
export function hasMore(name: Cell, known: readonly Cell[], { lines, letters }: Look) {
  const words = new Set(known.flatMap((cell) => cell.words))
  // Such as "Type B with" at the end of a page.
  if (/\p{L} (?:of|and|the|for|to|with|per|or|by)$/u.test(name.text)) return true
  const last = name.words.at(-1)
  const near = 0.4 * Math.max(letters, last?.height ?? 0)
  return lines.some(({ cells }) =>
    cells.some((cell) => {
      const [first] = cell.words
      // The last word of a long name can stand so near to a number that it was taken for its column.
      const next = last && cell.words[cell.words.indexOf(last) + 1]
      if (last && cell.words.includes(last) && next && !words.has(next) && goesOn('', next.text))
        return true
      if (!first || words.has(first) || cell.value || cell.words.length > mostName) return false
      const off = [cell.x - name.x, rightOf(cell) - rightOf(name), middleX(cell) - middleX(name)]
      if (Math.min(...off.map(Math.abs)) > near) return false
      return (
        (Math.abs(cell.y - bottomOf(name)) < near && goesOn(name.text, cell.text)) ||
        (Math.abs(name.y - bottomOf(cell)) < near && goesOn(cell.text, name.text))
      )
    }),
  )
}
