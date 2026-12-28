import { bottomOf, middleY, rightOf, shared, spanOf } from './boxes.ts'
import {
  type Carried,
  columnAt,
  fitOf,
  type Joined,
  joinedWith,
  type PageSide,
  type Rest,
} from './carried.ts'
import type { Cell, Line } from './cells.ts'
import type { PageText } from './paper.ts'
import { isContinued, titleWithout } from './running.ts'
import { firstRow, pageBefore } from './support.ts'
import type { Look } from './table.ts'
import { type FoundTable, tablesIn, wordsIn } from './table-kinds.ts'
import type { Model, Row, Value } from './table-model.ts'

/** How a table is tied to the one on the page before. */
export interface GoesOn {
  readonly page: number
  readonly headingsOn: number | undefined
  readonly isSure: boolean
  /** Its first row has no name, so it got that of the last row there. */
  readonly rest?: Rest
  /** The last name of the page before, when the name of the first row can be the rest of it. */
  readonly cut?: string
  /** The first line of the page alone, when it can be the rest of that name. */
  readonly tail?: { readonly cell: Cell; readonly isSure: boolean }
}

export interface More extends FoundTable {
  readonly look: Look
  readonly joined: Joined
  readonly goesOn: GoesOn
  /** The tables of the page alone that are this one, and those of `look` in their places. */
  readonly replaced: ReadonlySet<FoundTable>
  readonly others: readonly FoundTable[]
}

/** The numbering of the rows continues over the break. */
function consecutive(before: Carried, more: More) {
  const last = before.names.at(-1)?.text
  const next = more.model.rows[0]?.names.at(-1)?.text
  if (!last || !next) return false
  const suffix = /\d+$/u
  const a = suffix.exec(last)
  const b = suffix.exec(next)
  return (
    !!a &&
    !!b &&
    last.slice(0, a.index) === next.slice(0, b.index) &&
    Number.isSafeInteger(Number(b[0])) &&
    Number(a[0]) + 1 === Number(b[0])
  )
}

/** Aligned columns alone do not prove that the same table goes on. */
export function continuationNote(before: Carried, more: More, text: PageText) {
  const { headingsOn, isSure, rest, cut } = more.goesOn
  if (!headingsOn || !isSure || rest || cut) return
  if (text.words.slice(0, 12).some((word) => isContinued(word.text)) || consecutive(before, more))
    return
  return `The columns line up with page ${headingsOn}. Check that this is the same table before using its column names.`
}

/** Whether no cell of a table has a heading that is certain. */
export const lacksHeadings = ({ rows }: Model) =>
  rows.every(({ values }) =>
    values.every(({ table }) => !table.headings.length || table.doubts.includes(firstRow)),
  )

const cellsOf = ({ names, values }: Row) => [
  ...names,
  ...values.flatMap(({ cell, empty }) => (empty ? [] : [cell])),
]

export const headingsOf = ({ columns }: Model) =>
  columns.map((names) => names.map(({ text }) => text).join(' ')).filter(Boolean)

/**
 * Whether nearly all headings are the same, in the same order. A page can have a word more or less
 * among them.
 */
export function areAlike(a: readonly string[], b: readonly string[]) {
  const same = a.filter((text) => b.includes(text))
  const other = b.filter((text) => a.includes(text))
  return (
    same.length > 0 &&
    same.length >= 0.7 * Math.min(a.length, b.length) &&
    same.join('\n') === other.join('\n')
  )
}

const boxOf = (cells: readonly Cell[]) => {
  const [x, y] = [
    Math.min(...cells.map((cell) => cell.x)),
    Math.min(...cells.map((cell) => cell.y)),
  ]
  return {
    x,
    y,
    width: Math.max(...cells.map(rightOf)) - x,
    height: Math.max(...cells.map(bottomOf)) - y,
  }
}

