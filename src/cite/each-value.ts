import { throwIfAborted } from '../abort.ts'
import type { FormatPlatform } from '../inspect/formats.ts'
import { citationOf, namedAt, unranked } from './ask.ts'
import { quoted } from './choose.ts'
import { strikeNote } from './crossed.ts'
import { Near } from './find.ts'
import type { Asked } from './fits.ts'
import { Continuations, type Continued, NamedPage } from './named-page.ts'
import { fitOf } from './names.ts'
import { notesOfHeading, severalColumns } from './names-notes.ts'
import { notesOfDrawing, notesOfNear } from './notes.ts'
import { withNotes } from './page.ts'
import type { Paper } from './paper.ts'
import { drawCited } from './picture.ts'
import type { PageTable, TableRow, TableValue } from './table-types.ts'
import { type RowParts, tablesOf, usualCells, type Wanted } from './tables.ts'
import type { Citation, CiteAnswer, CitedRegion, CiteOptions } from './types.ts'

/** Values of one question that are cited. */
const mostValues = 500

/** A value of a table that fits a question, with the values under other headings of its row. */
export interface EachValue extends Pick<CiteAnswer, 'found' | 'reason' | 'picture'> {
  /** The names of its row. */
  readonly item?: string
  readonly page: number
  readonly value: TableValue
  readonly citation?: Citation
  /** For each heading of `beside`, the places under it in this row. */
  readonly beside: readonly (readonly (Citation | undefined)[])[]
  /** The cells of this row in a column of units. */
  readonly units: readonly (Citation | undefined)[]
}

export interface EachAnswer {
  readonly values: readonly EachValue[]
  /** What was left out, and why there can be more. */
  readonly rest: string
}

const middle = ({ region: { x, y, width, height } }: TableValue) =>
  `${x + width / 2} ${y + height / 2}`

/** The value as a citation. The names must lead to the same place, or nobody could check it. */
async function cited(
  paper: Paper,
  file: Citation['file'],
  page: number,
  value: TableValue,
  named: NamedPage,
  platform: FormatPlatform,
  more: Continued | undefined,
): Promise<Citation | undefined> {
  const names = {
    ...(value.row.length ? { row: value.row } : {}),
    ...(value.heading.length ? { heading: value.heading } : {}),
  }
  if (!value.row.length && !value.heading.length) return
  const place = await namedAt(paper, page, names, value.region, named, more)
  if (!place) return
  const citation = await citationOf(paper, file, place, { ...names, alone: true }, platform)
  // The question of the job has other names than the table, so all doubts of the table count.
  return withNotes(
    citation,
    value.notes.filter((note) => !citation.notes.includes(note)),
  )
}

/** One row can have its name above the break and its reading below it. */
function splitCells(tables: readonly PageTable[], rowsOf: WeakMap<TableRow, RowParts>) {
  const other = new Map<TableRow, RowParts>()
  const skipped = new Set<TableValue>()
  const ends = new Map<number, TableRow>()
  for (const { page, rows } of tables) {
    for (const row of rows) {
      const before = row.startsOn ? ends.get(row.startsOn) : undefined
      if (before?.goesOnTo === page) {
        const first = rowsOf.get(before)
        const last = rowsOf.get(row)
        if (first && last) {
          other.set(row, first)
          other.set(before, last)
        }
        for (const value of row.values) {
          const above = before.values.find((one) => one.column === value.column)
          if (!above) continue
          const below =
            value.text &&
            (!above.text || (value.number !== undefined && above.number === undefined))
          skipped.add(below ? above : value)
        }
      }
      if (row.goesOnTo) ends.set(page, row)
    }
  }
  return { skipped, other }
}

/** Keep all pages of a table when its title fits "near". */
function nearTitle(
  tables: readonly PageTable[],
  near: string | undefined,
): { readonly selected: readonly PageTable[]; readonly doubt?: string } {
  if (!near) return { selected: tables }
  const groups: PageTable[][] = []
  for (const table of tables) {
    const last = groups.at(-1)
    if (last && table.goesOnFrom === last.at(-1)?.page) last.push(table)
    else groups.push([table])
  }
  const asked = new Near(near)
  const levelOf = (title: string | undefined) => {
    const found = title === undefined ? undefined : asked.inTitle(title)
    if (!found) return 0
    return found.words ? fitOf([found.words], [found.title]).level : 2
  }
  const scores = groups.map((group) => Math.max(...group.map(({ title }) => levelOf(title))))
  const best = Math.max(0, ...scores)
  const selected = groups.filter((_, i) => scores[i] === best)
  const next = 'Set "near" to words of one title, or set "page".'
  return {
    selected: selected.flat(),
    ...(!best
      ? { doubt: `No title of these tables has all words of ${quoted(near)}. ${next}` }
      : selected.length > 1
        ? { doubt: `Several tables fit. ${next}` }
        : {}),
  }
}

/**
 * Every value whose row and heading have some names. Without a heading, these are all values in
 * columns with numbers, except the names of rows and the values under the headings of `beside`.
 * With `isRow`, each row has one value, which is under the closest heading.
 */
