import {
  bottomOf,
  median,
  middleX,
  middleY,
  ranked,
  rightOf,
  type Span,
  shared,
  spanOf,
} from './boxes.ts'
import { type Cell, type Line, linesOf } from './cells.ts'
import { lookFrom } from './context.ts'
import type { Placed } from './direction.ts'
import type { Rule } from './rules.ts'
import { titleWithout } from './running.ts'
import type { Look } from './table.ts'
import type { Model } from './table-model.ts'
import type { Turn } from './turn.ts'

/** Rows at the top of a page that are compared with the columns of the page before. */
const mostRows = 60
/** A table ends when this many more rows have space below it. */
const freeRows = 3.5

type Edge = (cell: Cell) => number
const edges: readonly Edge[] = [({ x }) => x, rightOf, middleX]

/** A column of a table: how far its cells reach and the edge that they have in common. */
interface Column extends Span {
  /** The edges that its cells have in common, and where these are. */
  readonly edges: readonly { readonly edge: Edge; readonly at: number }[]
  readonly count: number
  /** Share of its cells that are numbers, and share of the rows that have it. */
  readonly numbers: number
  readonly filled: number
}

/** The headings with everything that is drawn around them. */
interface Head {
  /** The page on which they stand. */
  readonly page: number
  readonly words: readonly Placed[]
  readonly sideways: readonly Placed[]
  readonly across: readonly Rule[]
  readonly down: readonly Rule[]
  /** Gray pixels of the rows from `top` to `end`, where the first row of the table starts. */
  readonly data: Uint8Array
  readonly top: number
  readonly end: number
  /** From `end` to the words of the first row. */
  readonly gap: number
  readonly isRuled: boolean
}

/** What the next page can need of the last table of a page. */
export interface Carried {
  readonly page: number
  readonly turn: Turn
  readonly width: number
  readonly letters: number
  readonly head: Head | undefined
  readonly headings: readonly string[]
  readonly title: Cell | undefined
  readonly columns: readonly Column[]
  /** Vertical lines through the last row. */
  readonly down: readonly number[]
  readonly names: readonly Cell[]
  readonly group: Cell | undefined
  /** Places in `columns` that have a value in the last row. */
  readonly filled: readonly number[]
  /** It has no space for more rows, or the page says that it goes on. */
  readonly isEnd: boolean
  readonly size: number
  /** The table began on an earlier page that was not looked at. */
  readonly isCut?: boolean
  /** What is not certain about its headings and names, such as a line through them. */
  readonly notes?: ReadonlyMap<Placed, string>
}

/** Two places closer than that are the same edge of a column. */
const nearIn = (letters: number) => Math.max(3, 0.35 * letters)

const spanIn = (cells: readonly Cell[]): Span => ({
  from: Math.min(...cells.map(({ x }) => x)),
  to: Math.max(...cells.map(rightOf)),
})

/** The columns of a table with its names. A cell over several columns shows none of them. */
function columnsOf({ rows }: Model, letters: number): readonly Column[] {
  const groups = new Map<number, Cell[]>()
  const known = new Set<string>()
  const add = (at: number, cell: Cell) => {
    const key = `${cell.x} ${cell.y}`
    if (known.has(key)) return
    known.add(key)
    const own = groups.get(at)
    if (own) own.push(cell)
    else groups.set(at, [cell])
  }
  for (const { values } of rows)
    for (const { cell, empty, headings, column } of values)
      if (!empty && headings.length < 2) add(column, cell)
  // The names have no column of their own in the model. Those below each other are one.
  const spans: Span[] = []
  for (const name of rows.flatMap(({ names }) => names)) {
    const at = spans.findIndex((span) => shared(span, spanOf(name)) > 0)
    const span = spans[at] ?? spanOf(name)
    const joined = { from: Math.min(span.from, name.x), to: Math.max(span.to, rightOf(name)) }
    spans[at < 0 ? spans.length : at] = joined
    add(-1 - (at < 0 ? spans.length - 1 : at), name)
  }
  // A name can be one of the values too. Then both are one column.
  const near = nearIn(letters)
  const usual = (cells: readonly Cell[], edge: Edge) => median(cells.map(edge)) ?? 0
  const merged: Cell[][] = []
  for (const own of [...groups.values()].sort((a, b) => b.length - a.length)) {
    const place = spanIn(own)
    const same = merged.find((one) => {
      const isOver = shared(spanIn(one), place) > 0
      return isOver && edges.some((edge) => Math.abs(usual(one, edge) - usual(own, edge)) < near)
    })
    if (same) same.push(...own)
    else merged.push(own)
  }
  return merged
    .map((own): Column => {
      const places = edges
        .map((edge) => {
          const at = usual(own, edge)
          const off =
            ranked(
              own.map((cell) => Math.abs(edge(cell) - at)),
              0.8,
            ) ?? 0
          return { edge, at, off }
        })
        .sort((a, b) => a.off - b.off)
      return {
        ...spanIn(own),
        edges: places.filter(({ off }, i) => !i || off < 0.5 * near),
        count: own.length,
        numbers: own.filter(({ value }) => value).length / own.length,
        filled: own.length / rows.length,
      }
    })
    .sort((a, b) => a.from - b.from)
}

