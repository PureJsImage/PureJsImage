import type { Area } from '../engine/types.ts'
import { isUnit } from '../pdf-pages/units.ts'
import { bottomOf, middleX, middleY, rightOf, shared, spanOf } from './boxes.ts'
import { type Cell, holds } from './cells.ts'
import { Grid } from './drawn.ts'
import { remembered } from './once.ts'
import { cellsBetween } from './places.ts'
import type { Look, TableParts } from './table.ts'
import { declaration, factor, namedUnits, unitColumn } from './units.ts'

export interface NumberContext {
  readonly cell?: string | undefined
  readonly headings: readonly string[]
  readonly titles: readonly string[]
  readonly columns: readonly string[]
}

/** A bound, a range, a sign in words or a rate can change the meaning of the digits. */
export const qualified =
  /\b(?:over|under|minus|plus|above|below|about|between|at (?:least|most)|(?:more|less) than)\s+[-+]?\d|\d(?:\s*[a-zµ%]{1,6})?\s+(?:to\s+[-+]?\d|per\b|±|\+\/-)|\d(?:\s+\S*)?\/\p{L}/iu

const extraHeading = (text: string) =>
  isUnit(text.replace(/^[([]|[)\]]$/gu, '')) ||
  (!/^[-+]?\d/u.test(text) && /[([,]/u.test(text) && namedUnits(text).length > 0)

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
  const columns: string[] = []
  const first = table.headings[0]
  const top = first?.y ?? table.area?.y ?? place.y
  const area = table.area
  const grid = Grid.of(look)
  const x = middleX(place),
    y = middleY(place)
  // The same few lines can name hundreds of values.
  const near = extras(look, top, () =>
    cellsBetween(lines, top - 5 * letters, top + 5 * letters).filter(
      ({ text }) =>
        unitColumn.test(text) || declaration.test(text) || factor.test(text) || extraHeading(text),
    ),
  )
  for (const other of near) {
    if (area && shared(spanOf(area), spanOf(other)) <= 0) continue
    if (
      bottomOf(other) < top &&
      (declaration.test(other.text) || factor.test(other.text)) &&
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
      if (unit && !holds(unit, place) && (!label || !holds(label, unit) || isUnit(unit.text)))
        columns.push(unit.text)
    }
    if (headings.includes(other.text) || !extraHeading(other.text)) continue
    const box = grid.at(x, y)
    const over = box
      ? middleX(other) > box.left && middleX(other) < box.right
      : other.x <= x && rightOf(other) >= place.x
    if (over) headings.push(other.text)
  }
  return { headings, titles, columns }
}
