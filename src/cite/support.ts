import type { Area } from '../engine/types.ts'
import { bottomOf, holdsX, middleX, middleY, rightOf, spanOf } from './boxes.ts'
import { type Cell, sameLine } from './cells.ts'
import { numberBehindGap } from './close-cells.ts'
import { isReading } from './column-kinds.ts'
import { Grid } from './drawn.ts'
import { cellAt, cellsBetween, cellsOf } from './places.ts'
import type { Look, OtherName, TableParts } from './table.ts'
import { isFigure } from './title.ts'
import { isUnit } from './units.ts'

export const firstRow = 'nothing marks the headings, so the first row is taken for them'
export const noHeading = 'no heading was found'
export const wideHeading = 'a wide heading above can belong to it too'
export const moreName = 'its name can have more words'
export const noLines = 'no lines are drawn around its cells'
const moreWords = 'more words stand right above the headings'
export const secondName = 'the cell beside the name can name the row too'
export const besideHeading = 'the heading does not stand right over the value'
const otherHeading = 'another heading stands right over the value'
export const crossedLine = 'words of a heading run over a line into the next column'
export const numberBelow = 'a number stands below the heading in the same cell'
const moreBelow = 'more words stand right below the heading'
export const otherName = 'other words stand between the name and the value'
export const someGroups = 'some rows have the name of a group and others have none'
export const sameNames = 'another row has the same names'
export const emptyName =
  'a name cell of this row is empty, and the name above it is taken for this row too'
export const noGroup = 'a name cell of this row is empty, and no name stands above it'
export const pageBefore = 'the name of its group can stand on the page before'
export const openGroup =
  'nothing shows whether the row belongs to the group above it or to the whole table'
export const noRow = 'no name of its row was found'
export const otherRow = 'the cells of this row do not agree on its name'
export const ofFigure = 'a caption says that this is a figure'
const groupBeside = 'the name of the group stands beside its rows, and no line shows which ones'
const numberInName = 'a number stands close behind the name'
const turnedWords = 'words that run up or down stand above the value'
const noName = 'the words beside the value are not taken for its name'

/** Words that the names do not explain, or names that are a guess. One of these is enough for a note. */
const strong = new Set([
  pageBefore,
  otherRow,
  firstRow,
  noHeading,
  wideHeading,
  moreName,
  noLines,
  moreWords,
  secondName,
  otherHeading,
  crossedLine,
  numberBelow,
  moreBelow,
  otherName,
  someGroups,
  sameNames,
  emptyName,
  noGroup,
  openGroup,
  noRow,
  ofFigure,
  groupBeside,
  numberInName,
  turnedWords,
  noName,
])

const moreBehind = 'More words stand right behind the value. Look at the page.'
const goesOn = 'The value can go on in the next line. Look at the page.'
/** What is open about the words of a value, as whole sentences. */
const ends = new Set([moreBehind, goesOn])

/** For a place that has no table around it, or a table with nothing to compare. */
export const noOthers = (): readonly OtherName[] => []

const lap = (a: Area, b: Area) => Math.min(rightOf(a), rightOf(b)) - Math.max(a.x, b.x)

/**
 * What a page leaves open about the names of a value: plain facts, one doubt for each of them. The
 * names of a list need no lines, headings or title. Lines between rows only show the row, so then words
 * above any heading are a doubt.
 */