export const columnAt = (columns: readonly Column[], cell: Cell) =>
  columns.findIndex(({ from, to }) => middleX(cell) >= from - 2 && middleX(cell) < to + 2)

/** From the end of the first column to the start of the last one. A stripe has edges outside. */
const insideOf = (columns: readonly Column[]): Span => ({
  from: columns[0]?.to ?? 0,
  to: columns.at(-1)?.from ?? 0,
})

const drawnAt = ({ rules }: Look, y: number, { from, to }: Span) =>
  rules.down.flatMap((rule) =>
    rule.from <= y && rule.to >= y && rule.at > from && rule.at < to ? [rule.at] : [],
  )

/** The part of the page from the headings of a table to its first row. */
function headOf(
  look: Look,
  { rows, area }: Model,
  title: Cell | undefined,
  page: number,
  /** Where the rows of another table end above it. */
  from: number,
) {
  const { rules, letters, plane, lines } = look
  const heads = new Set(
    rows.flatMap(({ values }) =>
      values.flatMap(({ table }) => [...table.headings, ...table.corner]),
    ),
  )
  const [first] = rows
  if (!first) return
  const row = Math.min(...first.values.map(({ cell }) => middleY(cell)))
  // A name can be taken for the heading of the names around it.
  const cells = [...heads].filter((cell) => cell !== title && cell.y > from && bottomOf(cell) < row)
  if (!cells.length) return
  const lowest = Math.max(...cells.map(bottomOf))
  const start = Math.min(
    ...[
      ...first.names,
      ...first.values.flatMap(({ cell, empty }) => (empty ? [] : [cell])),
      ...(first.group ? [first.group] : []),
    ]
      .filter((cell) => middleY(cell) > lowest)
      .map(({ y }) => y),
  )
  if (!Number.isFinite(start)) return
  const highest = Math.min(...cells.map(({ y }) => y))
  const above =
    title && title.y < highest && highest - bottomOf(title) < 4 * letters ? title : undefined
  const span = spanOf(area)
  const isOver = (rule: Rule) => shared(rule, span) > 0.5 * (span.to - span.from)
  const line = rules.across.findLast(
    (rule) => rule.at > lowest - 2 && rule.at <= start + 1 && isOver(rule),
  )
  const end = Math.round(line?.at ?? start)
  const y = above?.y ?? highest
  const edge = rules.across.find(
    (rule) => rule.at < y && y - rule.at < 1.5 * letters && isOver(rule),
  )
  const top = Math.max(0, Math.floor(Math.min(edge ? edge.at - 3 : y, y) - 0.2 * letters))
  const isIn = (word: Placed) => middleY(word) > top && middleY(word) < end
  return {
    page,
    words: lines.flatMap((one) => one.cells.flatMap(({ words }) => words)).filter(isIn),
    sideways: look.sideways.filter(isIn),
    across: rules.across.filter(({ at }) => at >= top && at <= end + 1),
    down: rules.down.flatMap((rule) => {
      const [from, to] = [Math.max(rule.from, top), Math.min(rule.to, end)]
      return to - from > 2 ? [{ ...rule, from, to }] : []
    }),
    data: plane.data.slice(top * plane.width, end * plane.width),
    top,
    end,
    gap: start - end,
    isRuled: !!line,
  }
}

const textsOf = (model: Model) =>
  model.columns.map((names) => names.map(({ text }) => text).join(' ')).filter(Boolean)

/** The rows below the headings of the last one. Two tables with the same columns can be one model. */
function lastPart(model: Model): Model {
  const heads = model.rows.at(-1)?.values.flatMap(({ table }) => table.headings.at(-1) ?? []) ?? []
  const lowest = median(heads.map(bottomOf)) ?? 0
  const rows = model.rows.filter(({ values }) => values.some(({ cell }) => middleY(cell) > lowest))
  const used = new Set(rows.flatMap(({ values }) => values.map(({ column }) => column)))
  return rows.length < model.rows.length
    ? { ...model, rows, columns: model.columns.map((names, i) => (used.has(i) ? names : [])) }
    : model
}