/** Whether the last row of the page before is printed again with the values that it lacks there. */
function isSameRow({ names, columns, filled }: Carried, row: Row, isMarked: boolean) {
  const texts = (cells: readonly Cell[]) => cells.map(({ text }) => text).join('\n')
  const more = row.values.filter(({ empty, isName }) => !empty && !isName)
  return (
    names.length > 0 &&
    more.length > 0 &&
    (isMarked || !filled.length) &&
    texts(names) === texts(row.names) &&
    !more.some(({ cell }) => filled.includes(columnAt(columns, cell)))
  )
}

const isOpen = (name: string) => /\p{Ll}[-\u2010\u00ad]$/u.test(name)
const isSmall = (name: string) => /^\p{Ll}/u.test(name)

/** The first line of a page when it has only the rest of a name, and no name of a group. */
function tailOf({ names, group }: Carried, { cells: [cell, ...others] }: Line): GoesOn['tail'] {
  const last = names.at(-1)
  if (!cell || !last || others.length || cell.value) return
  if (shared(spanOf(cell), spanOf(last)) <= 0) return
  if (isOpen(last.text)) return { cell, isSure: true }
  return isSmall(cell.text) && !isSmall(group?.text ?? '') ? { cell, isSure: false } : undefined
}

/** The last name of the page before, when the break can go through it: "Transmis-" and "sion 1". */
function cutName({ names, columns, filled, size }: Carried, row: Row | undefined) {
  const [last, first] = [names.at(-1)?.text, row?.names.at(-1)?.text]
  if (!row || !last || !first) return
  // Without the hyphen, the two rows fill each other up.
  const isRest =
    isSmall(first) &&
    filled.length < size &&
    !row.values.some(
      ({ cell, empty, isName }) => !empty && !isName && filled.includes(columnAt(columns, cell)),
    )
  return isOpen(last) || isRest ? last : undefined
}

/**
 * The first table of a page when it goes on from the page before, with the headings and names from
 * there. Nothing when its columns are others, or when it has its own headings and names.
 */