export async function citeEach(
  paper: Paper,
  file: Citation['file'],
  asked: Asked,
  beside: readonly (readonly string[])[],
  page: number | undefined,
  isOther: (value: TableValue) => boolean,
  isRow: boolean,
  platform: FormatPlatform,
  options: CiteOptions,
  lastSide?: Wanted['last'],
): Promise<EachAnswer> {
  const { signal } = options
  const rows = new WeakMap<TableRow, RowParts>()
  const question = { page, asked, maxCells: usualCells }
  const { tables, notes } = await tablesOf(paper, question, signal, {
    rows,
    beside,
    headingOnly: true,
    closest: isRow,
    last: lastSide,
  })
  const { selected, doubt } = nearTitle(tables, options.near)
  const { skipped, other } = splitCells(selected, rows)
  const all = selected.flatMap((table) =>
    table.rows.flatMap((row) => {
      const parts = rows.get(row)
      if (!parts) return []
      const limits = new Set(parts.beside.slice(0, beside.length).flat().map(middle))
      const isWanted = (value: TableValue) =>
        asked.heading.length > 0 ||
        (!value.isName &&
          parts.numeric.has(value.column) &&
          !limits.has(middle(value)) &&
          !isOther(value))
      const wanted = row.values.filter((value) => !skipped.has(value) && isWanted(value))
      const columns = [
        ...new Map(wanted.map(({ heading }) => [heading.join('\n'), heading])).values(),
      ]
      return wanted.map((value) => ({
        value,
        several: isRow && columns.length > 1 ? severalColumns(columns) : undefined,
        parts,
        group: row.group,
        rest: other.get(row),
        table,
      }))
    }),
  )
  // A cell over several rows is one reading. It stands once in the answer.
  const seen = new Set<string>()
  const once = all.filter(({ value, parts }) => {
    const key = `${parts.page} ${middle(value)}`
    return !seen.has(key) && seen.add(key)
  })
  const near = options.near ? new Near(options.near) : undefined
  const values: EachValue[] = []
  const chain = new Continuations(paper)
  let joined: Continued | undefined
  let [last, named]: [number, NamedPage | undefined] = [0, undefined]
  /** A limit over several rows is cited once for each name of a row. */
  const known = new Map<string, Citation | undefined>()
  for (const { value, several, parts, group, table, rest } of once.slice(0, mostValues)) {
    throwIfAborted(signal)
    const { page: number } = parts
    if (!named || last !== number) {
      if (last) paper.forget(last)
      known.clear()
      const from = table.headingsOn ?? table.goesOnFrom
      joined =
        from === undefined
          ? undefined
          : chain.carried?.page === number - 1
            ? await chain.read(number)
            : await chain.through(from, number)
      named = await NamedPage.open(paper, number)
      last = number
    }
    const continuation = table.goesOnFrom ? joined : undefined
    const others: (Citation | undefined)[][] = []
    for (const [i, places] of parts.beside.entries()) {
      const across = rest?.beside[i] ?? []
      const useOther = rest && !places.some((one) => one.text) && across.some((one) => one.text)
      const cells = useOther ? across : places
      const source = useOther ? rest.page : number
      const own = new Map(cells.map((one) => [middle(one), one]))
      const made: (Citation | undefined)[] = []
      for (const [place, one] of own) {
        const key = `${source} ${place} ${one.row.join('\n')}`
        if (!known.has(key)) {
          const side = useOther ? await NamedPage.open(paper, source) : named
          const found = await cited(
            paper,
            file,
            source,
            one,
            side,
            platform,
            useOther ? undefined : continuation,
          )
          known.set(key, found)
        }
        const cite = known.get(key)
        const wanted = beside[i]
        // "Lower limit" is another limit than "Limit".
        made.push(cite && wanted ? withNotes(cite, notesOfHeading(wanted, one.heading)) : cite)
      }
      others.push(made)
    }
    const names = [...(group ? [group] : []), ...value.row]
    const facts = {
      ...(names.length ? { item: names.join(' > ') } : {}),
      page: number,
      value,
      beside: others.slice(0, beside.length),
      units: others.at(-1) ?? [],
    }
    const first = await cited(paper, file, number, value, named, platform, continuation)
    if (!first) {
      const reason =
        'Its names do not lead back to this cell, so it has no citation. Look at the page.'
      values.push({ ...facts, found: 'unclear', reason })
      continue
    }
    // The limit can stand between two lines of a merged cell, and its heading over another column.
    const limits = others
      .flat()
      .filter((one) => one?.picture.page === number)
      .flatMap((one) =>
        (one?.regions ?? []).flatMap(({ role, ...area }): CitedRegion[] =>
          role === 'heading'
            ? [{ role, ...area }]
            : role === 'place'
              ? [{ role: 'context', ...area }]
              : [],
        ),
      )
    const own = first.regions.filter((part) => !part.page)
    const shown = { ...first, regions: [...own, ...limits.filter((part) => !part.page)] }
    const { picture, warnings } = await drawCited(paper, shown, platform, options, signal)
    const more = [
      // "Unit 2" can be an exact heading under a wider one such as "Measured (mW)".
      ...(!isRow &&
      value.heading.length > 1 &&
      value.heading.some((name) => fitOf(asked.heading, [name]).level === 3)
        ? []
        : notesOfHeading(asked.heading, value.heading)),
      ...table.notes.filter((note) => !first.notes.includes(note)),
      ...notesOfNear({
        ...unranked,
        also: near?.rivals([...names, ...value.heading], table.title ?? '') ?? [],
      }),
      ...(await notesOfDrawing(paper, number, own, warnings)),
    ]
    const strike = strikeNote(first.notes) ?? several ?? doubt
    values.push({
      ...facts,
      found: strike ? 'unclear' : 'yes',
      reason: strike ?? '',
      citation: withNotes(first, more),
      picture,
    })
  }
  return {
    values,
    rest: [
      ...notes,
      ...(once.length > mostValues
        ? [`Only the first ${mostValues} of ${once.length} values are here. Set "page".`]
        : []),
    ].join(' '),
  }
}