/** What the last table of a page leaves for the next one. Nothing when more words stand below it. */
export function carriedFrom(
  { page, turn, look, bottom, to }: PageSide,
  all: Model,
  /** Of a table that goes on here from the page before. */
  before?: Carried,
): Carried | undefined {
  const { letters, width, lines } = look
  const model = lastPart(all)
  const from = Math.max(
    0,
    ...all.rows
      .slice(0, all.rows.length - model.rows.length)
      .flatMap(({ values }) => values.map(({ cell }) => bottomOf(cell))),
  )
  const last = model.rows.at(-1)
  if (!last) return
  const cells = last.values.map(({ cell }) => cell)
  const end = Math.max(...model.rows.flatMap((row) => row.values.map(({ cell }) => bottomOf(cell))))
  if (lines.some((line) => line.y > Math.max(end, bottomOf(model.area)))) return
  const tops = model.rows.map((row) => Math.min(...row.values.map(({ cell }) => cell.y)))
  const pitch = median(tops.slice(1).map((y, i) => y - (tops[i] ?? y))) ?? 2 * letters
  const columns = before?.columns ?? columnsOf(model, letters)
  const names = new Set(last.names.flatMap(({ words }) => words))
  const filled = last.values.flatMap(({ cell, empty }) =>
    empty || cell.words.some((word) => names.has(word)) ? [] : [columnAt(columns, cell)],
  )
  const y = median(cells.map(middleY)) ?? end
  return {
    page,
    turn,
    width,
    letters,
    head: before?.head ?? headOf(look, model, model.title, page, from),
    headings: before?.headings ?? textsOf(model),
    title: before?.title ?? model.title,
    columns,
    down: drawnAt(look, y, insideOf(columns)),
    names: last.names,
    group: last.group,
    filled,
    isEnd: to || bottom - end < freeRows * Math.max(pitch, 1.5 * letters),
    size: model.columns.length,
  }
}

/** One direction of a page. */
export interface PageSide {
  readonly page: number
  readonly turn: Turn
  readonly look: Look
  /** Where the space for tables ends: at the page number or near the end of the page. */
  readonly bottom: number
  /** The page says at its top or at its bottom that a table goes on. */
  readonly from: boolean
  readonly to: boolean
}

export interface Fit {
  /** The first line of the page that belongs to the table. */
  readonly first: number
  /** Lines from there that have its columns. */
  readonly count: number
  /** Without it, the table can also be another one. */
  readonly isSure: boolean
  /** The first line has a number where the other page has numbers, so it is no heading. */
  readonly isRow: boolean
  /** The headings stand above it once more. */
  readonly isAgain: boolean
}

