import type { Area } from '../engine/types.ts'
import { middleX, middleY, rightOf } from './boxes.ts'
import { type Cell, isLoose, sameLine } from './cells.ts'
import { type Box, columnOf, Grid, middleOf, rowOf } from './drawn.ts'
import { headsOf, partsOf } from './grid-heads.ts'
import { goesOnBelow, halfOf, labelsOf, namesAbove, pairsOf, sectionIn } from './grid-names.ts'
import { isRemark } from './group-end.ts'
import { remembered } from './once.ts'
import {
  crossedLine,
  emptyName,
  firstRow,
  noGroup,
  noHeading,
  numberBelow,
  wideHeading,
} from './support.ts'
import type { Look, OtherName, TableParts } from './table.ts'
import { headLineOf, isCaption, titleOf } from './title.ts'

/** A cell with more words than that holds a text or a chart, and names no row. */
const isShort = ({ words }: Cell) => words.length <= 30

const goesOn = (upper: string, lower: string) =>
  /^(?:[(（&/,]|\p{Ll})/u.test(lower) || /[-\u2010\u00ad,;&/(（]$/u.test(upper)

const holds = (cell: Cell, place: Area) =>
  sameLine(cell, place) && middleX(place) >= cell.x - 1 && middleX(place) <= cell.x + cell.width + 1

const titles = remembered<Look, Cell | undefined>()
const headLines = remembered<Look, Cell | undefined>()

const linesIn = ({ lines }: Look, { left, top, right, bottom }: Box) =>
  lines.flatMap((line) => {
    if (middleY(line) < top || middleY(line) > bottom) return []
    const cells = line.cells.filter((cell) => middleX(cell) > left && middleX(cell) < right)
    return cells.length ? [{ ...line, cells }] : []
  })

/**
 * Parts of a table with drawn cells around a place, or nothing when its cells are not drawn. `single`
 * says that no cell holds several rows.
 */
export function gridAt(look: Look, place: Area, single = false): TableParts | undefined {
  const grid = Grid.of(look)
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
  if (!single && rowsInside(grid, own, before.length ? before : after)) return

  const heads = headsOf(grid, own, above, below, isFull)
  const all = [...before.toReversed(), own, ...after]
  const half = halfOf(grid, all, before.length, heads.boxes)
  const isHalf = half.to - half.from < all.length
  const pair = isHalf ? undefined : pairsOf(grid, all, before.length, heads.boxes)
  const mine = before.slice(0, before.length - half.from)
  // Days of a month and lists of codes go on from row to row, so the first number names nothing.
  const isList = !pair && goesOnBelow(grid, own, heads.boxes)
  const groups = pair || isList ? undefined : namesAbove(grid, own, mine, heads.boxes)
  const labels = pair
    ? [pair]
    : isList
      ? []
      : [...(groups?.names ?? []), ...labelsOf(grid, own, mine, heads.boxes)]
  const label = labels.flatMap((box) => grid.cell(box) ?? []).filter(isShort)
  const [name] = label
  const names = before.find((box) => name && grid.cell(box) === name)
  const column = names ? columnOf(grid, names) : []
  const cells = heads.boxes.flatMap((box) => grid.cell(box) ?? [])
  const headings = cells.filter(isShort)
  const isMissing = (heads.missing && !pair) || headings.length < cells.length
  const top = Math.min(own.top, ...above.map((box) => box.top))
  const bottom = Math.max(own.bottom, ...below.map((box) => box.bottom))
  // A first row over the whole width names the table.
  const first = above.at(-1)
  const caption = first && isFull(first) ? grid.cell(first) : undefined
  const lowest = Math.max(...heads.boxes.map(({ bottom }) => bottom))
  const isOver = (box: Box) => middleOf(box) < lowest
  const beside = heads.boxes.flatMap((box) => rowOf(grid, box))
  const isCorner = (box: Box) =>
    !!names && labels.some((name) => box.left < name.right && box.right > name.left)
  const cellsIn = (boxes: readonly Box[]) => boxes.flatMap((box) => grid.cell(box) ?? [])
  const context = sectionOf(grid, own, above, before.at(-1), isFull, heads.boxes)
  const textsOf = (boxes: readonly Box[]) => cellsIn(boxes).map(({ text }) => text)
  const others = () => {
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
    return [...otherColumns, ...otherRows]
  }
  const lowestHead = heads.boxes.at(-1)
  const countIn = (box: Box) => cellsIn(rowOf(grid, box)).length
  // Without lines between the columns, nothing shows how far the words above the headings reach.
  const isWide =
    single &&
    !!lowestHead &&
    (heads.boxes.some((box) => box !== lowestHead && countIn(box) < countIn(lowestHead)) ||
      headings.some((cell) => isLoose(cell, look.letters)))
  const isRowBelow = heads.boxes.some((box) => {
    const lines = grid.lines(box)
    const [value] = lines.at(-1)?.cells ?? []
    return lines.length > 1 && !!value?.value && /^\D?\d+[.,]\d/u.test(value.text) && text.value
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
      titles(look, `${left} ${top} ${right} ${bottom}`, () =>
        titleOf(look, { from: left, to: right }, linesIn(look, { left, top, right, bottom })),
      ) ??
      caption ??
      headLines(look, `${left} ${top} ${right} ${bottom}`, () =>
        headLineOf(look, { x: left, y: top, width: right - left, height: bottom - top }),
      ),
    context,
    corner: cellsIn([...beside.filter(isCorner), ...column.filter(isOver)]),
    others,
    doubts: [
      ...(isMissing ? [noHeading] : []),
      ...(heads.guess ? [firstRow] : []),
      ...(isWide ? [wideHeading] : []),
      ...(isRowBelow ? [numberBelow] : []),
      // An empty cell with lines around it can also say that there is no name.
      ...(!single && groups?.names.length ? [emptyName] : []),
      ...(groups?.isOpen ? [noGroup] : []),
      ...(heads.boxes.some((box) => isCrossed(grid, box)) ? [crossedLine] : []),
    ],
    list: false,
    area: { x: left, y: top, width: right - left, height: bottom - top },
  }
}

const crossed = remembered<Box, boolean>()

/**
 * Whether words of a heading run over a line on one side of it, so that they can belong to this column
 * or to the next one. A long word with its middle on one side and words of its own on the other side
 * is no question.
 */
const isCrossed = (grid: Grid, box: Box) =>
  crossed(box, '', () => {
    const row = rowOf(grid, box)
    const words = row.flatMap((one) => grid.cell(one)?.words ?? [])
    const space = 0.5 * grid.look.letters
    return words.some((word) =>
      [box.left, box.right].some((at) => {
        if (word.x > at - 2 || rightOf(word) < at + 2) return false
        const isOwn = middleX(word) < at
        const rest = words.filter(
          (other) =>
            other !== word &&
            middleX(other) > at &&
            row.some(
              (one) => one.left < at + 2 && one.right > at + 2 && middleX(other) < one.right,
            ),
        )
        const isClose = rest.some(
          (other) => sameLine(other, word) && other.x - rightOf(word) < space,
        )
        return !isOwn || !rest.length || isClose
      }),
    )
  })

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
      if (cell && box !== above.at(-1) && !isRemark(cell)) return cell
      continue
    }
    const name = first && sectionIn(grid, box)
    const text = name && grid.cell(name)
    if (text && name.left < first.right && name.bottom <= own.top + grid.near && !isRemark(text))
      return text
  }
  return
}
