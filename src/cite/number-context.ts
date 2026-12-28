import type { Area } from '../engine/types.ts'
import { bottomOf, middleX, middleY, shared, spanOf } from './boxes.ts'
import { type Cell, holds } from './cells.ts'
import { Grid } from './drawn.ts'
import { remembered } from './once.ts'
import { cellsBetween } from './places.ts'
import type { Look, TableParts } from './table.ts'
import { declaresUnit, hasScale, isUnit, unitColumn, unitsIn } from './units.ts'

export interface NumberContext {
  readonly cell?: string | undefined
  readonly headings: readonly string[]
  readonly titles: readonly string[]
  /** The cell below "Unit" that is closest to the value, or another cell of its row that is a unit. */
  readonly column?: string | undefined
}

const bounds =
  /\b(?:over|under|minus|plus|above|below|about|between|at (?:least|most)|(?:more|less) than)\s+[-+]?\d|\d(?:\s*[a-zµ%]{1,6})?\s+(?:to\s+[-+]?\d|per\b|±|\+\/-)/iu

/** A bound, a range, a sign in words or a rate can change the meaning of the digits. */
export const isQualified = (text: string) =>
  bounds.test(text) ||
  [...text.matchAll(/\d\s*([^\s\d/]*)\s*\/\s*(\p{L}[^\s,;)]*)/gu)].some(([, above, below]) =>
    isUnit(`${above || 'm'}/${below}`),
  )

const extraHeading = (text: string) =>
  isUnit(text.replace(/^[([]|[)\]]$/gu, '')) ||
  (!/^[-+]?\d/u.test(text) && /[([,]/u.test(text) && unitsIn(text).length > 0)

const extras = remembered<Look, readonly Cell[]>()
/** Include the lines a search for a heading by name can skip, such as a row of units. */
export function numberContext(
  look: Look,
  place: Area,
  table: TableParts,
  title = table.title,
): NumberContext {
  const { lines, letters } = look
  const headings = table.headings.map((head) => head.text)
  const titles = title ? [title.text] : []
  let column: Cell | undefined
  const first = table.headings[0]
  const top = first?.y ?? table.area?.y ?? place.y
  const area = table.area
  const grid = Grid.of(look)
  const x = middleX(place),
    y = middleY(place)
  // A row can be one box without lines between its cells.
  const box = grid.at(x, y)
  const own =
    box &&
    !table.row.some(
      (one) => !holds(one, place) && middleX(one) > box.left && middleX(one) < box.right,
    )
      ? box
      : undefined
  // The same few lines can name hundreds of values.
  const near = extras(look, top, () =>
    cellsBetween(lines, top - 5 * letters, top + 5 * letters).filter(
      ({ text }) =>
        unitColumn.test(text) || declaresUnit(text) || hasScale(text) || extraHeading(text),
    ),
  )
  for (const other of near) {
    if (area && shared(spanOf(area), spanOf(other)) <= 0) continue
    if (
      bottomOf(other) < top &&
      (declaresUnit(other.text) || hasScale(other.text)) &&
      other.text !== title?.text
    )
      titles.push(other.text)
    if (other.y >= place.y || bottomOf(other) < top - letters) continue
    if (unitColumn.test(other.text)) {
      const below = grid.at(middleX(other), y)
      const unit = below
        ? grid.cell(below)
        : table.row.find((one) => shared(spanOf(one), spanOf(other)) > 0)
      // "Unit" can also name the devices down the left edge.
      const label = table.label[0]
      if (
        unit &&
        !holds(unit, place) &&
        (!label || !holds(label, unit) || isUnit(unit.text)) &&
        (!column || Math.abs(middleX(unit) - x) < Math.abs(middleX(column) - x))
      )
        column = unit
    }
    if (headings.includes(other.text) || !extraHeading(other.text)) continue
    const isOver = own
      ? middleX(other) > own.left && middleX(other) < own.right
      : shared(spanOf(other), spanOf(place)) > 0
    if (isOver) headings.push(other.text)
  }
  // A unit alone in a cell can contradict the heading, whatever its column is called.
  // One letter can also be a phase or a polarization.
  column ??= table.row.find((one) => one.text.length > 1 && isUnit(one.text) && !holds(one, place))
  return { headings, titles, column: column?.text }
}
