import type { Area } from '../engine/types.ts'
import { bottomOf, middleX, middleY, rightOf, type Span } from './boxes.ts'
import { type Cell, cellOf, isYear, type Line } from './cells.ts'
import { numberBehindGap } from './close-cells.ts'
import type { Placed } from './direction.ts'
import { type Plane, type Rules, styleOf } from './rules.ts'
import { isCaption } from './title.ts'

/** Lines on each side of a line that show where the columns are. */
const nearLines = 6
/** A bar with more words is a text. */
const mostWords = 24

interface Drawing {
  readonly rules: Rules
  readonly plane: Plane
  readonly letters: number
}

export interface Barred {
  readonly lines: readonly Line[]
  /** The first word of each cell that goes over all columns. */
  readonly bars: ReadonlySet<Placed>
}

const extent = ({ cells }: Line): Span => ({
  from: Math.min(...cells.map(({ x }) => x)),
  to: Math.max(...cells.map(rightOf)),
})

const isWords = ({ value, text }: Cell) => !value || isYear(text)

/** Lines above or below a line without a wide gap between them, the nearest one first. */
function near(lines: readonly Line[], at: number, step: 1 | -1, letters: number) {
  const found: Line[] = []
  let last = lines[at]
  for (let i = at + step; found.length < nearLines; i += step) {
    const next = lines[i]
    if (!next || !last) break
    const gap = step > 0 ? next.y - bottomOf(last) : last.y - bottomOf(next)
    if (gap > 2.5 * letters) break
    found.push(next)
    last = next
  }
  return found
}

const fullest = (lines: readonly Line[]) =>
  lines.reduce<Line | undefined>(
    (a, b) => (a && a.cells.length >= b.cells.length ? a : b),
    undefined,
  )

/** Whether each cell of a line starts, ends or has its middle at a column, or at several of them. */
function isAligned({ cells }: Line, around: readonly Line[], letters: number) {
  const most = 0.35 * letters
  const others = around.flatMap((line) => (line.cells.length > 1 ? line.cells : []))
  const row = fullest(around)?.cells ?? []
  return cells.every((cell) => {
    const middle = middleX(cell)
    return (
      others.some(
        (one) =>
          Math.abs(one.x - cell.x) < most ||
          Math.abs(rightOf(one) - rightOf(cell)) < most ||
          Math.abs(middleX(one) - middle) < most,
      ) ||
      row.some((from, i) =>
        row.slice(i + 1).some((to) => Math.abs((from.x + rightOf(to)) / 2 - middle) < most),
      )
    )
  })
}

/** What a line has around it. */
function bandOf(
  line: Line,
  above: Line | undefined,
  below: Line | undefined,
  row: Line,
  look: Drawing,
) {
  const { rules, plane } = look
  const { from, to } = extent(line)
  const y = middleY(line)
  const inside = (at: number, span: Span) =>
    rules.down.filter(
      (rule) => rule.from <= at && rule.to >= at && rule.at > span.from && rule.at < span.to,
    ).length
  const ruled = (top: number, bottom: number) =>
    rules.across.some(
      (rule) => rule.at > top && rule.at < bottom && rule.from <= from + 2 && rule.to >= to - 2,
    )
  const paper = (one: Line) =>
    styleOf(
      plane,
      one.cells.flatMap(({ words }) => words),
    ).paper
  const own = paper(line)
  /** Whether a line of the drawing runs down on each side of a line of cells. */
  const isFramed = (at: number, { from, to }: Span) => {
    const down = rules.down.filter((rule) => rule.from <= at && rule.to >= at)
    return down.some((rule) => rule.at < from) && down.some((rule) => rule.at > to)
  }
  const [frame, near] = [extent(row), below ?? line]
  const differs = (other: Line | undefined) => !other || Math.abs(paper(other) - own) >= 8
  return {
    /** No line of the drawing stands between its cells. */
    isOpen: !inside(y, { from, to }),
    /** Lines stand between the columns above or below. */
    hasColumns: [above, below].some((one) => one && inside(middleY(one), extent(row)) > 0),
    // A title between two tables with a frame stands outside of both.
    isClosed:
      (above ? ruled(middleY(above), y) : ruled(0, y)) &&
      !!below &&
      ruled(y, middleY(below)) &&
      (isFramed(y, { from, to }) || !isFramed(middleY(near), frame)),
    isShaded: (!!above || !!below) && differs(above) && differs(below),
  }
}

/** How far the middle of a line is from the middle of the table. */
function offMiddle(line: Line, row: Line, { rules, letters }: Drawing) {
  const [own, words] = [extent(line), extent(row)]
  const y = middleY(line)
  // The words of a column can end far from the edge of the table. The line above goes over all.
  const edge = rules.across.findLast(
    (rule) =>
      rule.at < y && y - rule.at < 3 * letters && rule.from < words.from && rule.to > words.to,
  )
  const spans = [words, ...(edge ? [edge] : [])]
  return Math.min(...spans.map(({ from, to }) => Math.abs(own.from + own.to - from - to) / 2))
}

/**
 * A cell that goes over all columns names the table or the rows below it. A wide gap between its words
 * is no border, because they do not stand at the columns. `lines` are the lines of an upright page.
 */
