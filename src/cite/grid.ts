import type { Area } from '../engine/types.ts'
import { middleX, middleY, rightOf } from './boxes.ts'
import { aboutNumbers, type Cell, type Line, sameLine } from './cells.ts'
import { quoted } from './choose.ts'
import { type Box, columnOf, Grid, middleOf, rowOf } from './drawn.ts'
import { headsOf, partsOf } from './grid-heads.ts'
import {
  goesOnBelow,
  halfOf,
  hasTwin,
  labelsOf,
  mayName,
  pairsOf,
  sectionIn,
} from './grid-names.ts'
import type { Look, OtherName, TableParts } from './table.ts'
import { headLineOf, isCaption, titleOf } from './title.ts'

/** A cell with more words than that holds a text or a chart, and names no row. */
const isShort = ({ words }: Cell) => words.length <= 30

const goesOn = (upper: string, lower: string) =>
  /^(?:[(（&/,]|\p{Ll})/u.test(lower) || /[-\u2010\u00ad,;&/(（]$/u.test(upper)

const holds = (cell: Cell, place: Area) =>
  sameLine(cell, place) && middleX(place) >= cell.x - 1 && middleX(place) <= cell.x + cell.width + 1

/**
 * Parts of a table with drawn cells around a place, or nothing when its cells are not drawn. `single`
 * says that no cell holds several rows.
 */
export function gridAt(look: Look, place: Area, single = false): TableParts | undefined {
  const grid = new Grid(look)
  const [x, y] = [middleX(place), middleY(place)]
  const own = grid.at(x, y)
  const text = own && grid.cell(own)
  if (!own || !text) return
  // Several columns between two lines are no single cell.
  const line = grid.lines(own).find(({ cells }) => cells.some((cell) => holds(cell, place)))
  if (!line) return
  const gapTo = (cell: Cell) => Math.max(cell.x - rightOf(place), place.x - rightOf(cell))
  const isNumber = (cell: Cell) => cell.value || /^\S*\d\S*$/u.test(cell.text)
  if (line.cells.some((cell) => isNumber(cell) && gapTo(cell) > look.letters)) return
  // Nor are lines that all part at the same place, as in "A4 | 210 x 297" over "A5 | 148 x 210".
  const starts = grid.lines(own).map(({ cells }) => cells.map((cell) => cell.x))
  const isParted = (x: number) =>
    starts.every((xs) => xs.length > 1 && xs.some((one) => Math.abs(one - x) < 0.5 * look.letters))
  if (!single && starts.length > 1 && line.cells.slice(1).some((cell) => isParted(cell.x))) return
  const middle = (own.top + own.bottom) / 2
  const before = grid.walk(own, 'left', middle)
  const after = grid.walk(own, 'right', middle)
  if (!before.length && !after.length) return
  const above = grid.walk(own, 'up', x)
  const below = grid.walk(own, 'down', x)
  if (!above.length && !below.length) return
  const left = Math.min(own.left, ...before.map((box) => box.left))
  const right = Math.max(own.right, ...after.map((box) => box.right))
  /** A row with one cell. A drawing beside the table can have its height. */
  const isFull = (box: Box) =>
    box !== own &&
    (before.length > 0 || box.right > own.right + grid.near) &&
    box.left <= left + grid.near &&
    box.right >= own.right - grid.near &&
    rowOf(grid, box).every((other) => other === box || other.bottom >= own.bottom)
  if (
    !single &&
    (rowsInside(grid, own, before.length ? before : after) || namesInside(grid, own, before, after))
  )
    return

  const heads = headsOf(grid, own, above, below, isFull)
  const all = [...before.toReversed(), own, ...after]
  const half = halfOf(grid, all, before.length, heads.boxes)
  const isHalf = half.to - half.from < all.length
  const pairs = isHalf ? undefined : pairsOf(grid, all, before.length, heads.boxes)
  const pair = pairs?.sure ? pairs.name : undefined
  const mine = before.slice(0, before.length - half.from)
  // Days of a month and lists of codes go on from row to row, so the first number names nothing.
  const labels = pair
    ? [pair]
    : goesOnBelow(grid, own, heads.boxes)
      ? []
      : labelsOf(grid, own, mine, heads.boxes)
  const notes: string[] = []
  if (pairs && !pair)
    notes.push(
      `Names stand in two columns of these rows, and this row can belong to ${quoted(grid.cell(pairs.name)?.text ?? '')}. Look at the page.`,
    )
  const label = labels.flatMap((box) => grid.cell(box) ?? []).filter(isShort)
  const [group] = labels
  if (group && group.bottom <= own.top + grid.near)
    notes.push('The first cell of this row is empty. The name above it is shown.')
  // The line above goes on to the left of the first cell that was found.
  const goesOn = look.rules.across.some(
    ({ at, from, to }) =>
      Math.abs(at - own.top) <= grid.near && from < left - 2 * grid.near && to > own.right - 1,
  )
  if (goesOn) notes.push('A cell on the left has no complete border, so a name can be missing.')
  if (labels.length && !label.length) notes.push('This row has no name of its own.')
  if (labels.length === 1 && !pair && hasTwin(grid, own, labels, heads.boxes))
    notes.push('Another row has the same name as this row. Look at the page.')
  if (labels.length && !pair && mayName(grid, labels, mine, heads.boxes))
    notes.push('The name of this row can have more words. Look at the page.')
  const [name] = label
  const names = before.find((box) => name && grid.cell(box) === name)
  const column = names ? columnOf(grid, names) : []
  notes.push(
    ...aboutNumbers(
      label,
      column.flatMap((box) => grid.cell(box) ?? []),
    ),
  )
  const cells = heads.boxes.flatMap((box) => grid.cell(box) ?? [])
  const headings = cells.filter(isShort)
  if (heads.boxes.length && !cells.length) notes.push('The heading of this column is empty.')
  if ((heads.missing && !pair) || headings.length < cells.length)
    notes.push('No heading was found above this value. Look at the page.')
  if (heads.inner)
    notes.push(
      'The heading stands over a wider part here, and one can be missing. Look at the page.',
    )
  if (heads.guess)
    notes.push('Nothing marks the headings of this table. The first row is taken for them.')

  const top = Math.min(own.top, ...above.map((box) => box.top))
  const bottom = Math.max(own.bottom, ...below.map((box) => box.bottom))
  const inside = look.lines.flatMap((line) => {
    if (middleY(line) < top || middleY(line) > bottom) return []
    const cells = line.cells.filter((cell) => middleX(cell) > left && middleX(cell) < right)
    return cells.length ? [{ ...line, cells }] : []
  })
  // A first row over the whole width names the table.
  const first = above.at(-1)
  const caption = first && isFull(first) ? grid.cell(first) : undefined
  const zone = { from: left, to: right }
  const lowest = Math.max(...heads.boxes.map(({ bottom }) => bottom))
  const isOver = (box: Box) => middleOf(box) < lowest
  const beside = heads.boxes.flatMap((box) => rowOf(grid, box))
  const isCorner = (box: Box) => !!names && box.left < names.right && box.right > names.left
  const cellsIn = (boxes: readonly Box[]) => boxes.flatMap((box) => grid.cell(box) ?? [])
  const context = sectionOf(grid, own, above, before.at(-1), isFull, heads.boxes)
  const textsOf = (boxes: readonly Box[]) => cellsIn(boxes).map(({ text }) => text)
  const [rowNames, columnNames] = [textsOf(labels), textsOf(heads.boxes)]
  const otherColumns = heads.boxes.flatMap((head) => {
    const own = grid.cell(head)?.text ?? ''
    const exact = textsOf(heads.boxes.filter(({ bottom }) => bottom > middleOf(head)))
    const others = rowOf(grid, head).filter((box) => !heads.boxes.includes(box) && !isCorner(box))
    return textsOf(others).map((text): OtherName => ({ text, own, exact, across: rowNames }))
  })
  const firsts = isHalf ? all.filter((_, i) => i % (half.to - half.from) === 0) : []
  const beyond = pair ? [...before, ...after] : firsts.filter((box) => !labels.includes(box))
  const otherRows = [...labels, ...beyond].flatMap((name) => {
    const mine = grid.cell(pair ?? (beyond.includes(name) ? (labels[0] ?? name) : name))
    const right = textsOf(labels.filter((box) => box.right > name.left + grid.near))
    return columnOf(grid, name).flatMap((box) => {
      const cell = grid.cell(box)
      if (!cell || cell === mine || isOver(box) || (cell.value && !mine?.value)) return []
      // A row with one cell names a group of rows.
      const alone = rowOf(grid, box).every((one) => one === box || !grid.cell(one))
      const exact = alone ? rowNames : right
      const own = (alone ? context : mine)?.text ?? ''
      return textsOf([box]).map((text): OtherName => ({ text, own, exact, across: columnNames }))
    })
  })
  return {
    row: (pair ? [pair, own] : all.slice(half.from, half.to))
      .filter((box) => box.bottom - box.top < 6 * (own.bottom - own.top))
      .flatMap((box) => grid.cell(box) ?? []),
    rest: [],
    label,
    headings,
    title:
      (caption && isCaption(caption.text) ? caption : undefined) ??
      titleOf(look, zone, inside) ??
      caption ??
      headLineOf(look, { x: left, y: top, width: right - left, height: bottom - top }),
    context,
    corner: cellsIn([...beside.filter(isCorner), ...column.filter(isOver)]),
    others: [...otherColumns, ...otherRows],
    notes,
  }
}

/**
 * Whether several rows stand between two lines of the drawing. Then the cells next to a place have a
 * line for each of its lines.
 */
function rowsInside(grid: Grid, own: Box, others: readonly Box[]) {
  const lines = grid.lines(own)
  if (lines.length < 2) return false
  if (lines.length > 25) return true
  return others.some((box) => {
    const names = grid.lines(box)
    const texts = names.map(({ cells }) => cells.map((cell) => cell.text).join(' '))
    return (
      names.length === lines.length &&
      texts.every((text, i) => !i || !goesOn(texts[i - 1] ?? '', text)) &&
      lines.every((line, i) => {
        const other = names[i]
        return other && sameLine({ x: 0, width: 0, ...line }, { x: 0, width: 0, ...other })
      })
    )
  })
}

/** The same when one of the rows has no name, so that only the other values have as many lines. */
function namesInside(grid: Grid, own: Box, [name]: readonly Box[], after: readonly Box[]) {
  const lines = grid.lines(own)
  const names = name ? grid.lines(name) : []
  const areEqual = (a: readonly Line[], b: readonly Line[]) =>
    a.every((line) =>
      b.some((other) => sameLine({ x: 0, width: 0, ...line }, { x: 0, width: 0, ...other })),
    )
  const beside = after.map((box) => grid.lines(box))
  return (
    names.length > 1 &&
    names.length < lines.length &&
    lines.length <= 25 &&
    beside.length > 1 &&
    beside.every((other) => other.length === lines.length && areEqual(lines, other)) &&
    areEqual(names, lines) &&
    names.every(
      ({ cells }, i) => !i || !goesOn(names[i - 1]?.cells.at(-1)?.text ?? '', cells[0]?.text ?? ''),
    )
  )
}

/** The name of a group of rows: a row with one cell, or with a text only in its first cell. */
function sectionOf(
  grid: Grid,
  own: Box,
  above: readonly Box[],
  first: Box | undefined,
  isFull: (box: Box) => boolean,
  heads: readonly Box[],
): Cell | undefined {
  for (const box of above) {
    if (heads.includes(box)) return
    const cell = grid.cell(box)
    if (partsOf(grid, box, own)) continue
    if (isFull(box)) {
      if (cell && box !== above.at(-1)) return cell
      continue
    }
    const name = first && sectionIn(grid, box)
    if (name && name.left < first.right && name.bottom <= own.top + grid.near)
      return grid.cell(name)
  }
  return
}
