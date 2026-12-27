import { holdsX, shared, spanOf } from './boxes.ts'
import type { Cell, Line } from './cells.ts'
import type { Placed } from './direction.ts'
import { remembered } from './once.ts'
import type { Look } from './table.ts'
import { unitsIn } from './units.ts'

/** Quantities that are often set for a test, and that say which row is meant. */
const setting =
  /\b(?:freq|chan|ch\b|temp|volt|supply|input|dist|spac|separat|gap|time|durat|dat[ae]|day|hour|week|month|year|age|angle|azimuth|tilt|phase|height|position|offset|speed|veloc|rate|band|bw\b|range|size|length|width|depth|diam|thick|pressure|humid|load|concentr|dose|wavelength|rpm|rotat|start|stop|step|setting|set.?point|nominal)/iu

/** A frequency or a temperature is mostly set, whatever language its heading has. */
const settingUnit = /^(?:[kmg]?hz|°[cf]|[℃℉])$/iu

/** "(min)" can be the lowest value, but not behind a word for a time. */
export const isQuantity = (heading: string) =>
  unitsIn(heading).length > 0 || /\b(?:time|duration|period)\b.*[([]\s*min\s*[)\]]/iu.test(heading)

/**
 * "Power (W)" is a quantity that was measured, so its numbers are values also where they tell rows
 * with the same name apart. "Frequency (MHz)" can say which row is meant.
 */
export const isReading = (heading: string) => {
  const units = unitsIn(heading)
  return units.length > 0 && !setting.test(heading) && !units.some((unit) => settingUnit.test(unit))
}

const count = /^\(?(\d{1,2}|\p{Ll})\)?\.?$/u
const orderOf = (text: string) => {
  const [, sign = ''] = count.exec(text) ?? []
  return /\d/u.test(sign) ? Number(sign) : sign ? sign.charCodeAt(0) - 96 : Number.NaN
}

/** Lines above a line in which a heading is looked for. */
const mostLines = 4

/**
 * Whether a line below the headings counts the columns: "1 | 2 | 3" or "(a) | (b) | (c)". Each number
 * has a heading of its own then. Below "Mode | Run" the numbers 1, 2 and 3 are names of runs.
 */
function isCount(cells: readonly Cell[], above: readonly Line[], below: Line | undefined) {
  if (cells.length < 3) return false
  const orders = cells.map(({ text }) => orderOf(text))
  if (!orders.every((order, i) => order === i + 1)) return false
  // The same line again is a row.
  if (below?.cells.map(({ text }) => text).join(' ') === cells.map(({ text }) => text).join(' '))
    return false
  // Only the first line below the headings can count the columns.
  const last = above.findLastIndex((line) => line.cells.filter(({ value }) => value).length > 1)
  const heads = above
    .slice(last + 1)
    .flatMap((line) => line.cells.filter(({ value, text }) => !value && /\p{L}/u.test(text)))
  const over = cells.map((cell) =>
    heads.findLast(
      (head) => shared(spanOf(head), spanOf(cell)) > 0 || holdsX(spanOf(head), cell.x),
    ),
  )
  if (!over[0] || new Set(over).size < 0.75 * cells.length) return false
  // "1 | 2 | 3" above "2 | 4 | 6" can be the first row of a table that counts its rows.
  const isPlain = cells.every(({ text }) => /^\d+$/u.test(text))
  return !isPlain || orderOf(below?.cells.toSorted((a, b) => a.x - b.x)[0]?.text ?? '') !== 2
}

const counts = remembered<readonly Line[], readonly Line[]>()

/** All lines that count the columns. They are no readings and no names. */
export const columnCounts = ({ lines }: Look): readonly Line[] =>
  counts(lines, '', () =>
    lines.filter(({ cells }, i) =>
      isCount(
        cells.toSorted((a, b) => a.x - b.x),
        lines.slice(Math.max(0, i - mostLines), i),
        lines[i + 1],
      ),
    ),
  )

const countWords = remembered<readonly Line[], ReadonlySet<Placed>>()

/** Whether a cell stands in a line that counts the columns. */
export function isColumnCount(look: Look, cell: Cell | undefined) {
  const [word] = cell?.words ?? []
  if (!word) return false
  return countWords(
    look.lines,
    '',
    () => new Set(columnCounts(look).flatMap(({ cells }) => cells.flatMap(({ words }) => words))),
  ).has(word)
}
