import type { Area } from '../engine/types.ts'
import {
  bottomOf,
  median,
  middleX,
  middleY,
  ranked,
  rightOf,
  type Span,
  shared,
  spanOf,
} from './boxes.ts'
import type { Cell, Line } from './cells.ts'
import type { Rule, Rules } from './rules.ts'
import type { Look } from './table.ts'

/** A line of running text, which cannot be a row of a table. */
export const isSentence = ({ words, width }: Cell, zone: Span) => {
  const letters = words.filter(({ text }) => /^\p{L}{2,}/u.test(text)).length
  return (
    letters >= 0.5 * words.length &&
    (words.length >= 9 || (words.length >= 6 && width > 0.6 * (zone.to - zone.from)))
  )
}

/** "5.1.2 Output power" with a wide gap behind the number. */
export const isSection = ({ cells: [number, text, ...others] }: Line) =>
  !!number && !!text && !others.length && /^\d+(?:\.\d+)+\.?$/u.test(number.text) && !text.value

/** The lines around a box. A side without a line stays open. */
export function boxOf({ across, down }: Rules, area: Area) {
  const x = middleX(area)
  const y = middleY(area)
  const slack = 0.3 * area.height
  let left: Rule | undefined
  let right: Rule | undefined
  let top: Rule | undefined
  let bottom: Rule | undefined
  for (const rule of down) {
    if (rule.from > y || rule.to < y) continue
    if (rule.at <= area.x + slack && rule.at > (left?.at ?? -1)) left = rule
    if (rule.at >= rightOf(area) - slack && rule.at < (right?.at ?? Infinity)) right = rule
  }
  for (const rule of across) {
    if (rule.from > x || rule.to < x) continue
    if (rule.at <= area.y + slack && rule.at > (top?.at ?? -1)) top = rule
    if (rule.at >= bottomOf(area) - slack && rule.at < (bottom?.at ?? Infinity)) bottom = rule
  }
  return { left, right, top, bottom }
}

/** Text columns of the page. One entry, or none, when the text runs over the whole width. */
export function pageColumns({ lines, width }: Pick<Look, 'lines' | 'width'>): readonly Span[] {
  const cover = new Uint16Array(Math.ceil(width) + 1)
  for (const { cells } of lines)
    for (const cell of cells) {
      const letters = cell.words.filter(({ text }) => /^\p{L}{2,}/u.test(text)).length
      if (letters < 4 || cell.width < 0.15 * width || cell.width > 0.62 * width) continue
      for (let x = Math.floor(cell.x); x < rightOf(cell); x++) cover[x] = (cover[x] ?? 0) + 1
    }
  const columns: Span[] = []
  let from = -1
  let most = 0
  for (let x = 0; x <= cover.length; x++) {
    const count = cover[x] ?? 0
    if (count > 1) {
      if (from < 0) from = x
      most = Math.max(most, count)
    } else if (from >= 0) {
      if (most >= 5 && x - from > 0.15 * width) columns.push({ from, to: x })
      from = -1
      most = 0
    }
  }
  return columns
}

/** The usual space between lines of running text, in heights of a word. */
export function leadingOf(lines: readonly Line[]): number | undefined {
  const gaps: number[] = []
  for (const [i, { cells }] of lines.entries())
    for (const cell of cells) {
      if (cell.words.length < 6) continue
      const next = lines[i + 1]?.cells.find((one) => Math.abs(one.x - cell.x) < 0.5 * cell.height)
      const gap = next && (next.y - bottomOf(cell)) / cell.height
      if (next && next.words.length > 5 && gap !== undefined && gap < 1) gaps.push(gap)
    }
  return median(gaps)
}