/** Whether the first rows of a page have the columns of the table on the page before. */
export function fitOf(
  carried: Carried,
  { turn, look, from }: PageSide,
  /** The first line below its own headings, or 0. */
  start: number,
): Fit | undefined {
  const { lines, titles, letters } = look
  const { columns, group } = carried
  if (turn !== carried.turn || Math.abs(look.width - carried.width) > 1) return
  if (Math.abs(letters - carried.letters) > 0.2 * letters) return
  const isTitle = ({ cells }: Line) => {
    const [first, ...others] = cells
    const text = cells.map((cell) => cell.text).join(' ')
    return (
      cells.some(({ words: [word] }) => word && titles.has(word)) ||
      (!!first && !others.length && (titleWithout(text) !== text || text === carried.title?.text))
    )
  }
  let first = start
  let isNamed = from
  for (let line = lines[first]; line && isTitle(line); line = lines[++first]) {
    // Another title starts another table.
    const text = line.cells.map((cell) => cell.text).join(' ')
    if (titleWithout(text) !== text) isNamed = true
    else if (text !== carried.title?.text) return
  }
  // The headings can come again with a number in them, and other headings start another table.
  const top = first
  for (let line = lines[first]; line; line = lines[++first]) {
    const same = sameAsHead(carried, line)
    if (!same) break
    if (same < line.cells.length) return
  }
  const isAgain = first > top
  const near = nearIn(letters)
  const columnOf = (cell: Cell) =>
    columns.find(
      (column) =>
        shared(column, spanOf(cell)) > 0 &&
        column.edges.some(({ edge, at }) => Math.abs(edge(cell) - at) < near),
    )
  const isGroup = ({ cells: [cell, ...others] }: Line) =>
    !!cell &&
    !!group &&
    !others.length &&
    edges.some((edge) => Math.abs(edge(cell) - edge(group)) < near)
  const isFit = ({ cells }: Line) => cells.length < 2 || cells.every(columnOf)
  /** Words in the columns of numbers, and no number. */
  const isHeads = ({ cells }: Line) => {
    const own = cells.filter((cell) => (columnOf(cell)?.numbers ?? 0) > 0.8)
    return own.length > 1 && !cells.some(({ value }) => value)
  }
  // Another table can start below on the same page.
  const next = lines.findIndex(
    (line, i) =>
      i > first &&
      (isTitle(line) || isHeads(line) || (!isFit(line) && !isFit(lines[i + 1] ?? line))),
  )
  const rows = lines.slice(first, Math.min(first + mostRows, next < 0 ? lines.length : next))
  const [upper] = rows
  if (!upper) return
  const several = rows.filter(({ cells }) => cells.length > 1)
  const fitting = several.filter(isFit)
  if (
    upper.cells.length > 1
      ? !upper.cells.every(columnOf)
      : !isGroup(upper) && !upper.cells.every(columnOf)
  )
    return
  if (fitting.length < 0.9 * several.length) return
  if (!several.length && !isNamed) return
  const found = Map.groupBy(
    fitting.flatMap(({ cells }) => cells),
    columnOf,
  )
  const [row] = fitting
  const down = row ? drawnAt(look, middleY(row), insideOf(columns)) : carried.down
  const isDrawnAlike =
    down.length === carried.down.length &&
    down.every((at, i) => Math.abs(at - (carried.down[i] ?? 0)) <= 3)
  if (!isDrawnAlike) return
  // A column can be empty on this page. With only one column left it is another table.
  const missing =
    fitting.length > 2 ? columns.filter((one) => !found.has(one) && one.filled > 0.7) : []
  if (missing.length && (found.size < 2 || missing.length > 0.5 * columns.length)) return
  // The lines of a table with a column less end before the place of that column.
  const isInLines = ({ from, to }: Column) => {
    const [y, x] = [row ? middleY(row) : 0, (from + to) / 2]
    const around = look.rules.down.filter((rule) => rule.from <= y && rule.to >= y)
    return around.some(({ at }) => at < x) && around.some(({ at }) => at > x)
  }
  if (down.length && !missing.every(isInLines)) return
  for (const column of columns) {
    const own = found.get(column) ?? []
    // Words in place of numbers are another table.
    if (own.length < 3 || column.count < 3) continue
    const numbers = own.filter(({ value }) => value).length / own.length
    if (Math.abs(numbers - column.numbers) > 0.6) return
  }
  const isRow =
    !!row && row.cells.some((cell) => cell.value && (columnOf(cell)?.numbers ?? 0) > 0.6)
  // Without lines around the empty column, the table can also be one with a column less.
  const isSure =
    (carried.isEnd || isNamed) && (!missing.length || down.length >= columns.length - 1)
  return { first, count: rows.length, isSure, isRow, isAgain }
}

/**
 * How many cells of a line are printed again from the headings of the page before. "Port | 2100"
 * below "Port | Low" is a line of headings, although it has a number.
 */
function sameAsHead({ head }: Carried, { cells }: Line) {
  const heads = head ? linesOf(head.words, head.down).flatMap((line) => line.cells) : []
  return cells.filter(
    (cell) =>
      /\p{L}/u.test(cell.text) &&
      heads.some(
        (one) => one.text === cell.text && shared(spanOf(one), spanOf(cell)) > 0.5 * cell.width,
      ),
  ).length
}

export interface Joined {
  readonly look: Look
  /** Pixels that were added above the page. */
  readonly shift: number
  /** The words that stand on an earlier page. */
  readonly foreign: ReadonlySet<Placed>
  /** What is not certain about some of them. */
  readonly notes: ReadonlyMap<Placed, string>
  /** The words of this page as they were before the shift. */
  readonly origins: ReadonlyMap<Placed, Placed>
  /** Set when the first row has no names of its own, and got those of the last row there. */
  readonly rest?: Rest
}

/** How a row without names follows the last row of the page before. */
export interface Rest {
  /** Its values stand in columns that are empty there, or it goes on with a text. */
  readonly isSame: boolean
  /** Cells whose text can begin on the page before. */
  readonly texts: readonly Cell[]
}

