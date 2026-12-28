import type { Area } from '../engine/types.ts'
import { bottomOf, median, rightOf, type Span, spanOf } from './boxes.ts'
import { type Cell, cellOf, type Line } from './cells.ts'
import { type Rule, styleOf } from './rules.ts'
import type { Look } from './table.ts'

const caption =
  /^(?:table|tab\.|tabelle|tableau|tabla|tabella|figure|fig\.|chart|exhibit|schedule|annex|plate)\s*(?:no\.?\s*)?(?:[a-z]{0,2}[-.]?\d+(?:[-.]\d+)*[a-z]?|(?<!\p{L})(?:[ivxlc]+|[a-z])\b)(?=(.*)$)/iu

/** A line right below a table with more words is no note of it. */
const mostNote = 7

/** "Table 2: Datasets" is a caption, and "Table 2 shows" is the start of a sentence. */
export function isCaption(text: string) {
  if (/^[表図圖图]\s*[\d一二三四五六七八九十]/u.test(text.trim().normalize('NFKC'))) return true
  const [, rest] = caption.exec(text.trim()) ?? []
  return rest !== undefined && !/^\)?,?\s+\p{Ll}/u.test(rest)
}

export const isFigure = (text: string) => /^(?:fig|[図圖图])/iu.test(text)

/** All captions of a page, each with its further lines. */
export function captionsOf(
  lines: readonly Line[],
  across: readonly Rule[],
  letters: number,
  columns: readonly Span[],
): readonly Cell[] {
  const right = Math.max(0, ...lines.flatMap(({ cells }) => cells.map(rightOf)))
  const edgeOf = (cell: Cell) =>
    (columns.length > 1 &&
      columns.find((span) => cell.x >= span.from - letters && cell.x < span.to)?.to) ||
    right
  return lines.flatMap(({ cells }, line) =>
    cells
      .filter(({ text }) => isCaption(text))
      .map((cell) => withRest(lines, line, cell, across, letters, edgeOf(cell))),
  )
}

const overlaps = (cell: Cell, { from, to }: { readonly from: number; readonly to: number }) =>
  cell.x + cell.width > from && cell.x < to

/** The caption of a table, above or below it. */
export function titleOf(
  { lines: all, captions, letters, rules }: Look,
  zone: { readonly from: number; readonly to: number },
  table: readonly Line[],
): Cell | undefined {
  const [first] = table
  const last = table.at(-1)
  if (!first || !last) return
  const rows = all.filter(
    ({ cells }) => cells.filter((cell) => overlaps(cell, zone) && !isCaption(cell.text)).length > 1,
  )
  const reach = 5 * letters
  /**
   * Two lines of one length below each other are the top or the end of a table. Its first line can be
   * one wide heading, and its headings can run upwards.
   */
  const isDrawn = (cell: Cell, above: boolean) => {
    const x = cell.x + cell.width / 2
    const near = rules.across.filter(({ at, from, to }) => {
      const gap = above ? cell.y - at : at - bottomOf(cell)
      return gap > 0 && gap < reach && from <= x && to >= x
    })
    return near.some((one) =>
      near.some(
        ({ at, from, to }) =>
          at > one.at + letters &&
          Math.abs(from - one.from) < letters &&
          Math.abs(to - one.to) < letters,
      ),
    )
  }
  /** Whether a table is next to a side of a caption. A sentence or a space can be between them. */
  const beside = (cell: Cell, above: boolean) =>
    isDrawn(cell, above) ||
    rows.some((row) => {
      const gap = above ? cell.y - bottomOf(row) : row.y - bottomOf(cell)
      return gap > -0.3 * letters && gap < reach
    })
  // Captions of two tables can stand at the same distance. Their page has one habit: the first one
  // has no rows above it, or the last one has none below it.
  let habit = 0
  /** A title below its table stands right below it, and not behind a sentence of the text. */
  const isBehindText = (cell: Cell) => {
    const before = all.findLast(
      (line) =>
        bottomOf(line) < cell.y + 0.3 * letters && line.cells.some((one) => overlaps(one, zone)),
    )
    const [text, ...others] = before?.cells ?? []
    return !!text && !others.length && text.words.length > mostNote && !isCaption(text.text)
  }
  for (const cell of captions) {
    if (!overlaps(cell, zone) || isFigure(cell.text) || !isCaption(cell.text)) continue
    habit += Number(beside(cell, false)) - Number(beside(cell, true) && !isBehindText(cell))
  }
  const heads: { cell: Cell; cost: number }[] = []
  for (const cell of captions) {
    if (!overlaps(cell, zone)) continue
    const above = bottomOf(cell) <= first.y + 0.5 * letters
    if (!above && cell.y < bottomOf(last) - 0.5 * letters) continue
    // A title without a number was found by the headings below it.
    const isPlain = !isCaption(cell.text)
    if (isPlain && !above) continue
    const gap = (above ? first.y - bottomOf(cell) : cell.y - bottomOf(last)) / letters
    if (gap >= 5 || (isFigure(cell.text) && gap >= 2)) continue
    // The rows on its other side are the ones of another table.
    // Without a habit, a caption between two tables names the next one.
    const taken = !isPlain && beside(cell, above) && (above ? habit < 0 : habit >= 0)
    const against = !isPlain && (above ? habit < 0 : habit > 0)
    heads.push({
      cell,
      cost: gap + (taken ? 20 : 0) + (against ? 10 : 0) + (isFigure(cell.text) ? 5 : 0),
    })
  }
  heads.sort((a, b) => a.cost - b.cost)
  const [near] = heads
  return near && near.cost < 20 ? near.cell : undefined
}

