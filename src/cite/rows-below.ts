import { throwIfAborted } from '../abort.ts'
import type { FormatPlatform } from '../inspect/formats.ts'
import {
  type CitationPlace,
  citationOf,
  citeNamed,
  fitsOf,
  judge,
  type Ranked,
  unranked,
} from './ask.ts'
import { bottomOf, rightOf, shared, spanOf } from './boxes.ts'
import { type Cell, cellOf, sameLine } from './cells.ts'
import { quoted } from './choose.ts'
import { strikeNote } from './crossed.ts'
import type { Placed } from './direction.ts'
import {
  clear,
  type Fit,
  isCondition,
  isPoor,
  Near,
  scoresOf,
  type Unmet,
  unmetWords,
} from './find.ts'
import { type Asked, closestOf } from './fits.ts'
import {
  type Continued,
  inContinuation,
  type Named,
  type NamedPage,
  type NamedPlace,
} from './named-page.ts'
import { severalColumns } from './names-notes.ts'
import { notesOfDrawing, notesOfNear } from './notes.ts'
import { withNotes } from './page.ts'
import type { Grid, Paper } from './paper.ts'
import { drawCited } from './picture.ts'
import { column, rowPages, underName } from './row-pages.ts'
import { noOthers } from './support.ts'
import { upright } from './turn.ts'
import type { Citation, CiteAnswer, CiteOptions } from './types.ts'
import { isUnit } from './units.ts'

/** Rows of one question that are cited. */
const mostRows = 500

/** The answer for one row of a table. */
export interface CitedRow extends Pick<CiteAnswer, 'found' | 'reason' | 'picture'> {
  /** The name of the row. Left out when none is certain. */
  readonly item?: string
  readonly citation?: Citation
  readonly beside?: readonly (Citation | undefined)[]
  readonly check?: string
}

export interface RowsBelow {
  readonly rows: readonly CitedRow[]
  /** Why there can be more rows than these, or none. */
  readonly rest: string
  /** Whether the page has the heading over the names. Without it the rows have the names that stand there. */
  readonly named: boolean
}

// Both table.others and context.above can reach the gray pixels of the page.
function savedName(named: Named): Named {
  return { ...named, table: { ...named.table, others: noOthers } }
}

function savedPlace({ page, named, match, drawn, notes, context }: NamedPlace): CitationPlace {
  const { parts, turn, number, label, headings, line, row, around } = context
  return {
    page,
    named: savedName(named),
    match,
    drawn,
    notes,
    context: { parts, turn, ...(number && { number }), label, headings, line, row, around },
  }
}

interface Row extends Ranked {
  readonly fits: readonly Fit[]
  readonly beside: readonly (CitationPlace | undefined)[]
  readonly check?: string
  readonly item: string | undefined
  /** The name with all others that the row has beside it, such as "Weight > No load". */
  readonly full: string | undefined
  /** The names of the row in the file. */
  readonly names: readonly string[] | undefined
  readonly notes: readonly string[]
}

const textOf = (cells: readonly { readonly text: string }[]) =>
  cells.map(({ text }) => text).join(' > ')
/** The headings of a cell at their places. Cells of one column have the same. */
const headOf = ({ page, continued, table: { headings } }: Named) =>
  [
    (headings[0] && continued?.earlier.get(headings[0])) || page,
    ...headings.map(({ x, y }) => `${Math.round(x)} ${Math.round(y)}`),
  ].join()
/** Two columns of one table have their headings at the same height. */
function besideHeads(a: Named, b: Named) {
  const [one, other] = [a.table.headings, b.table.headings]
  if (!one.length || !other.length) return false
  const slack = Math.max(a.cell.height, b.cell.height)
  const top = (cells: typeof one) => Math.min(...cells.map(({ y }) => y))
  const bottom = (cells: typeof one) => Math.max(...cells.map(bottomOf))
  return top(one) < bottom(other) + slack && top(other) < bottom(one) + slack
}

/** The name of the row of a cell: the nearest one before it in the same line of the same table. */
const nameIn = (names: readonly Named[], one: Named) =>
  names
    .filter(
      (name) =>
        name.turn === one.turn &&
        name.cell.x < one.cell.x &&
        sameLine(name.cell, one.cell) &&
        besideHeads(name, one),
    )
    .sort((a, b) => b.cell.x - a.cell.x)[0]

const hasWords = (cell: Cell, name: Cell) => name.words.some((word) => cell.words.includes(word))

