import { throwIfAborted } from '../abort.ts'
import type { FormatPlatform } from '../inspect/formats.ts'
import {
  citationOf,
  citeNamed,
  judge,
  open,
  type Ranked,
  ranked,
  type Searched,
  search,
} from './ask.ts'
import { bottomOf, middleX, rightOf, shared, spanOf } from './boxes.ts'
import { type Cell, cellOf, linesOf, sameLine } from './cells.ts'
import { quoted } from './choose.ts'
import { strikeNote } from './crossed.ts'
import { type Placed, placed } from './direction.ts'
import { clear } from './find.ts'
import type { Asked } from './fits.ts'
import { type Named, NamedPage } from './named-page.ts'
import { notesOfDrawing } from './notes.ts'
import { withNotes } from './page.ts'
import type { Grid, Paper } from './paper.ts'
import { drawCited } from './picture.ts'
import { upright } from './turn.ts'
import type { Citation, CiteAnswer, CiteOptions } from './types.ts'
import { gaps } from './value.ts'

/** Rows of one question that are cited. */
const mostRows = 500

/** The answer for one row of a table. */
export interface CitedRow extends Pick<CiteAnswer, 'found' | 'reason' | 'picture'> {
  /** The name of the row. Left out when none is certain. */
  readonly item?: string
  readonly citation?: Citation
}

export interface RowsBelow {
  readonly rows: readonly CitedRow[]
  /** Why there can be more rows than these, or none. */
  readonly rest: string
  /** Whether the page has the heading over the names. Without it the rows have the names that stand there. */
  readonly named: boolean
}