const moved = <T extends { readonly y: number }>(one: T, by: number): T => ({
  ...one,
  y: one.y + by,
})

/** The page with the headings above its first row, and with the names that go on in empty cells. */
export function joinedWith(
  carried: Carried,
  { look }: PageSide,
  { first, count }: Fit,
  withHead: boolean,
): Joined {
  const { rules, plane, letters } = look
  const head = withHead ? carried.head : undefined
  const line = look.lines[first]
  const cells = line?.cells.toSorted((a, b) => a.x - b.x) ?? []
  const start = line?.y ?? 0
  const lowest = look.lines[first + count - 1] ?? line
  const words = look.lines
    .slice(head ? first : 0)
    .flatMap((one) => one.cells.flatMap(({ words }) => words))
  const foreign = new Set<Placed>()
  const notes = new Map(carried.notes)
  const origins = new Map<Placed, Placed>()
  /** `from` is the word on the earlier page. */
  const add = (word: Placed, from: Placed) => {
    foreign.add(word)
    const note = notes.get(from)
    if (note) notes.set(word, note)
    return word
  }
  const [left] = cells
  const names =
    left && line && !(cells.length === 1 && carried.group && Math.abs(left.x - carried.group.x) < 3)
      ? carried.names.filter((name) => rightOf(name) < left.x)
      : []
  const added = names.flatMap((name) =>
    name.words.map((word) => add({ ...word, y: word.y - name.y + start }, word)),
  )
  const again = cells.filter((cell) => carried.filled.includes(columnAt(carried.columns, cell)))
  const isText = (cell: Cell) =>
    !cell.value && (carried.columns[columnAt(carried.columns, cell)]?.numbers ?? 0) < 0.5
  const rest: Rest | undefined =
    names.length > 0 && names.length === carried.names.length
      ? { isSame: again.length < 2 && again.every(isText), texts: again }
      : undefined
  const found = rest ? { rest } : {}
  if (!head)
    return {
      look: added.length ? lookFrom({ ...look, words: [...words, ...added] }) : look,
      shift: 0,
      foreign,
      notes,
      origins,
      ...found,
    }
  const border = head.isRuled
    ? rules.across.findLast(
        ({ at, from, to }) =>
          at <= start + 1 && start - at < head.gap + 0.6 * letters && to - from > 6 * letters,
      )
    : undefined
  const at = Math.round(border?.at ?? start - head.gap)
  const height = head.end - head.top
  const shift = Math.max(0, height - at)
  const end = at + shift
  const by = end - head.end
  const width = plane.width
  const data = new Uint8Array(width * (plane.height + shift)).fill(255)
  data.set(plane.data.subarray(Math.max(0, at) * width), end * width)
  data.set(head.data, (end - height) * width)
  const isBelow = (rule: { readonly at: number }) => rule.at >= at - 3
  const across = [
    ...head.across.map((rule) => ({ ...rule, at: rule.at + by })),
    ...rules.across.filter(isBelow).map((rule) => ({ ...rule, at: rule.at + shift })),
  ].sort((a, b) => a.at - b.at || a.from - b.from)
  const down = [
    ...head.down.map((rule) => ({ ...rule, from: rule.from + by, to: rule.to + by })),
    ...rules.down.flatMap((rule) =>
      rule.to > at ? [{ ...rule, from: Math.max(rule.from, at) + shift, to: rule.to + shift }] : [],
    ),
  ].sort((a, b) => a.at - b.at || a.from - b.from)
  const all = [
    ...head.words.map((word) => add(moved(word, by), word)),
    ...[...words, ...added].map((word) => {
      if (!shift) return word
      const made = moved(word, shift)
      if (foreign.has(word)) return add(made, word)
      origins.set(made, word)
      return made
    }),
  ]
  return {
    look: {
      body: { from: start + shift - 1, to: (lowest ? bottomOf(lowest) : start) + shift },
      ...lookFrom({
        width: look.width,
        height: look.height + shift,
        words: all,
        sideways: [
          ...head.sideways.map((word) => add(moved(word, by), word)),
          ...look.sideways.filter((word) => middleY(word) > at).map((word) => moved(word, shift)),
        ],
        plane: { width, height: plane.height + shift, data },
        rules: { across, down },
      }),
    },
    shift,
    foreign,
    notes,
    origins,
    ...found,
  }
}

export const isForeign = ({ foreign }: Pick<Joined, 'foreign'>, { words }: Cell) =>
  words.some((word) => foreign.has(word))
