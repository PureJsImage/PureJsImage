import type { Cell } from './cells.ts'
import { type Fit, fitOf } from './names.ts'
import type { TableParts } from './table.ts'

/** The names that someone asks for, from the outer one to the inner one. */
export interface Asked {
  readonly row: readonly string[]
  readonly heading: readonly string[]
}

/** A cell of a table with its names, in the system of the upright page. */
export interface Read {
  readonly cell: Cell
  readonly table: TableParts
  readonly row: Fit | undefined
  readonly heading: Fit | undefined
  /** Cells beside this one hold all words of the row that are not in its name. */
  readonly beside: boolean
  /** Nothing is written at this crossing of a row and a column. */
  readonly empty: boolean
}

/** Where a table has no names of its own, all words of the question can stand around it. */
const standsAround = (asked: readonly string[], around: readonly string[]) =>
  asked.every((part) => around.some((text) => fitOf([part], [text]).level > 1))

export const isFit = (fit: Fit | undefined) => !fit || fit.level > 0

export const textsOf = (cells: readonly (Cell | undefined)[]) =>
  cells.flatMap((cell) => cell?.text ?? [])

/** What stands beside and above a cell. */
export interface Beside {
  /** Headings of groups and names of rows above it. */
  readonly groups: readonly string[]
  readonly left: readonly string[]
  readonly above: readonly string[]
}

/** The names of a cell against the question. */
export function compared(
  { row, heading }: Asked,
  table: TableParts,
  { left, above, groups }: Beside,
) {
  const { label, headings, context, title, corner } = table
  const around = textsOf([title, ...corner])
  // A table can have two columns of names. Their cells have no other words than the question.
  const names = left.filter((text) => isFit(fitOf([text], row)))
  const both = row.length > 0 && names.length > 0 ? fitOf(row, names) : undefined
  return {
    row: row.length
      ? rowFit(row, textsOf(label), textsOf([context]), [
          ...around,
          ...left,
          ...(label.length ? groups : []),
        ])
      : undefined,
    beside: !!both && isFit(both) && !both.extra.length,
    heading: heading.length
      ? withoutOwn(heading, textsOf(headings), [...around, ...textsOf([context]), ...above])
      : undefined,
  }
}

function withoutOwn(asked: readonly string[], names: readonly string[], around: readonly string[]) {
  const fit = fitOf(asked, names, around)
  if (names.length || fit.missing.length) return fit
  return { ...fit, level: standsAround(asked, around) ? 1 : 0 } as const
}

/** The name of a group counts when it was asked for, and only beside the own name of the row. */
function rowFit(
  asked: readonly string[],
  label: readonly string[],
  group: readonly string[],
  around: readonly string[],
): Fit {
  const own = withoutOwn(asked, label, around)
  // The name of a whole group does not say which of its rows is meant.
  if (own.level > 1 || !own.own || !group.length || fitOf(asked, group).level > 1) return own
  const both = fitOf(asked, [...group, ...label], around)
  if (both.level <= own.level) return own
  // "Large" of the group and "drum" of the row are no name of the row "Small drum".
  return both.level > 1 && own.extra.length ? { ...both, level: 1 } : both
}

type Fits = Pick<Read, 'row' | 'heading'>
export const levelOf = ({ row, heading }: Fits) => (row?.level ?? 3) + (heading?.level ?? 3)

/** The cells whose names are closest to the question. */
export function closestOf<T extends Fits>(cells: readonly T[]) {
  let left = cells
  for (const count of [
    levelOf,
    ({ row, heading }: T) => Number(row?.full ?? false) + Number(heading?.full ?? false),
    ({ row, heading }: T) => Number(row?.exact ?? false) + Number(heading?.exact ?? false),
  ]) {
    const most = Math.max(...left.map(count))
    left = left.filter((cell) => count(cell) === most)
  }
  return left
}