export function withBars(lines: readonly Line[], look: Drawing): Barred {
  const { letters } = look
  const bars = new Set<Placed>()
  const isBar = (line: Line, at: number) => {
    const { cells } = line
    const words = cells.reduce((sum, cell) => sum + cell.words.length, 0)
    if (words > mostWords || !cells.some(({ text }) => /\p{L}{2}/u.test(text))) return false
    if (cells.some((cell) => isCaption(cell.text) || numberBehindGap(cell, letters) > 0))
      return false
    const [over, under] = [near(lines, at, -1, letters), near(lines, at, 1, letters)]
    const around = [...over, ...under]
    const row = fullest(around)
    const [above, below] = [over[0], under[0]]
    if (!row || !below || row.cells.length < 2) return false
    // The headings can have several lines, and a group can stand above the first row.
    const first = under.findIndex((one) => one.cells.length > 1 && !one.cells.every(isWords))
    const isOverHeads =
      first > 0 && under.slice(0, first).some((one) => one.cells.length >= cells.length)
    // Above the headings of all columns.
    const isTop = !above || above.cells.length === 1 || line.y - bottomOf(above) > letters
    if (cells.length === 1) {
      const [only] = cells
      if (!only || row.cells.length < 3) return false
      if (offMiddle(line, row, look) > 0.8 * letters) return false
      if (only.x < extent(row).from + 2 * letters) return false
      if (isTop && isOverHeads && offMiddle(line, row, look) < 0.15 * letters) return true
      const band = bandOf(line, above, below, row, look)
      return band.isOpen && (band.isClosed || band.isShaded)
    }
    if (row.cells.length < cells.length || !cells.slice(1).every(isWords)) return false
    const fits = isAligned(line, around, letters)
    const band = bandOf(line, above, below, row, look)
    if (!band.isOpen) return false
    // Headings without lines between them stand at most of the columns, and have none below them.
    const isRow = fits && cells.length >= 0.7 * row.cells.length
    // A line with a cell at each of the columns has their headings.
    const isFull = isRow && cells.length > 2 && cells.length === row.cells.length
    if (band.hasColumns && band.isClosed) return (isOverHeads && !isFull) || !isRow
    // Two wide headings are not that exactly in the middle, because the names stand beside them.
    if (band.isClosed && isOverHeads && offMiddle(line, row, look) < 0.15 * letters) return true
    if (fits) return false
    if (band.isShaded) return true
    return isTop && isOverHeads
  }
  const made = lines.map((line, at): Line => {
    if (!isBar(line, at)) return line
    const cell = cellOf(line.cells.flatMap(({ words }) => words))
    const [first] = cell.words
    if (first) bars.add(first)
    return { ...line, cells: [cell] }
  })
  return { lines: made, bars }
}

/**
 * Titles without a number. One stands alone between the rows of a table and the headings of the next
 * one, which start with the same word as the ones before, or are marked while the title is in thick or
 * large letters.
 */
export function headLines(
  lines: readonly Line[],
  { plane, letters, rules }: Drawing,
): readonly Cell[] {
  const styles = new Map<Line, number>()
  const inkOf = (line: Line) => {
    const known = styles.get(line)
    if (known !== undefined) return known
    // The first cell is left out, because the names of all rows can be in thick letters.
    const cells = line.cells.length > 1 ? line.cells.slice(1) : line.cells
    const { ink } = styleOf(
      plane,
      cells.flatMap(({ words }) => words),
    )
    styles.set(line, ink)
    return ink
  }
  const isRow = (line: Line | undefined) =>
    !!line && line.cells.length > 1 && line.cells.some(({ value }) => value)
  /** The first words of all headings so far. */
  const firsts = new Set<string>()
  return lines.flatMap((line, at) => {
    const [first, second, ...more] = line.cells
    if (
      first &&
      more.length &&
      line.cells.every(isWords) &&
      lines.slice(at + 1, at + 4).some(isRow)
    )
      firsts.add(first.text)
    // The number of a section can stand far before its name.
    const isSection =
      !!second && !more.length && !second.value && /^\d+(?:\.\d+)+\.?$/u.test(first?.text ?? '')
    const only = isSection ? cellOf(line.cells.flatMap(({ words }) => words)) : first
    const others = isSection ? more : line.cells.slice(1)
    if (!only || others.length || (only.value && !isSection) || only.words.length > 14) return []
    if (!/\p{L}{2}/u.test(only.text) || /[.;,:]$/u.test(only.text)) return []
    const [over, under] = [near(lines, at, -1, letters), near(lines, at, 1, letters)]
    const [heads, ...rows] = under
    const row = rows.find(isRow)
    const isBelowRow = isRow(over[0])
    if ((over[0] && !isBelowRow) || !heads || !row || heads.cells.length < 2) return []
    if (!heads.cells.every(isWords)) return []
    const stands =
      inkOf(line) > 1.2 * inkOf(row) || only.height > 1.15 * (row.cells[0]?.height ?? 0)
    const isRepeated = heads.cells.length > 2 && firsts.has(heads.cells[0]?.text ?? '')
    if (isRepeated && (isBelowRow || stands)) return [only]
    if (!isBelowRow) return []
    const area: Area = { x: 0, width: 0, y: only.y, height: only.height }
    // The headings are in thick letters, on a background or above a line of their own.
    const isMarked =
      inkOf(heads) > 1.2 * inkOf(row) ||
      Math.abs(
        styleOf(
          plane,
          heads.cells.flatMap(({ words }) => words),
        ).paper -
          styleOf(
            plane,
            row.cells.flatMap(({ words }) => words),
          ).paper,
      ) >= 8
    const isInTable = rules.down.some(
      (rule) => rule.from < area.y - letters && rule.to > bottomOf(area) + letters,
    )
    return isMarked && stands && !isInTable ? [only] : []
  })
}

/** Whether a cell goes over all columns. */
export const isBar = ({ bars }: { readonly bars: Barred['bars'] }, { words: [word] }: Cell) =>
  !!word && bars.has(word)
