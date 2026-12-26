import type { Area } from '../engine/types.ts'
import { bottomOf, middleX, middleY, rightOf } from './boxes.ts'
import { type Cell, cellOf, hasNumber, type Line, sameLine } from './cells.ts'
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
      const starts = band.filter((line, i) => startsRow(line, band[i - 1], table))
      if (starts.length > 1) {
        const mine = band.map((line) => startOf(line, starts))
        const row = mine[at - first]
        ;[first, last] = [first + mine.indexOf(row), first + mine.lastIndexOf(row)]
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

/** The line in which the row of another line starts. Names can begin above their values. */
function startOf(line: Line, starts: readonly Line[]) {
  if (starts.includes(line)) return line
  const before = starts.findLast(({ y }) => y <= line.y)
  const after = starts.find(({ y }) => y > line.y)
  if (!before || !after || /^\p{Ll}/u.test(line.cells[0]?.text ?? '')) return before ?? after
  return line.y - before.y - before.height < after.y - line.y - line.height ? before : after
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
  /** Whether the phrases of a column differ in their numbers only, as in "About 1500 sheets". */
  const isOfValues = (column: number) => {
    const cells = lines.slice(body).flatMap((one) => table.cellIn(one, column) ?? [])
    const starts = cells.map(({ text }) =>
      text
        .replace(/\d[\d.,]*/gu, '0')
        .split(' ', 2)
        .join(' '),
    )
    const usual = Math.max(...starts.map((text) => starts.filter((one) => one === text).length))
    return cells.filter(hasNumber).length > 0.5 * cells.length && usual > 0.5 * cells.length
  }
  /** Whether a column has the same words again and again, as "Yes" and "No", beside names that all differ. */
  const isAnswer = (column: number) => {
    const valued = lines.slice(body).filter((one) => table.cellIn(one, own)?.value)
    const textsOf = (at: number) => valued.flatMap((one) => table.cellIn(one, at)?.text ?? [])
    const [names, answers] = [textsOf(used), textsOf(column)]
    return (
      names.length > 2 &&
      new Set(names).size === names.length &&
      new Set(answers).size < 0.8 * answers.length
    )
  }
  if (!numeric.size) {
    const cells = row
      .filter((cell, i) => {
        const column = table.columnAt(middleX(cell))
        return column < own && i < 2 && (column === used || !isOfValues(column))
      })
      .slice(0, 2)
    // "About 1500 sheets" beside a name can be the first value of the row.
    const unsure = cells.some(
      (cell, i) => (i > 0 && hasNumber(cell)) || isJoined(table, cell, body),
    )
    return { cells, missing: !cells.length, unsure }
  }
  const index = table.rows(body).indexOf(line)
  const cells: Cell[] = []
  let unsure = false
  let several = false
  for (let column = used; column < own && cells.length < 3; column++) {
    if (column > used && isOfValues(column)) break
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
    if (column > used && isAnswer(column)) break
    cells.push(name.cell)
    several = name.rows.length > 1
    if (!name.sure) unsure = true
    // "5150 to 5250" beside a name is its first value, unless names of several rows need it.
    const isGroup = namesIn(table, used, body).some(({ rows }) => rows.length > 1)
    if (column > used && !isGroup && /^\d/u.test(name.cell.text)) unsure = true
    if (!several && isJoined(table, name.cell, body)) unsure = true
  }
  return { cells, missing: !cells.length, unsure: unsure || several }
}

/** Whether a name has words in the line of its row and in that of another one. */
function isJoined(table: Table, { words }: Cell, body: number) {
  const own = table.lines[table.at]
  const isIn = (word: Area, { cells }: Line) =>
    cells.some((cell) => cell.words.some((one) => sameLine(one, word)))
  const others = table.rows(body).filter((line) => line !== own)
  const further = own ? words.filter((word) => !isIn(word, own)) : []
  return (
    further.length > 0 &&
    further.length < words.length &&
    further.some((word) => others.some((line) => isIn(word, line)))
  )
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
 * Further cells that tell a row from others with the same name, as in "7.0 | 20" and "7.0 | 30".
 * `alike` says that other rows still have all of these names.
 */
export function furtherOf(
  table: Table,
  label: readonly Cell[],
  body: number,
  own: number,
): { readonly cells: readonly Cell[]; readonly alike: boolean } {
  const { lines, at } = table
  const line = lines[at]
  const names = label.filter((cell) => cell.y < bottomOf(line ?? cell))
  if (!line || !names.length) return { cells: [], alike: false }
  const isBorder = ({ cells }: Line) => cells.length === 1
  const from = lines.slice(0, at).findLastIndex(isBorder)
  const to = lines.findIndex((one, i) => i > at && isBorder(one))
  const textIn = (one: Line, column: number) => table.cellIn(one, column)?.text ?? ''
  const columns = names.map((cell) => table.columnAt(middleX(cell)))
  let same = lines
    .slice(Math.max(body, from + 1), to < 0 ? lines.length : to)
    .filter(
      (one) =>
        one !== line && columns.every((column) => textIn(one, column) === textIn(line, column)),
    )
  // A name of several rows stands beside only one of them.
  if (columns.some((column) => !textIn(line, column))) return { cells: [], alike: false }
  const rows = table.rows(body)
  /** Steps such as "20" and "30" come again for each name. Values that all differ are no names. */
  const isStep = (column: number) => {
    const texts = rows.map((one) => textIn(one, column)).filter((text) => text)
    return !table.numeric.has(column) || new Set(texts).size <= 0.6 * texts.length
  }
  const cells: Cell[] = []
  for (let column = Math.max(...columns) + 1; column < own && same.length; column++) {
    if (!isStep(column)) continue
    const cell = table.cellIn(line, column)
    const fewer = same.filter((one) => textIn(one, column) === cell?.text)
    if (!cell || cell.words.length > mostName || fewer.length === same.length) continue
    cells.push(cell)
    same = fewer
  }
  if (cells.length || same.length) return { cells, alike: same.length > 0 }
  // A single row of a name needs the second name too when other names have several rows.
  const next = Math.max(...columns) + 1
  const cell = next < own && isStep(next) ? table.cellIn(line, next) : undefined
  const first = columns[0] ?? 0
  const pairs = rows.slice(1).filter((one, i) => {
    const before = rows[i]
    return before && textIn(one, first) && textIn(before, first) === textIn(one, first)
  })
  const isKey =
    pairs.length > 0.2 * rows.length &&
    pairs.every((one) => textIn(one, next) !== textIn(rows[rows.indexOf(one) - 1] ?? one, next))
  return { cells: cell && isKey && cell.words.length <= mostName ? [cell] : [], alike: false }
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