/** A caption can run over several lines. */
function withRest(
  all: readonly Line[],
  line: number,
  cell: Cell,
  across: readonly Rule[],
  letters: number,
  edge: number,
): Cell {
  let whole = cell
  for (let i = line + 1; i < all.length && whole.words.length < 80; i++) {
    const under = all[i]?.cells.filter(
      (one) => one.x < whole.x + whole.width && whole.x < one.x + one.width,
    )
    const [next, ...others] = under ?? []
    if (!next) continue
    const gap = next.y - bottomOf(whole)
    const middle = next.x + next.width / 2
    const drawn = across.some(
      ({ at, from, to }) =>
        at > bottomOf(whole) - 0.3 * letters &&
        at < next.y + 0.3 * letters &&
        from <= middle &&
        to >= middle &&
        // An underlined word is no border.
        to - from > 0.5 * next.width,
    )
    // The next line starts at the left edge, below the first words behind the number, or in the middle.
    const aligned =
      cell.words.slice(0, 4).some(({ x }) => Math.abs(next.x - x) < letters) ||
      Math.abs(middle - whole.x - whole.width / 2) < letters
    if (others.length || drawn || !aligned || gap > 0.6 * letters || next.value) break
    if (isCaption(next.text)) break
    // The first word would have found room, so this is the first of several headings.
    const free = edge - rightOf(whole) > (next.words[0]?.width ?? 0) + letters
    const beside = all[i]?.cells.some((one) => one.x > rightOf(next) && one.x < edge)
    if (free && beside) break
    if (whole.words.length > 3 && startsHeadings(all, i, next, letters, free)) break
    whole = cellOf([...whole.words, ...next.words])
  }
  return whole
}

/**
 * Whether a short cell below a caption is the first line of a heading. Other headings start beside it
 * or beside its next line.
 */
function startsHeadings(
  all: readonly Line[],
  at: number,
  cell: Cell,
  letters: number,
  free: boolean,
) {
  if (cell.words.length > 4) return false
  const isShort = (one: Cell) => one.words.length < 5 && !one.value
  const near = (all[at]?.cells ?? []).filter(
    (one) => one !== cell && Math.max(one.x - rightOf(cell), cell.x - rightOf(one)) < 12 * letters,
  )
  if (near.length) return near.every(isShort)
  const next = all[at + 1]
  if (!next || next.y - bottomOf(cell) > 0.3 * letters) return false
  // The other headings stand at the middle of this one, which has several lines.
  if (next.y < bottomOf(cell) - 0.2 * letters && next.cells.every(isShort)) return true
  if (!next.cells.some((one) => one.x < rightOf(cell) && cell.x < rightOf(one))) return false
  // A word or two that would have found room in the caption.
  if (free && cell.words.length < 3 && !cell.text.startsWith('(')) return true
  return next.cells.length > 1 && next.cells.every(isShort)
}

/** A short line of bold or large letters right above a table without a caption. */
export function headLineOf({ lines, plane, letters }: Look, table: Area): Cell | undefined {
  const inside = lines.flatMap(({ cells }) =>
    cells.filter(
      (cell) =>
        cell.y >= table.y &&
        bottomOf(cell) <= bottomOf(table) &&
        cell.x < rightOf(table) &&
        !cell.value,
    ),
  )
  const line = lines.findLast((one) => {
    const middle = one.y + one.height / 2
    return middle < table.y && one.cells.some((cell) => overlaps(cell, spanOf(table)))
  })
  const [only, ...others] = line?.cells.filter((cell) => overlaps(cell, spanOf(table))) ?? []
  if (!only || others.length || table.y - bottomOf(only) > 2 * letters) return
  if (only.words.length > 12 || /[.;,]$/u.test(only.text) || only.value) return
  const usual = median(inside.map(({ height }) => height)) ?? letters
  const ink = median(inside.map(({ words }) => styleOf(plane, words).ink)) ?? 1
  const stands = only.height > 1.15 * usual || styleOf(plane, only.words).ink > 1.2 * ink
  return stands ? only : undefined
}