export function doubtsOf(look: Look, place: Area, table: TableParts, drawn?: 'cells' | 'rows') {
  const { row, label, headings, title, context, corner, list } = table
  const own = cellAt(look.lines, place) ?? place
  const size = Math.max(place.height, look.letters)
  const x = middleX(own)
  const [lowest] = headings.toSorted((a, b) => bottomOf(b) - bottomOf(a))
  const top = Math.min(...headings.map((cell) => cell.y))
  const known = new Set(
    [...label, ...headings, ...corner, title, context].flatMap((cell) => cell?.words ?? []),
  )
  const cellsAt = (y: number, height: number) => cellsBetween(look.lines, y, y + height)
  const isAbove = (cell: Cell) =>
    (drawn === 'rows' || lap(cell, own) > 0) &&
    bottomOf(cell) <= top + 0.3 * size &&
    top - bottomOf(cell) < 1.2 * size &&
    !cell.words.some((word) => known.has(word))
  // The last line of a heading can stand lower than the others beside it.
  const beneath = !!lowest && [...corner, ...headings].filter((cell) => cell !== lowest)
  const isBelow = (cell: Cell) =>
    !!lowest &&
    lap(cell, lowest) > 0 &&
    cell.y > middleY(lowest) &&
    bottomOf(cell) < place.y &&
    !cell.words.some((word) => known.has(word)) &&
    !!beneath &&
    beneath.some((other) => bottomOf(other) > cell.y + 0.2 * size)
  const isRuled = look.rules.across.some(
    ({ at, from, to }) =>
      !!lowest && at > middleY(lowest) && at < middleY(place) && from <= x && to >= x,
  )
  const isNumber = label.length > 0 && !label.some(({ text }) => /\p{L}{2}/u.test(text))
  const end = label.length ? Math.max(...label.map(rightOf)) : Infinity
  const beside = cellsAt(place.y, place.height)
  const between = beside
    .filter(
      (cell) =>
        cell.x >= end && rightOf(cell) <= own.x && cell.words.some((word) => sameLine(word, place)),
    )
    .sort((a, b) => a.x - b.x)
  const [second, third] = between
  const isSibling = (number: Cell) => {
    if (!lowest || !number.value) return false
    const from = top - 1.5 * size
    const heads = cellsAt(from, bottomOf(lowest) + 1.5 * size - from)
    return [own, ...(third ? [third] : [])].some((other) =>
      isSiblingOf(number, other, label[0], heads, look),
    )
  }
  /** The headings beside the lowest one that stand over another cell of the row. */
  const headsOver = (cell: Cell) =>
    lowest
      ? cellsAt(lowest.y, lowest.height).filter(
          (head) => sameLine(head, lowest) && lap(head, cell) > 0,
        )
      : []
  const isTurned = look.sideways.some(
    (word) =>
      lap(word, own) > 0 && bottomOf(word) < place.y && (!lowest || word.y > top - 6 * size),
  )
  const [name] = label
  const isLed =
    !!name &&
    cellsAt(name.y, name.height).some(
      (cell) =>
        sameLine(cell, name) &&
        !cell.words.some((word) => known.has(word)) &&
        cell.x < name.x &&
        name.x - rightOf(cell) < 3 * size,
    )
  // A value in the first column has nothing before it.
  const isNamed = beside.some(
    (cell) => rightOf(cell) <= own.x && sameLine(cell, place) && /\p{L}{2}/u.test(cell.text),
  )
  const isBeside = !!lowest && lap(lowest, own) < 0.8 * Math.min(lowest.width, own.width)
  const isUnderOther =
    !!lowest &&
    lap(lowest, own) <= 0 &&
    cellsAt(lowest.y, lowest.height).some(
      (cell) => sameLine(cell, lowest) && !label.includes(cell) && holdsX(spanOf(cell), x),
    )
  const found: readonly (readonly [boolean, string])[] = [
    [!drawn && !list, noLines],
    [!!lowest && !isRuled && !list, 'no line sets off the headings'],
    [!lowest && !list && new Set(row).size > 2 && !table.doubts.includes(noHeading), noHeading],
    [!title && !list, 'the table has no title'],
    [!!title && isFigure(title.text), ofFigure],
    [!!lowest && cellsAt(top - 1.2 * size, 1.5 * size).some(isAbove), moreWords],
    [!!lowest && cellsAt(bottomOf(lowest) - 0.3 * size, 1.5 * size).some(isBelow), moreBelow],
    [isNumber, 'the name of the row is a number'],
    [label.some((cell) => numberBehindGap(cell, look.letters) > 0), numberInName],
    [!!context && !!label[0] && rightOf(context) < label[0].x - 1.5 * size, groupBeside],
    [list && isLed, 'other words stand right before the name'],
    [list && !!second?.value, 'another number stands between the name and the value'],
    [
      !!second &&
        !list &&
        !isSibling(second) &&
        !(second.value && headsOver(second).some(({ text }) => isReading(text))) &&
        canName(second, look, lowest ? middleY(lowest) : Number.NEGATIVE_INFINITY),
      secondName,
    ],
    [
      !list && between.slice(1).some((cell) => !cell.value && /\p{L}{2}/u.test(cell.text)),
      otherName,
    ],
    [isTurned, turnedWords],
    [!label.length && isNamed, noName],
    [isBeside, besideHeading],
    [isUnderOther, otherHeading],
  ]
  return [...found.flatMap(([is, text]) => (is ? [text] : [])), ...table.doubts]
}

