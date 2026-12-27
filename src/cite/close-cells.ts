import { middleX, rightOf } from './boxes.ts'
import { type Cell, cellOf, type Line } from './cells.ts'

/** Lines on each side of a line that show where the columns are. */
const nearLines = 5

/** A number that stands behind a gap which is wider than one between words. */
export const numberBehindGap = ({ words }: Cell, letters: number) =>
  words.findIndex((word, i) => {
    const before = words[i - 1]
    return (
      !!before && word.x - rightOf(before) >= 0.45 * letters && cellOf(words.slice(i, i + 1)).value
    )
  })

/**
 * Columns can stand so close that the end of a name and the value beside it look like two words. The
 * lines around show the gap between them, and that both stand at a column.
 */
export function withCloseCells(lines: readonly Line[], letters: number): readonly Line[] {
  const least = 0.38 * letters
  const near = 0.3 * letters
  /** Whether two cells start, end or have their middle at one place. */
  const isLevel = (a: Cell, b: Cell) =>
    Math.min(
      Math.abs(a.x - b.x),
      Math.abs(rightOf(a) - rightOf(b)),
      Math.abs(middleX(a) - middleX(b)),
    ) < near
  /** Whether a cell, or the words from a wide gap on or up to it, stand at the place of a cell. */
  const hasLevel = ({ cells }: Line, part: Cell) =>
    cells.some(
      (one) =>
        isLevel(one, part) ||
        one.words.some((word, i) => {
          const next = one.words[i + 1]
          return (
            !!next &&
            next.x - rightOf(word) >= least &&
            (isLevel(cellOf(one.words.slice(0, i + 1)), part) ||
              isLevel(cellOf(one.words.slice(i + 1)), part))
          )
        }),
    )
  /** The lines above and those below. One side can belong to another table. */
  const around = (at: number, { y }: Line) =>
    [lines.slice(Math.max(0, at - nearLines), at), lines.slice(at + 1, at + nearLines + 1)]
      .map((some) =>
        some.filter(
          (line) => line.cells.length > 1 && Math.abs(line.y - y) < 2.5 * nearLines * letters,
        ),
      )
      .filter((some) => some.length > 0)
  return lines.map((line, at) => {
    let sides: readonly (readonly Line[])[] | undefined
    const cells = line.cells.flatMap((cell) => {
      const { words } = cell
      const gaps = words.slice(1).map((word, i) => word.x - rightOf(words[i] ?? word))
      if (!gaps.some((gap) => gap >= least)) return [cell]
      sides ??= around(at, line)
      const cuts = gaps.flatMap((gap, i) => {
        const [before, after] = [words[i], words[i + 1]]
        if (gap < least || !before || !after) return []
        const [from, to] = [rightOf(before), after.x]
        const x = (from + to) / 2
        // The columns of all rows can stand that close. Then the gaps of several lines are one gap.
        const isOpen = ({ cells }: Line) => {
          const all = cells.flatMap((one) => one.words)
          const next = all.findIndex((word) => middleX(word) > x)
          const [left, right] = [all[next - 1], all[next]]
          return (
            !!left &&
            !!right &&
            rightOf(left) < x &&
            right.x > x &&
            right.x - rightOf(left) >= least
          )
        }
        const isClosed = ({ cells }: Line) =>
          cells.some((one) => one.words.some((word) => word.x < x && rightOf(word) > x))
        // A gap twice as wide as between words sets off a number, also when longer names reach over it.
        const isNumber = gap >= 0.45 * letters && cellOf(words.slice(i + 1)).value
        const isGap = sides?.some((some) => {
          const open = some.filter(isOpen).length
          const closed = some.filter(isClosed).length
          return isNumber ? open > 0 && open >= closed : open > 1 && open > 3 * closed
        })
        return isGap ? [i + 1] : []
      })
      if (!cuts.length) return [cell]
      const all = [0, ...cuts, words.length]
      const parts = all.slice(1).map((end, i) => cellOf(words.slice(all[i], end)))
      const fits = parts.every((part) => sides?.flat().some((other) => hasLevel(other, part)))
      return fits ? parts : [cell]
    })
    return cells.length === line.cells.length ? line : { ...line, cells }
  })
}