export function goOn(
  before: Carried,
  side: PageSide,
  all: readonly FoundTable[],
): More | undefined {
  const { look } = side
  const own = all
    .filter(({ kind }) => kind === 'table')
    .toSorted((a, b) => a.model.area.y - b.model.area.y)[0]
  let fit = before.head && fitOf(before, side, 0)
  // The first row can look like headings. Its numbers show that it is none.
  const isAlone = !!fit && (!own || lacksHeadings(own.model) || (fit.isRow && !fit.isAgain))
  if (!isAlone) {
    if (!own) return
    const { title, rows } = own.model
    if (!areAlike(headingsOf(own.model), before.headings)) return
    // Another title starts another table, also when the one before has none.
    const [now, then] = [title, before.title].map((cell) => cell && titleWithout(cell.text))
    if (now && now === title?.text && now !== then && !side.from) return
    const lowest = Math.max(
      ...rows.flatMap(({ values }) => values.flatMap(({ table }) => table.headings.map(bottomOf))),
    )
    const start = look.lines.findIndex((line) => middleY(line) > lowest)
    fit = start < 0 ? undefined : fitOf(before, side, start)
  }
  if (!fit) return
  const joined = joinedWith(before, side, fit, isAlone)
  const line = look.lines[fit.first]
  if (!line) return
  // The first line can hold only the name of a group.
  const y = middleY(look.lines.slice(fit.first).find(({ cells }) => cells.length > 1) ?? line)
  const isFirst = ({ values }: Row) =>
    values.some(({ cell }) => cell.y <= y + joined.shift && bottomOf(cell) >= y + joined.shift)
  const tables = joined.look === look ? all : tablesIn(joined.look)
  const found = tables.find(({ kind, model }) => kind === 'table' && model.rows.some(isFirst))
  if (!found) return
  const isOwn = (cell: Cell) => !cell.words.some((word) => joined.foreign.has(word))
  const words = new Set(
    found.model.rows
      .flatMap(cellsOf)
      .filter(isOwn)
      .flatMap((cell) => cell.words.map((word) => joined.origins.get(word) ?? word)),
  )
  // Nearly all rows of the page must be in it.
  const lines = look.lines
    .slice(fit.first, fit.first + fit.count)
    .flatMap(({ cells }) => (cells.length > 1 ? cells.flatMap((cell) => cell.words) : []))
  if (lines.filter((word) => words.has(word)).length < 0.95 * lines.length) return
  const values = found.model.rows.flatMap((row) =>
    row.values.filter(({ empty, isName }) => !empty && !isName),
  )
  const headed = values.filter(({ table: { headings } }) => headings.length)
  const foreign = headed.filter(({ table: { headings } }) => headings.every((cell) => !isOwn(cell)))
  // A column can have no heading there too. A heading on this page would be a row of it.
  if (headed.length < 0.6 * values.length) return
  if (isAlone && foreign.length < 0.95 * headed.length) return
  const tail = tailOf(before, line)
  const isTail = (cell: Cell | undefined) =>
    !!cell &&
    !!tail &&
    cell.words.some((word) => tail.cell.words.includes(joined.origins.get(word) ?? word))
  const grouped = found.model.rows.map((row) =>
    tail?.isSure && isTail(row.group) ? { ...row, group: undefined } : row,
  )
  const named = grouped.findIndex(({ group }) => group)
  const { group } = before
  // A name of the page before is a name here, and no cell of this page.
  const here = (value: Value): Value =>
    value.empty || isOwn(value.cell)
      ? value
      : { ...value, empty: true, isName: false, cell: { ...value.cell, words: [], text: '' } }
  const rows = grouped.map((row, i) => ({
    ...row,
    values: row.values.map(here),
    ...(group && (named < 0 || i < named) ? { group } : {}),
  }))
  const rest =
    joined.rest ??
    (rows[0] && isSameRow(before, rows[0], side.from) ? { isSame: true, texts: [] } : undefined)
  const cut = rest || tail ? undefined : cutName(before, rows[0])
  const ownWords = ({ model }: FoundTable) =>
    wordsIn(model).map((word) => joined.origins.get(word) ?? word)
  const replaced = new Set(all.filter((one) => ownWords(one).some((word) => words.has(word))))
  // The page alone can take two tables for one. Then the second one is that of the joined page.
  const left = new Set([...replaced].flatMap(ownWords).filter((word) => !words.has(word)))
  return {
    others:
      tables === all
        ? []
        : tables.filter((one) => one !== found && ownWords(one).some((word) => left.has(word))),
    kind: 'table',
    model: {
      ...found.model,
      rows,
      area: boxOf(found.model.rows.flatMap(cellsOf).filter(isOwn)),
    },
    look: joined.look,
    joined: { ...joined, foreign: new Set([...joined.foreign, ...(group?.words ?? [])]) },
    goesOn: {
      page: before.page,
      headingsOn: isAlone ? before.head?.page : undefined,
      isSure: fit.isSure && !(isAlone && before.isCut),
      ...(rest ? { rest } : {}),
      ...(cut === undefined ? {} : { cut }),
      ...(tail ? { tail } : {}),
    },
    replaced,
  }
}

/**
 * The rows above the first group of a page have none of its names. They can belong to a group of the
 * page before when the table is the first thing on its page and no title says that it starts there.
 */
export function withOpenTop(model: Model, { lines }: Look): Model {
  const from = model.rows.findIndex(({ group }) => group)
  const { title } = model
  if (from < 1 || (title && titleWithout(title.text) === title.text)) return model
  const own = new Set(
    [
      ...(title ? [title] : []),
      ...model.rows.flatMap(({ names, values }) => [
        ...names,
        ...values.flatMap(({ cell, table }) => [cell, ...table.headings, ...table.corner]),
      ]),
    ].flatMap(({ words }) => words),
  )
  const first = Math.min(...(model.rows[0]?.values.map(({ cell }) => cell.y) ?? []))
  const isOwn = (cell: Cell) => cell.words.some((word) => own.has(word))
  if (lines.some((line) => bottomOf(line) < first && !line.cells.some(isOwn))) return model
  const rows = model.rows.map((row, i) =>
    i < from
      ? {
          ...row,
          values: row.values.map((value) => ({
            ...value,
            table: { ...value.table, doubts: [...value.table.doubts, pageBefore] },
          })),
        }
      : row,
  )
  return { ...model, rows }
}