/** The usual space between two words of running text, in heights of a word. */
export function spaceOf(lines: readonly Line[]): number {
  const inside = (least: number) =>
    lines.flatMap(({ cells }) =>
      cells.flatMap(({ words }) =>
        words.length < least
          ? []
          : words.slice(1).flatMap((word, i) => {
              const before = words[i]
              return before ? [(word.x - rightOf(before)) / before.height] : []
            }),
      ),
    )
  return median(inside(6)) ?? median(inside(2)) ?? 0
}

/** Columns of a page in which a table can lie. */
export function zoneOf(look: Look, at: number, place: Area): Span {
  const { lines, rules, letters, width } = look
  const all = { from: 0, to: width }
  const own = lines[at]
  if (!own) return all
  const { left, right, top, bottom } = boxOf(rules, place)
  const columns = pageColumns(look)
  const x = middleX(place)
  const column =
    columns.length > 1
      ? columns.find(({ from, to }) => x >= from - letters && x <= to + letters)
      : undefined
  if (!column) return all
  const crosses = ({ from, to }: Span) =>
    from < column.from - 2 * letters || to > column.to + 2 * letters
  // A line of the table that leaves the column shows a table over the whole page.
  const near = (rule: Rule | undefined) =>
    rule &&
    crosses(rule) &&
    !lines.some(
      ({ y, height, cells }) =>
        middleY({ y, height }) > Math.min(rule.at, place.y) &&
        middleY({ y, height }) < Math.max(rule.at, bottomOf(place)) &&
        cells.some((cell) => isSentence(cell, column)),
    )
  if (near(top) || near(bottom)) return all
  if (left && right) {
    // The other vertical lines of the same table start and end at the same places.
    const table = rules.down.filter(
      ({ from, to }) => Math.abs(from - left.from) < 4 && Math.abs(to - left.to) < 4,
    )
    if (table.some(({ at }) => at < column.from - 2 * letters || at > column.to + 2 * letters))
      return all
  }
  // So does a cell that lies across the gap between the columns.
  for (let i = Math.max(0, at - 3); i <= Math.min(lines.length - 1, at + 3); i++)
    for (const cell of lines[i]?.cells ?? []) {
      const span = spanOf(cell)
      if (!isSentence(cell, column) && crosses(span) && shared(span, column) > letters) return all
    }
  return { from: column.from - letters, to: column.to + letters }
}

/** The lines of a zone. A cell belongs to it with its middle. */
export const within = (lines: readonly Line[], { from, to }: Span): readonly Line[] =>
  lines.flatMap(({ cells }) => {
    const own = cells.filter((cell) => middleX(cell) >= from && middleX(cell) <= to)
    if (!own.length) return []
    const y = Math.min(...own.map((cell) => cell.y))
    return [{ y, height: Math.max(...own.map(bottomOf)) - y, cells: own }]
  })

/** Whether two lines have at least three cells each, which stand below each other. */
function goesOn({ cells: a }: Line, { cells: b }: Line) {
  const paired = (some: readonly Cell[], others: readonly Cell[]) =>
    some.filter((cell) => others.some((other) => shared(spanOf(cell), spanOf(other)) > 0)).length
  const least = Math.max(3, 0.8 * Math.max(a.length, b.length))
  return paired(a, b) >= least && paired(b, a) >= least
}

/** The vertical lines at a height. In a scan a line can have breaks. */
function withPieces(down: readonly Rule[], y: number, gap: number): readonly Rule[] {
  const found = down.filter(({ from, to }) => from <= y && to >= y)
  const near = new Set(
    down.filter(
      (rule) => !found.includes(rule) && found.some(({ at }) => Math.abs(at - rule.at) < 5),
    ),
  )
  for (const one of found)
    for (const rule of near)
      if (
        Math.abs(one.at - rule.at) < 5 &&
        Math.max(one.from, rule.from) - Math.min(one.to, rule.to) < gap
      ) {
        // The loop goes on with it.
        found.push(rule)
        near.delete(rule)
      }
  return found
}