/** What is open about the end of a value in a list of "Name: value". */
export function endDoubts({ lines, letters }: Look, name: Cell, value: Cell): readonly string[] {
  const size = Math.max(value.height, letters)
  const isMore = (cell: Cell) =>
    sameLine(cell, value) &&
    cell.x > rightOf(value) &&
    cell.x - rightOf(value) < 1.2 * size &&
    !cell.text.includes(':')
  // A sentence goes on below its first word or below the name. "2 kHz" and "1.75" are whole values.
  const [, unit] = /(?:^|\s)[\d.,]*\d\s*([^\s\d]{0,8})$/u.exec(value.text) ?? []
  const isWhole =
    /[.!?)]$/u.test(value.text) || (unit !== undefined && (!/\p{L}/u.test(unit) || isUnit(unit)))
  const isUnfinished = /[/,;&(+]$/u.test(value.text) || (value.words.length > 3 && !isWhole)
  const isNextLine = ({ text }: Cell) =>
    !/^(?:www\.|https?:|\S+@\S+\.)/iu.test(text) &&
    (/^\p{Ll}/u.test(text) || (isUnfinished && /^\p{L}[^:]*$/u.test(text)))
  const end = bottomOf(value)
  // A text under the next line is not the next line.
  const [below] = cellsBetween(lines, end, end + 0.8 * size)
    .filter(
      (cell) =>
        cell.y > middleY(value) &&
        [name, value].some((one) => Math.abs(cell.x - one.x) < 1.5 * size),
    )
    .sort((a, b) => a.y - b.y)
  return [
    ...(cellsBetween(lines, value.y, end).some(isMore) ? [moreBehind] : []),
    ...(below && isNextLine(below) ? [goesOn] : []),
  ]
}

const withoutNumber = ({ text }: Cell) => text.replace(/\d+/gu, '').trim()

/**
 * Whether a number is a reading like another one of its row, and no name: "Unit 1" stands over the one
 * and "Unit 2" over the other, or lines show one wide heading over both. `heads` are the cells at
 * the height of the headings. A heading over the names too is the title of the table.
 */
function isSiblingOf(
  number: Cell,
  other: Area,
  name: Area | undefined,
  heads: readonly Cell[],
  look: Look,
) {
  if (!number.value) return false
  const over = (area: Area) => heads.filter((cell) => lap(cell, area) > 0)
  const others = over(other)
  if (
    over(number).some((a) => {
      const text = withoutNumber(a)
      return (
        /\p{L}/u.test(text) &&
        text !== a.text &&
        others.some((b) => a.text !== b.text && sameLine(a, b) && withoutNumber(b) === text)
      )
    })
  )
    return true
  const grid = Grid.of(look)
  return heads.some((cell) => {
    const box = /\p{L}/u.test(cell.text) && grid.at(middleX(cell), middleY(cell))
    const holds = (area: Area) => !!box && middleX(area) > box.left && middleX(area) < box.right
    return holds(number) && holds(other) && !(name && holds(name))
  })
}

/** Words, or a whole number that no other row has, as in "Lake 3" beside "Lake 7". */
function canName(cell: Cell, { lines }: Look, top: number) {
  if (!cell.value && /\p{L}/u.test(cell.text)) return true
  if (!/^\d+$/u.test(cell.text)) return false
  const texts = cellsOf(lines)
    .filter((one) => one.y > top && lap(one, cell) > 0.3 * Math.min(one.width, cell.width))
    .map(({ text }) => text)
  const whole = texts.filter((text) => /^\d+$/u.test(text))
  return (
    whole.length > 2 && whole.length > 0.7 * texts.length && new Set(whole).size === whole.length
  )
}

/**
 * The other doubts are common on pages that are read right, so a table needs two of them. A list has
 * fewer signs that can speak for its names.
 */
export function noteOf({ doubts: all, list }: TableParts): readonly string[] {
  const [doubts, others] = [all.filter((one) => !ends.has(one)), all.filter((one) => ends.has(one))]
  const isOpen = doubts.length > (list ? 0 : 1) || doubts.some((doubt) => strong.has(doubt))
  return [
    ...(isOpen
      ? [`The names for this row and column are not sure: ${doubts.join(', ')}. Look at the page.`]
      : []),
    ...others,
  ]
}
