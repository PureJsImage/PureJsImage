import { type Cell, nameIn } from './cells.ts'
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
  /** The names of the row and the column themselves, without those of a group or a wide heading. */
  readonly inner: { readonly row: Fit | undefined; readonly heading: Fit | undefined }
  /** Cells beside this one hold all words of the row that are not in its name. */
  readonly beside: boolean
  /** Nothing is written at this crossing of a row and a column. */
  readonly empty: boolean
  /** The rows that it holds for, when these are several. */
  readonly rows?: readonly string[]
  /** It stands in another row of the same group and can hold for all of them. */
  readonly shared?: true
}

/** Where a table has no names of its own, all words of the question can stand around it. */
const standsAround = (asked: readonly string[], around: readonly string[]) =>
  asked.every((part) => around.some((text) => fitOf([part], [text]).level > 1))

export const isFit = (fit: Fit | undefined) => !fit || fit.level > 0

export const textsOf = (cells: readonly (Cell | undefined)[], textOf = nameIn) =>
  cells.flatMap((cell) => (cell ? textOf(cell) : []))

/**
 * Compare names without the numbers of their footnotes, and then with them. Someone who copies
 * "Shale average" with its small 1 from the page means the same name.
 */
function closer(cells: readonly Cell[], fitBy: (textOf: (cell: Cell) => string) => Fit): Fit {
  const plain = fitBy(nameIn)
  if (plain.level === 3 || cells.every((cell) => nameIn(cell) === cell.text)) return plain
  const whole = fitBy(({ text }) => text)
  return whole.level > plain.level ? whole : plain
}

/** The name in one cell against the question. */
export const fitIn = (asked: readonly string[], cell: Cell) =>
  closer([cell], (textOf) => fitOf(asked, [textOf(cell)]))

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
  const [name, lowest] = [label.at(-1), headings.at(-1)]
  return {
    inner: {
      row: row.length && name ? fitIn(row, name) : undefined,
      heading: heading.length && lowest ? fitIn(heading, lowest) : undefined,
    },
    row: row.length
      ? closer(label, (textOf) =>
          rowFit(row, textsOf(label, textOf), textsOf([context]), [
            ...around,
            ...left,
            ...(label.length ? groups : []),
          ]),
        )
      : undefined,
    beside: !!both && isFit(both) && !both.extra.length,
    heading: heading.length
      ? closer(headings, (textOf) =>
          withoutOwn(heading, textsOf(headings, textOf), [
            ...around,
            ...textsOf([context]),
            ...above,
          ]),
        )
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

type Compared = Pick<Read, 'row' | 'heading' | 'inner'>
/**
 * "Turbidity" below "Winter" is as close to the question "Turbidity" as a column with this name only:
 * a page can have a wide heading that was not found.
 */
const nameOf = (read: Compared, side: 'row' | 'heading') =>
  read.inner[side]?.level === 3 && (read[side]?.level ?? 0) > 1 ? read.inner[side] : read[side]

/** How close the names of a cell are to the question: more counts more, from the first one on. */
export const closeness = (read: Compared): readonly [number, number, number] => {
  const [row, heading] = [nameOf(read, 'row'), nameOf(read, 'heading')]
  return [
    levelOf({ row, heading }),
    Number(row?.full ?? false) + Number(heading?.full ?? false),
    Number(row?.exact ?? false) + Number(heading?.exact ?? false),
  ]
}

/** The cells whose names are closest to the question. */
export function closestOf<T extends Compared>(cells: readonly T[]) {
  let left = cells.map((cell) => ({ cell, close: closeness(cell) }))
  for (const i of [0, 1, 2] as const) {
    const most = Math.max(...left.map(({ close }) => close[i]))
    left = left.filter(({ close }) => close[i] === most)
  }
  return left.map(({ cell }) => cell)
}
