import type { Area } from '../engine/types.ts'
import { bottomOf, middleX, middleY, shared, spanOf } from './boxes.ts'
import { type Cell, cellOf, sameLine } from './cells.ts'
import type { Grid } from './drawn.ts'
import type { Asked, Read } from './fits.ts'
import { fitOf } from './names.ts'
import type { TableParts } from './table.ts'

/** The same for all lines of one cell. */
export const namesOf = ({ label, headings }: TableParts) => `${keyOf(label)}|${keyOf(headings)}`
export const keyOf = (cells: readonly Cell[]) =>
  cells.map(({ text, x, y }) => `${text} ${Math.round(x)} ${Math.round(y)}`).join('|')
/**
 * Lines right below each other with the same names are one cell, unless a line is drawn between them.
 * `isOther` can know more about two of them.
 */
export function joined<T extends Pick<Read, 'cell' | 'table' | 'empty'>>(
  reads: readonly T[],
  grid: Grid,
  isOther: (upper: Cell, lower: Cell) => boolean = () => false,
): readonly T[] {
  const { letters, rules } = grid.look
  const isParted = (upper: Cell, lower: Cell) => {
    const [x, from, to] = [middleX(lower), middleY(upper), middleY(lower)]
    return rules.across.some(
      (rule) => rule.at > from && rule.at < to && rule.from <= x && rule.to >= x,
    )
  }
  const boxOf = (cell: Cell) => grid.at(middleX(cell), middleY(cell))
  const result: T[] = []
  for (const read of [...reads].sort((a, b) => a.cell.y - b.cell.y)) {
    const box = boxOf(read.cell)
    const at = result.findIndex(({ cell, table, empty }) => {
      // Rows without a name are one only inside a drawn cell.
      const isOne = box && boxOf(cell) ? box === boxOf(cell) : table.label.length > 0
      return (
        !empty &&
        isOne &&
        shared(spanOf(cell), spanOf(read.cell)) > 0 &&
        read.cell.y - bottomOf(cell) < letters &&
        read.cell.y > cell.y &&
        namesOf(table) === namesOf(read.table) &&
        !isParted(cell, read.cell) &&
        !isOther(cell, read.cell)
      )
    })
    const above = result[at]
    if (above) result[at] = { ...above, cell: cellOf([...above.cell.words, ...read.cell.words]) }
    else result.push(read)
  }
  return result
}

/** The words of a cell that are the asked names, when it has more of them. */
function spotOf(cells: readonly Cell[], asked: readonly string[]) {
  for (const { words } of cells)
    for (let from = 0; from < words.length; from++)
      for (let to = words.length; to > from; to--) {
        const spot = cellOf(words.slice(from, to))
        if (to - from < words.length && fitOf(asked, [spot.text]).full) return spot
      }
  return
}

/**
 * Whether the asked words are a part of the heading that stands over another column. Two headings
 * can be read as one, and `others` are the values below them.
 */
export function isBesideHeading(
  { cell, table: { headings } }: Read,
  asked: readonly string[],
  others: readonly Cell[],
) {
  const [spot, rest] = partsOf(headings, asked)
  const isUnder = (one: Cell, name: Area) => shared(spanOf(one), spanOf(name)) > 0
  return (
    !!spot &&
    !isUnder(cell, spot) &&
    rest.some((word) => isUnder(cell, word)) &&
    others.some((one) => isUnder(one, spot) && !isUnder(one, cell))
  )
}

/** Whether the asked words are a whole line of the name, and the value stands beside another line. */
export function isBesideRow({ cell, table: { label } }: Read, asked: readonly string[]) {
  const [spot, rest] = partsOf(label, asked)
  return (
    !!spot &&
    !sameLine(cell, spot) &&
    rest.some((word) => sameLine(word, cell)) &&
    !rest.some((word) => sameLine(word, spot))
  )
}

/** The asked words in a cell with more words, and the other words of this cell. */
function partsOf(cells: readonly Cell[], asked: readonly string[]) {
  const spot = spotOf(cells, asked)
  const own = cells.find(({ words }) => spot?.words.every((word) => words.includes(word)))
  return [spot, own?.words.filter((word) => !spot?.words.includes(word)) ?? []] as const
}

/** Two headings, or the names of two rows, can be read as one. The closer words belong to a cell. */
export function nearest(reads: readonly Read[], asked: Asked, letters: number): readonly Read[] {
  if (reads.length < 2 || reads.length > 8) return reads
  for (const [side, middle] of [
    ['heading', middleX],
    ['row', middleY],
  ] as const) {
    if (reads.some((read) => (read[side]?.level ?? 3) > 2)) continue
    const far = reads.map(({ cell, table }) => {
      const spot = spotOf(side === 'row' ? table.label : table.headings, asked[side])
      return spot ? Math.abs(middle(spot) - middle(cell)) : Infinity
    })
    const least = Math.min(...far)
    if (far.filter((one) => one < least + letters).length === 1)
      return reads.filter((_, i) => far[i] === least)
  }
  return reads
}