/** The name that the reader gives to several rows, and that stands beside one of them or between two. */
const nameOver = (names: readonly Named[], one: Named) =>
  names.find(
    (name) =>
      name.turn === one.turn &&
      besideHeads(name, one) &&
      one.table.label.some((cell) => hasWords(cell, name.cell)),
  )

/** The names of a row from `own` on, with the ones between it and the value. */
function fullName({ cell, table: { label, row } }: Named, own: Named, columns: readonly Cell[]) {
  const isInner = (one: Cell) => one.x >= rightOf(own.cell) && rightOf(one) <= cell.x
  const inner = label.filter(isInner)
  if (inner.length) return [own.cell, ...inner]
  const isBelow = (one: Cell) => columns.some((other) => shared(spanOf(one), spanOf(other)) > 0)
  return [own.cell, ...row.filter((one) => isInner(one) && sameLine(one, cell) && isBelow(one))]
}

/** The lines of a cell without the words that are known. The reader can join cells between two rules. */
const linesLeft = (cell: Cell, known: ReadonlySet<Placed>) => {
  const left = cell.words.filter((word) => !known.has(word))
  return left.length === cell.words.length
    ? [cell]
    : [...Map.groupBy(left, ({ line }) => line).values()].map((words) => cellOf(words))
}

const isMarked = (text: string) =>
  /^(?:\d{1,2}|[a-z]|\([\da-z]\)|[*\u2020\u2021\u00a7#]+|notes?)[).:]?\s+\S/u.test(text) ||
  /^(?:Notes?|NOTES?)\b/u.test(text)

/** A note below a table stands under the names like one of them. No other cell is in its line. */
function isFootnote(one: Named, names: readonly Named[], values: readonly Named[]) {
  const { cell, table, turn } = one
  const own = values.filter((value) => value.turn === turn && besideHeads(one, value))
  if (table.row.length > 1 || !own.length || own.some((value) => value.cell.y > cell.y))
    return false
  const isWide = own.some((value) => rightOf(cell) > value.cell.x)
  const others = names.filter((name) => name !== one && name.cell.y < cell.y)
  const isSentence = cell.words.length > 3 && /[.!]$/u.test(cell.text)
  return (
    isWide || isSentence || (isMarked(cell.text) && !others.some(({ cell }) => isMarked(cell.text)))
  )
}

/** Whether a cited place is in the line of a name, and in the column of the other values. */
function isAt(citation: Citation, name: Named, values: readonly Named[], grid: Grid | undefined) {
  const [place] = citation.regions
  if (!place || !grid || (citation.turn ?? 0) !== name.turn) return false
  const area = upright(place, grid, name.turn)
  const [x, y] = [area.x * name.scale, area.y * name.scale]
  const [right, bottom] = [x + area.width * name.scale, y + area.height * name.scale]
  const own = values.filter((value) => value.turn === name.turn && besideHeads(name, value))
  return (
    Math.min(bottom, bottomOf(name.cell)) > Math.max(y, name.cell.y) &&
    own.some(({ cell, table: { headings } }) =>
      [cell, ...headings].some((one) => shared({ from: x, to: right }, spanOf(one)) > 0),
    )
  )
}

/** The words of `near` that are around no row of a table. */
function unmetIn(rows: readonly Row[]): Unmet {
  const [first, ...others] = rows
  const inAll = (word: string) =>
    others.every(({ lacking, outside, elsewhere }) =>
      [lacking, outside, elsewhere].some((words) => words.includes(word)),
    )
  return {
    lacking: [...(first?.lacking ?? []), ...(first?.elsewhere ?? [])].filter(inAll),
    outside: first?.outside.filter(inAll) ?? [],
    elsewhere: [],
    against: first?.against.filter((one) => others.every((row) => row.against.includes(one))) ?? [],
    also: [],
  }
}

/** Keep the table that `near` describes, or all of them without it. */
function chosen(rows: readonly Row[], near: string | undefined) {
  const poor = new Map<CitationPlace, string>()
  const notes = new Map<CitationPlace, readonly string[]>()
  if (near === undefined) return { rows, unclear: false, poor, notes }
  const tables = Map.groupBy(rows, ({ place }) => headOf(place.named))
  const scores = [...tables.values()].map((all) => Math.max(...all.map(({ score }) => score)))
  const most = Math.max(...scores)
  const best = [...tables.values()].filter((_, i) => most - (scores[i] ?? 0) < clear)
  for (const table of best) {
    const all = unmetIn(table)
    for (const row of table) {
      // Another row can have the condition that this one does not have.
      const isOther = [...row.lacking, ...row.outside, ...row.elsewhere].some(isCondition)
      if (isPoor(near, all) || isOther || row.against.length)
        poor.set(row.place, unmetWords(isPoor(near, all) ? all : row).join(' '))
      else notes.set(row.place, notesOfNear({ ...all, also: row.also }))
    }
  }
  return { rows: best.flat(), unclear: best.length > 1, poor, notes }
}

/** How many rows have each name. */
const countsOf = (rows: readonly Row[]) => {
  const counts = new Map<string, number>()
  for (const { item } of rows) if (item !== undefined) counts.set(item, (counts.get(item) ?? 0) + 1)
  return (item: string | undefined) => (item === undefined ? 0 : (counts.get(item) ?? 0))
}

/**
 * "Low" below "Fan A" and "Low" below "Fan B" are two rows. When a name stands several times, the
 * name of the group above belongs to it.
 */
function withGroups(rows: readonly Row[], alone: readonly Named[]) {
  const groups = alone.filter(({ table }) => table.row.length < 2)
  const used = new Set<Named>()
  const words = new Set(rows.flatMap(({ place }) => place.named.table.context?.words ?? []))
  for (const group of groups) if (group.cell.words.some((word) => words.has(word))) used.add(group)
  const first = countsOf(rows)
  // "Weight" in two lines, with "No load" and "Full load" beside it.
  const wide = rows.map((row) =>
    first(row.item) < 2 ? row : { ...row, item: row.full ?? row.item },
  )
  const count = countsOf(wide)
  const named = wide.map((row): Row => {
    const { page, named } = row.place
    if (count(row.item) < 2) return row
    const group = groups
      .filter(
        (one) =>
          one.page === page &&
          one.turn === named.turn &&
          one.cell.y < named.cell.y &&
          besideHeads(one, named),
      )
      .sort((a, b) => b.cell.y - a.cell.y)[0]
    const context = named.table.context
    if (!group || (context && context.y > group.cell.y)) {
      return context ? { ...row, item: `${context.text} > ${row.item}` } : row
    }
    used.add(group)
    return { ...row, item: `${group.cell.text} > ${row.item}` }
  })
  const left = countsOf(named)
  return {
    rows: named.map((row) =>
      left(row.item) < 2
        ? row
        : { ...row, notes: [...row.notes, `Several rows are called ${quoted(row.item ?? '')}.`] },
    ),
    used,
  }
}

/**
 * A footer under the last row can look like its outer name. The name of a merged cell stands in the
 * middle of its rows, so one of them is beside it or below it.
 */
const isAboveName = ({ cell, table, continued }: Named, values: readonly Named[]) =>
  table.label.some(
    (name) =>
      name.y > bottomOf(cell) &&
      !continued?.earlier.has(name) &&
      !values.some(
        (one) =>
          bottomOf(one.cell) > name.y && one.table.label.some((other) => hasWords(other, name)),
      ),
  )

/** Look up a limit only in the same table and on the same line. Two matches give no limit. */
async function beside(one: NamedPage, value: Named, cells: readonly Named[]) {
  const [cell, ...others] = cells.filter(
    (other) =>
      other.turn === value.turn &&
      !!other.continued === !!value.continued &&
      sameLine(other.cell, value.cell) &&
      besideHeads(value, other) &&
      other.cell.x !== value.cell.x &&
      other.table.label.length &&
      textOf(other.table.label) === textOf(value.table.label) &&
      other.table.label.every((label, i) => label.x === value.table.label[i]?.x),
  )
  if (cell?.heading?.level !== 3 || others.length || cell.empty || cell.shared) return
  const heading = cell.table.headings.map((head) => head.text)
  const row = cell.table.label.map((name) => name.text)
  return savedPlace(await one.place(cell, { heading, row }, true))
}

/** The first and last rows must agree with the two ends of the break. */
function joinRow(
  { page, before, more }: Continued,
  rows: Row[],
  alone: Named[],
  last: Row['beside'],
) {
  const { rest, cut } = more.goesOn
  if (!rest?.isSame && !cut) return false
  const first = rows.find((row) => row.place.page === page && row.place.named.continued)
  const previous = rows.findLast((row) => row.place.page === before.page)
  if (!first) return false
  const tail = alone.at(-1)
  if (
    tail?.page === before.page &&
    tail.cell.text === first.item &&
    tail.cell.text === before.names.at(-1)?.text
  ) {
    alone.pop()
    rows[rows.indexOf(first)] = {
      ...first,
      beside: first.beside.map((place, i) => place ?? last[i]),
    }
    return false
  }
  if (!previous) return false
  const a = previous.place.named
  const b = first.place.named
  if (
    textOf(a.table.label) !== textOf(before.names) ||
    textOf(b.table.label) !== textOf(more.model.rows[0]?.names ?? []) ||
    textOf(a.table.headings) !== textOf(b.table.headings) ||
    (!a.empty && !b.empty)
  )
    return false
  const [keep, other] = a.empty ? [first, previous] : [previous, first]
  rows.splice(rows.indexOf(other), 1)
  const end = b.table.label.at(-1)?.text ?? ''
  rows[rows.indexOf(keep)] = {
    ...keep,
    beside: keep.beside.map((place, i) => place ?? other.beside[i]),
    ...(cut
      ? {
          item: cut.replace(/[-\u2010\u00ad]$/u, '') + end,
          check: 'Check the row name. It is split across two pages.',
        }
      : {}),
  }
  return true
}

/**
 * Every value below a heading of a PDF. `name` is the heading over the names of the rows. Then a row
 * without a value is in the answer too.
 */
export async function citeRows(
  paper: Paper,
  file: Citation['file'],
  heading: readonly string[],
  name: string | undefined,
  { near, page }: { readonly near: string | undefined; readonly page: number | undefined },
  platform: FormatPlatform,
  options: CiteOptions,
  limits: readonly (readonly string[] | undefined)[] = [],
): Promise<RowsBelow> {
  const { signal } = options
  const asked: Asked = { row: [], heading }
  const left: string[] = []
  const all: Row[] = []
  const compare = near === undefined ? undefined : new Near(near)
  /** Names whose rows have no value of their own. */
  const alone: Named[] = []
  /** The same for the second name of a row, with all its names. */
  const inner: { readonly named: Named; readonly names: readonly string[] }[] = []
  let isNamed = name === undefined
  const grids = new Map<number, Grid>()
  let total = 0
  let last: Row['beside'] = []
  for await (const { number, one, values, more, check } of rowPages(
    paper,
    asked,
    page,
    signal,
    left,
  )) {
    grids.set(number, await paper.grid(number))
    total += values.length
    if (all.length > mostRows) continue
    const under =
      name === undefined
        ? []
        : (await one.find({ row: [], heading: [name] })).both.filter(
            (cell) => !more || !inContinuation(more, cell),
          )
    const below = under.filter((one) => isFootnote(one, under, values))
    const names = under.filter((one) => !below.includes(one))
    isNamed ||= names.length > 0
    const read = values.slice(0, mostRows + 1 - all.length).map((cell) => {
      const beside = cell.continued ? undefined : nameIn(names, cell)
      return {
        cell,
        own: cell.continued ? undefined : (beside ?? nameOver(names, cell)),
        isBeside: beside !== undefined,
      }
    })
    // A name over several rows does not say which one is meant, so the second name belongs to it.
    const counts = new Map<Named, number>()
    for (const { own } of read) if (own) counts.set(own, (counts.get(own) ?? 0) + 1)
    const shares = new Set([...counts].flatMap(([own, count]) => (count > 1 ? [headOf(own)] : [])))
    const second = read.flatMap(({ cell, own }) =>
      own && shares.has(headOf(own))
        ? cell.table.label.filter(({ x }) => x >= rightOf(own.cell)).map((one) => ({ one, cell }))
        : [],
    )
    const sides: (readonly Named[])[] = []
    for (const heading of limits)
      sides.push(heading ? (await column(one, { row: [], heading }, more)).both : [])
    const groupWords = new Set(values.flatMap((value) => value.table.context?.words ?? []))
    for (const { cell, own, isBeside } of read) {
      if (
        cell.empty &&
        cell.table.label.some((label) => label.words.some((word) => groupWords.has(word)))
      )
        continue
      const label = cell.continued && name ? underName(cell, name) : undefined
      isNamed ||= !!label
      const place = await one.place(cell, asked, isBeside || !!label)
      const full = own
        ? fullName(
            cell,
            own,
            second.map(({ one }) => one),
          )
        : cell.table.label.filter((one) => !below.some((note) => hasWords(one, note.cell)))
      const isShared = own !== undefined && shares.has(headOf(own))
      const said = own && !isShared ? own.cell.text : (label?.text ?? textOf(full))
      const lastName = full.at(-1)
      const notes = [
        ...(full.length > 2 && lastName && isUnit(lastName.text)
          ? [`Check the row name. "${lastName.text}" can be a unit.`]
          : []),
        ...(name === undefined || label || own?.heading?.level === 3
          ? []
          : [
              own
                ? `The names of the rows stand under ${quoted(textOf(own.table.headings))} in the file, and the question says ${quoted(name)}.`
                : `No name was found under ${quoted(name)} in the line of this value.`,
            ]),
        ...(isShared && full.length < 2 && (counts.get(own) ?? 0) > 1
          ? ['This name stands beside several rows, and nothing says which of them this is.']
          : []),
      ]
      const bounds: (CitationPlace | undefined)[] = []
      for (const side of sides) bounds.push(await beside(one, cell, side))
      // Check nearby words now. Only the scores depend on the other pages.
      all.push({
        place: savedPlace(place),
        fits: compare ? fitsOf(compare, place) : [],
        beside: bounds,
        ...(cell.continued && check ? { check } : {}),
        ...(isAboveName(cell, values)
          ? {
              check: 'A row name stands below this value. Check whether it belongs to this row.',
            }
          : {}),
        ...unranked,
        item: said || undefined,
        full: textOf(full) || undefined,
        names:
          cell.continued && full.length
            ? full.map(({ text }) => text)
            : own && (isShared ? full.map(({ text }) => text) : rowNames(cell, own.cell.text)),
        notes,
      })
    }
    const used = new Set(read.flatMap(({ own }) => own ?? []))
    const heads = new Set([...used].map(headOf))
    if (more && joinRow(more, all, alone, last)) total--
    alone.push(...names.filter((one) => !used.has(one) && heads.has(headOf(one))).map(savedName))
    const tail = alone.at(-1)
    // A limit can be on the line of the name, with the reading on the next page.
    last = []
    if (tail?.page === number && number < paper.count && sides.length) {
      const start = { ...tail, table: { ...tail.table, label: [...tail.table.label, tail.cell] } }
      last = await Promise.all(sides.map((side) => beside(one, start, side)))
    }
    // A second name without a value beside it is a row with an empty cell.
    const over = new Set(
      second.flatMap(({ one, cell }) =>
        cell.table.corner.flatMap((head) =>
          shared(spanOf(head), spanOf(one)) > 0 ? head.text : [],
        ),
      ),
    )
    const usedWords = new Set(second.flatMap(({ one }) => one.words))
    for (const heading of over)
      for (const named of (await one.find({ row: [], heading: [heading] })).both) {
        if (!second.some(({ cell }) => besideHeads(named, cell))) continue
        const own = nameOver(names, named) ?? nameIn(names, named)
        const outer = (own ? [own.cell] : named.table.label).map(({ text }) => text)
        for (const cell of linesLeft(named.cell, usedWords)) {
          const line = { ...named, cell }
          if (values.some((value) => nameIn([line], value)) || isFootnote(line, [], values))
            continue
          inner.push({ named: savedName(line), names: [...outer, cell.text] })
        }
      }
  }
  if (!all.length)
    return {
      rows: [],
      rest: [`No value was found below the heading ${quoted(heading.join(' > '))}.`, ...left].join(
        ' ',
      ),
      named: isNamed,
    }
  const closest = new Set(closestOf(all.map((row) => row.place.named)))
  const matching = all.filter((row) => closest.has(row.place.named))
  const scores = compare && scoresOf(matching.map(({ fits }) => fits))
  const kept = chosen(
    compare
      ? matching.map((row, i) => ({ ...row, score: scores?.[i] ?? 0, ...compare.unmet(row.fits) }))
      : matching,
    near,
  )
  const { rows: wantedRows, used: groups } = withGroups(kept.rows, alone)
  const rows: { readonly row: CitedRow; readonly at: readonly number[] }[] = []
  let lastPage = 0
  for (const row of wantedRows.slice(0, mostRows)) {
    if (lastPage && lastPage !== row.place.page) paper.forget(lastPage)
    lastPage = row.place.page
    throwIfAborted(signal)
    const { place, item, names, notes } = row
    const { named } = place
    const cited = withNotes(
      await citationOf(
        paper,
        file,
        place,
        {
          row: names,
          heading,
          alone: true,
        },
        platform,
      ),
      notes,
    )
    const regions = cited.regions.filter((part) => !part.page)
    const { picture, warnings } = await drawCited(
      paper,
      { ...cited, regions },
      platform,
      options,
      signal,
    )
    const citation = withNotes(cited, [
      ...(kept.notes.get(place) ?? []),
      ...(await notesOfDrawing(paper, place.page, regions, warnings)),
    ])
    const answer = judge(asked, undefined, [{ place, ...unranked }], 1, grids)
    const others = wantedRows.filter(
      (other) =>
        other !== row &&
        other.place.page === place.page &&
        other.place.named.turn === named.turn &&
        sameLine(other.place.named.cell, named.cell) &&
        besideHeads(other.place.named, named),
    )
    const bounds: (Citation | undefined)[] = []
    for (const side of row.beside) {
      if (!side) {
        bounds.push(undefined)
        continue
      }
      const { label, headings } = side.named.table
      bounds.push(
        await citationOf(
          paper,
          file,
          side,
          {
            row: label.map((cell) => cell.text),
            heading: headings.map((cell) => cell.text),
            alone: true,
          },
          platform,
        ),
      )
    }
    const strike = strikeNote(cited.notes)
    const poor = kept.poor.get(place)
    const doubts = [
      ...(strike ? [strike] : []),
      ...(others.length
        ? [
            others.some((other) => headOf(other.place.named) === headOf(named))
              ? 'Several values stand under the same heading in this row. Look at the picture.'
              : severalColumns(
                  [row, ...others].map(({ place }) =>
                    place.named.table.headings.map(({ text }) => text),
                  ),
                ),
          ]
        : []),
      ...(kept.unclear
        ? [`Several tables fit ${quoted(near ?? '')}. Set "near" to other words, or "page".`]
        : []),
      ...(poor ? [poor] : []),
    ]
    rows.push({
      at: [place.page, named.cell.y, named.cell.x],
      row: {
        ...(item === undefined ? {} : { item }),
        ...(row.check ? { check: row.check } : {}),
        found: doubts.length ? 'unclear' : answer.found,
        reason: [answer.reason, ...doubts].join(' '),
        citation,
        beside: bounds,
        picture,
      },
    })
  }
  if (lastPage) paper.forget(lastPage)
  const tables = new Set(kept.rows.map(({ place }) => `${place.page} ${place.named.turn}`))
  const empty = [
    ...alone
      .filter((one) => !groups.has(one))
      .map((named) => ({ named, names: [named.cell.text] })),
    ...inner,
  ]
  for (const { named, names } of empty.slice(0, mostRows)) {
    const { cell, page, turn } = named
    if (!tables.has(`${page} ${turn}`)) continue
    const answer = await citeNamed(paper, file, { row: names, heading }, { near, page }, platform, {
      ...options,
      row: names,
      heading,
    })
    const values = kept.rows.flatMap(({ place }) => (place.page === page ? place.named : []))
    const citation = answer.citations.find((one) => isAt(one, named, values, grids.get(page)))
    if (!citation && answer.found !== 'no') {
      const reason = `The table on page ${page} has the row ${quoted(names.join(' > '))}, and no cell below ${quoted(heading.join(' > '))} was found in its line. Look at the page.`
      const item = names.join(' > ')
      rows.push({ at: [page, cell.y, cell.x], row: { item, found: 'unclear', reason } })
      continue
    }
    rows.push({
      at: [page, cell.y, cell.x],
      row: {
        item: names.join(' > '),
        // The table has this row, so a person must look why nothing was found in it.
        found: answer.found === 'no' ? 'unclear' : answer.found,
        reason: answer.reason,
        ...(citation ? { citation } : {}),
        ...(answer.picture ? { picture: answer.picture } : {}),
      },
    })
  }
  if (total > mostRows)
    left.push(`Only the first ${mostRows} of ${total} rows were read. Set "page".`)
  return {
    rows: rows
      .sort(
        ({ at: [a = 0, b = 0, c = 0] }, { at: [d = 0, e = 0, f = 0] }) => a - d || b - e || c - f,
      )
      .map(({ row }) => row),
    rest: left.join(' '),
    named: isNamed,
  }
}

/** All names of the row when the reader found the same one, so that a check finds them again. */
function rowNames({ table: { label } }: Named, item: string) {
  const names = label.map(({ text }) => text)
  return names.includes(item) ? names : [item]
}