/** The lines of the table around a line, by their distance. */
export function extentOf(
  lines: readonly Line[],
  at: number,
  { rules, letters, captions }: Look,
  place: Area,
  zone: Span,
  titles = true,
) {
  const named = new Set(captions.flatMap(({ words }) => words))
  const isTitle = ({ words }: Cell) => words.some((word) => named.has(word))
  const y = middleY(place)
  const crossing = withPieces(
    rules.down.filter(({ at }) => at >= zone.from - letters && at <= zone.to + letters),
    y,
    1.5 * letters,
  )
  const top = Math.min(...crossing.map(({ from }) => from))
  const bottom = Math.max(...crossing.map(({ to }) => to))
  /** Whether a height lies between the lines of a table that ends before the place. */
  const inOther = (at: number) => {
    if (crossing.some(({ from, to }) => from <= at && to >= at)) return false
    const others = rules.down.filter(
      (rule) =>
        rule.from <= at &&
        rule.to >= at &&
        rule.at >= zone.from - letters &&
        rule.at <= zone.to + letters,
    )
    const from = Math.min(...others.map((rule) => rule.from))
    const to = Math.max(...others.map((rule) => rule.to))
    // Only the headings can have vertical lines, and they are few.
    const rows = lines.filter((line) => middleY(line) > from && middleY(line) < to)
    const x = middleX(place)
    const around = others.some((rule) => rule.at < x) && others.some((rule) => rule.at > x)
    return around && others.length > 2 && rows.length > 5
  }
  const gapOf = (i: number) => {
    const [a, b] = [lines[i - 1], lines[i]]
    return a && b ? b.y - bottomOf(a) : Infinity
  }
  const near: number[] = []
  for (let i = Math.max(1, at - 4); i <= Math.min(lines.length - 1, at + 4); i++)
    if ((lines[i]?.cells.length ?? 0) > 1 && (lines[i - 1]?.cells.length ?? 0) > 1)
      near.push(gapOf(i))
  const most = Math.max(1.3 * letters, 2 * Math.max(0, ranked(near, 0.4) ?? 0) + 0.7 * letters)
  const stops = (line: Line | undefined, gap: number, before: Line | undefined) => {
    if (!line) return true
    if (titles && line.cells.some(isTitle)) return true
    const inside = crossing.length > 1 && middleY(line) > top && middleY(line) < bottom
    if (inside) return false
    if (isSection(line) || inOther(middleY(line))) return true
    const [only, ...others] = line.cells
    // Long tables have a wider gap after every few rows. Their columns go on.
    const far = gap > most && !(gap < 4.5 * letters && before && goesOn(before, line))
    return far || (!!only && !others.length && isSentence(only, zone))
  }
  let first = at
  while (first > 0 && !stops(lines[first - 1], gapOf(first), lines[first])) first--
  let last = at
  while (last < lines.length - 1 && !stops(lines[last + 1], gapOf(last + 1), lines[last])) last++
  // Text below the last line of the drawing is no row.
  const isEnd = (i: number) => {
    const [a, b, c] = [lines[i - 1], lines[i], lines[i + 1]]
    if (!a || !b || a.cells.length < 2 || b.cells.length > 1 || (c && c.cells.length > 1))
      return false
    const row = { from: a.cells[0]?.x ?? 0, to: rightOf(a.cells.at(-1) ?? { x: 0, width: 0 }) }
    const wide = rules.across.filter((rule) => shared(rule, row) > 0.9 * (row.to - row.from))
    const below = Math.min(...wide.map((rule) => rule.at).filter((at) => at > middleY(b)))
    return (
      wide.some((rule) => rule.at > middleY(a) && rule.at < middleY(b)) &&
      below > bottomOf(b) + 8 * letters
    )
  }
  for (let i = at; i > first; i--) if (isEnd(i)) first = i
  for (let i = at + 1; i < last; i++) if (isEnd(i)) return { first, last: i - 1 }
  return { first, last }
}
