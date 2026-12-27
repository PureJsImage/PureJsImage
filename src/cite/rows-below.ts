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
import { bottomOf, middleX, rightOf } from './boxes.ts'
import { type Cell, linesOf, sameLine } from './cells.ts'
import { quoted } from './choose.ts'
import { placed } from './direction.ts'
import { clear } from './find.ts'
import type { Asked } from './fits.ts'
import { type Named, NamedPage } from './named-page.ts'
import { notesOfDrawing } from './notes.ts'
import { withNotes } from './page.ts'
import type { Grid, Paper } from './paper.ts'
import { drawCited } from './picture.ts'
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
}

interface Row extends Ranked {
  readonly item: string | undefined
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
  const count = countsOf(rows)
  const named = rows.map((row): Row => {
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
  const grids = new Map<number, Grid>()
  for (const [number, cells] of [...wanted].sort(([a], [b]) => a - b)) {
    throwIfAborted(signal)
    grids.set(number, await paper.grid(number))
    const known = new Set(cells.map(({ cell }) => `${cell.x} ${cell.y}`))
    const one = await NamedPage.open(paper, number)
    const values = (await one.find(asked)).both.filter(({ cell }) =>
      known.has(`${cell.x} ${cell.y}`),
    )
    const names = name === undefined ? [] : (await one.find({ row: [], heading: [name] })).both
    const used = new Set<Named>()
    for (const cell of values.slice(0, mostRows + 1 - all.length)) {
      const own = nameIn(names, cell)
      if (own) used.add(own)
      const place = await one.place(cell, asked, own !== undefined)
      const said = own ? own.cell.text : textOf(cell.table.label)
      const note =
        name === undefined || own?.heading?.level === 3
          ? undefined
          : own
            ? `The names of the rows stand under ${quoted(textOf(own.table.headings))} in the file, and the question says ${quoted(name)}.`
            : `No name was found under ${quoted(name)} in the line of this value.`
      all.push({
        place,
        score: 0,
        item: said || undefined,
        names: own && rowNames(cell, own.cell.text),
        notes: note === undefined ? [] : [note],
      })
    }
    const heads = new Set([...used].map(headOf))
    alone.push(...names.filter((one) => !used.has(one) && heads.has(headOf(one))))
    paper.forget(number)
  }
  if (!all.length)
    return { rows: [], rest: [missing(heading, found), ...open(found), ...gaps(found)].join(' ') }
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
    const doubts = [
      ...(others.length
        ? [
            `Several columns fit in this row: ${[row, ...others].map(({ place }) => quoted(textOf(place.named.table.headings))).join(', ')}. Set "heading" to all names over the right one.`,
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
  for (const { cell, page, turn } of alone.filter((one) => !groups.has(one)).slice(0, mostRows)) {
    if (!tables.has(`${page} ${turn}`)) continue
    const answer = await citeNamed(
      paper,
      file,
      { row: [cell.text], heading },
      { near, page },
      platform,
      { ...options, row: cell.text, heading },
    )
    const [citation] = answer.citations
    rows.push({
      at: [page, cell.y, cell.x],
      row: {
        item: cell.text,
        found: answer.found,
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
  }
}

/** All names of the row when the reader found the same one, so that a check finds them again. */
function rowNames({ table: { label } }: Named, item: string) {
  const names = label.map(({ text }) => text)
  return names.includes(item) ? names : [item]
}

const missing = (heading: readonly string[], { halves }: Searched) =>
  `No value was found below the heading ${quoted(heading.join(' > '))}.${halves.some(({ found }) => found.hasName) ? ' The words are in the file, and nothing stands below them that belongs to a table.' : ''}`