interface Row extends Ranked {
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
const headOf = ({ page, table: { headings } }: Named) =>
  [page, ...headings.map(({ x, y }) => `${Math.round(x)} ${Math.round(y)}`)].join()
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

/** Keep the table that `near` describes, or all of them without it. */
function chosen(rows: readonly Row[], near: string | undefined) {
  if (near === undefined) return { rows, unclear: false }
  const tables = Map.groupBy(rows, ({ place }) => headOf(place.named))
  const scores = [...tables.values()].map((all) => Math.max(...all.map(({ score }) => score)))
  const most = Math.max(...scores)
  const best = [...tables.values()].filter((_, i) => most - (scores[i] ?? 0) < clear)
  return { rows: best.flat(), unclear: best.length > 1 }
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
    if (!group) return row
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

/** Lines at the top of a page that can stand above a table which goes on there. */
const mostAbove = 4

/**
 * Rows on the next page in the same columns, without headings above them. Their values are not read,
 * because no heading says what they are. The reader of the table must know that they exist.
 */
async function goesOn(paper: Paper, rows: readonly Row[], grids: ReadonlyMap<number, Grid>) {
  const last = Math.max(...rows.map(({ place }) => place.page))
  const width = grids.get(last)?.width
  const columns = rows.flatMap(({ place: { page, named } }) => {
    const [name] = named.table.label
    return page === last && !named.turn && name
      ? [{ name, cell: named.cell, scale: named.scale }]
      : []
  })
  const isUnder = (one: Cell, above: Cell, scale: number) =>
    [
      one.x - above.x / scale,
      rightOf(one) - rightOf(above) / scale,
      middleX(one) - middleX(above) / scale,
    ].some((gap) => Math.abs(gap) < one.height / 2)
  const pages: string[] = []
  for (let page = last + 1; columns.length && page <= paper.count; page++) {
    const grid = await paper.grid(page)
    if (grid.width !== width) break
    const words = placed((await paper.text(page)).words, grid).filter(({ turn }) => !turn)
    paper.forget(page)
    const names: string[] = []
    for (const [index, { cells }] of linesOf(words, []).entries()) {
      const pair = columns.flatMap(({ name, cell, scale }) => {
        const own = cells.find((one) => isUnder(one, name, scale))
        const value = own && cells.find((one) => one.x > own.x && isUnder(one, cell, scale))
        return value ? [{ own, value }] : []
      })[0]
      if (!pair && names.length + index < mostAbove) continue
      // Another heading, or the end of the table.
      if (!pair?.value.value) break
      names.push(pair.own.text)
    }
    const [first, end = first] = [names[0], names.at(-1)]
    if (first === undefined || end === undefined) break
    pages.push(
      `${names.length} ${names.length > 1 ? 'rows' : 'row'} on page ${page} from ${quoted(first)} to ${quoted(end)}`,
    )
  }
  return pages.length
    ? [
        `The table can go on without its headings: ${pages.join(', and ')}. These values are not here. Look at the page.`,
      ]
    : []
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
): Promise<RowsBelow> {
  const { signal } = options
  const asked: Asked = { row: [], heading }
  const found = await search(paper, asked, page, 1, signal)
  const wanted = Map.groupBy(found.places, (one) => one.page)
  const all: Row[] = []
  /** Names whose rows have no value of their own. */
  const alone: Named[] = []
  /** The same for the second name of a row, with all its names. */
  const inner: { readonly named: Named; readonly names: readonly string[] }[] = []
  let isNamed = name === undefined
  const grids = new Map<number, Grid>()
  for (const [number, cells] of [...wanted].sort(([a], [b]) => a - b)) {
    throwIfAborted(signal)
    grids.set(number, await paper.grid(number))
    const known = new Set(cells.map(({ cell }) => `${cell.x} ${cell.y}`))
    const one = await NamedPage.open(paper, number)
    const values = (await one.find(asked)).both.filter(({ cell }) =>
      known.has(`${cell.x} ${cell.y}`),
    )
    const under = name === undefined ? [] : (await one.find({ row: [], heading: [name] })).both
    const below = under.filter((one) => isFootnote(one, under, values))
    const names = under.filter((one) => !below.includes(one))
    isNamed ||= names.length > 0
    const read = values.slice(0, mostRows + 1 - all.length).map((cell) => {
      const beside = nameIn(names, cell)
      return { cell, own: beside ?? nameOver(names, cell), isBeside: beside !== undefined }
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
    for (const { cell, own, isBeside } of read) {
      const place = await one.place(cell, asked, isBeside)
      const full = own
        ? fullName(
            cell,
            own,
            second.map(({ one }) => one),
          )
        : cell.table.label.filter((one) => !below.some((note) => hasWords(one, note.cell)))
      const isShared = own !== undefined && shares.has(headOf(own))
      const said = own && !isShared ? own.cell.text : textOf(full)
      const notes = [
        ...(name === undefined || own?.heading?.level === 3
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
      all.push({
        place,
        score: 0,
        item: said || undefined,
        full: textOf(full) || undefined,
        names: own && (isShared ? full.map(({ text }) => text) : rowNames(cell, own.cell.text)),
        notes,
      })
    }
    const used = new Set(read.flatMap(({ own }) => own ?? []))
    const heads = new Set([...used].map(headOf))
    alone.push(...names.filter((one) => !used.has(one) && heads.has(headOf(one))))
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
          inner.push({ named: line, names: [...outer, cell.text] })
        }
      }
    paper.forget(number)
  }
  if (!all.length)
    return {
      rows: [],
      rest: [missing(heading, found), ...open(found), ...gaps(found)].join(' '),
      named: isNamed,
    }
  const scores = new Map(
    ranked(
      all.map(({ place }) => place),
      near,
    ).map((one) => [one.place, one]),
  )
  const kept = chosen(
    all.map((row) => ({ ...row, score: scores.get(row.place)?.score ?? 0 })),
    near,
  )
  const { rows: wantedRows, used: groups } = withGroups(kept.rows, alone)
  const rows: { readonly row: CitedRow; readonly at: readonly number[] }[] = []
  for (const row of wantedRows.slice(0, mostRows)) {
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
    const { picture, warnings } = await drawCited(paper, cited, platform, options, signal)
    const citation = withNotes(
      cited,
      await notesOfDrawing(paper, place.page, cited.regions, warnings),
    )
    const answer = judge(asked, undefined, [{ place, score: 0 }], 1, grids)
    const others = wantedRows.filter(
      (other) =>
        other !== row &&
        other.place.page === place.page &&
        other.place.named.turn === named.turn &&
        sameLine(other.place.named.cell, named.cell) &&
        besideHeads(other.place.named, named),
    )
    const strike = strikeNote(cited.notes)
    const doubts = [
      ...(strike ? [strike] : []),
      ...(others.length
        ? [
            others.some((other) => headOf(other.place.named) === headOf(named))
              ? 'Several values stand under the same heading in this row. Look at the picture.'
              : `Several columns fit in this row: ${[row, ...others].map(({ place }) => quoted(textOf(place.named.table.headings))).join(', ')}. Set "heading" to all names over the right one.`,
          ]
        : []),
      ...(kept.unclear
        ? [`Several tables fit ${quoted(near ?? '')}. Set "near" to other words, or "page".`]
        : []),
    ]
    rows.push({
      at: [place.page, named.cell.y, named.cell.x],
      row: {
        ...(item === undefined ? {} : { item }),
        found: doubts.length ? 'unclear' : answer.found,
        reason: [answer.reason, ...doubts].join(' '),
        citation,
        picture,
      },
    })
  }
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
  const left = [
    ...(await goesOn(paper, kept.rows, grids)),
    ...open(found),
    ...(found.places.length > mostRows
      ? [`Only the first ${mostRows} of ${found.places.length} rows were read. Set "page".`]
      : []),
  ]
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

const missing = (heading: readonly string[], { halves }: Searched) =>
  `No value was found below the heading ${quoted(heading.join(' > '))}.${halves.some(({ found }) => found.hasName) ? ' The words are in the file, and nothing stands below them that belongs to a table.' : ''}`
