import { throwIfAborted } from '../abort.ts'
import type { FormatPlatform } from '../inspect/formats.ts'
import { citationOf, namedAt } from './ask.ts'
import { strikeNote } from './crossed.ts'
import type { Asked } from './fits.ts'
import { NamedPage } from './named-page.ts'
import { notesOfDrawing } from './notes.ts'
import { withNotes } from './page.ts'
import type { Paper } from './paper.ts'
import { drawCited } from './picture.ts'
import { isNoNumber } from './printed.ts'
import type { TableRow, TableValue } from './table-types.ts'
import { type RowParts, tablesOf, usualCells } from './tables.ts'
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
  /** The cells below "Unit" in this row. */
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
): Promise<Citation | undefined> {
  const names = {
    ...(value.row.length ? { row: value.row } : {}),
    ...(value.heading.length ? { heading: value.heading } : {}),
  }
  if (!value.row.length && !value.heading.length) return
  const place = await namedAt(paper, page, names, value.region, named)
  if (!place) return
  const citation = await citationOf(paper, file, place, { ...names, alone: true }, platform)
  // The question of the job has other names than the table, so all doubts of the table count.
  const more = value.notes.filter((note) => !citation.notes.includes(note) && !isNoNumber(note))
  return withNotes(citation, more)
}

/**
 * Every value whose row and heading have some names. Without a heading, these are all values in
 * columns with numbers, except the names of rows and the values under the headings of `beside`.
 */
export async function citeEach(
  paper: Paper,
  file: Citation['file'],
  asked: Asked,
  beside: readonly (readonly string[])[],
  page: number | undefined,
  isOther: (value: TableValue) => boolean,
  platform: FormatPlatform,
  options: CiteOptions,
): Promise<EachAnswer> {
  const { signal } = options
  const rows = new WeakMap<TableRow, RowParts>()
  const question = { page, asked, maxCells: usualCells }
  const isUnit = ({ heading }: TableValue) => /^units?$/iu.test(heading.at(-1) ?? '')
  const { tables, notes } = await tablesOf(paper, question, signal, {
    rows,
    beside: [...beside, ['Unit']],
  })
  const all = tables.flatMap((table) =>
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
      return row.values.filter(isWanted).map((value) => ({ value, parts, group: row.group }))
    }),
  )
  // A cell over several rows is one reading. It stands once in the answer.
  const seen = new Set<string>()
  const once = all.filter(({ value, parts }) => {
    const key = `${parts.page} ${middle(value)}`
    return !seen.has(key) && seen.add(key)
  })
  const values: EachValue[] = []
  let [last, named]: [number, NamedPage | undefined] = [0, undefined]
  /** A limit over several rows is cited once for each name of a row. */
  const known = new Map<string, Citation | undefined>()
  for (const { value, parts, group } of once.slice(0, mostValues)) {
    throwIfAborted(signal)
    const { page: number } = parts
    if (!named || last !== number) {
      if (last) paper.forget(last)
      known.clear()
      named = await NamedPage.open(paper, number)
      last = number
    }
    const others: (Citation | undefined)[][] = []
    for (const [i, places] of parts.beside.entries()) {
      const wanted = i < beside.length ? places : places.filter(isUnit)
      const own = new Map(wanted.map((one) => [middle(one), one]))
      const made: (Citation | undefined)[] = []
      for (const [place, one] of own) {
        const key = `${place} ${one.row.join('\n')}`
        if (!known.has(key)) known.set(key, await cited(paper, file, number, one, named, platform))
        made.push(known.get(key))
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
    const first = await cited(paper, file, number, value, named, platform)
    if (!first) {
      const reason =
        'Its names do not lead back to this cell, so it has no citation. Look at the page.'
      values.push({ ...facts, found: 'unclear', reason })
      continue
    }
    // The limit can stand between two lines of a merged cell, and its heading over another column.
    const limits = others
      .flat()
      .flatMap((one) =>
        (one?.regions ?? []).flatMap(({ role, ...area }): CitedRegion[] =>
          role === 'heading'
            ? [{ role, ...area }]
            : role === 'place'
              ? [{ role: 'context', ...area }]
              : [],
        ),
      )
    const shown = { ...first, regions: [...first.regions, ...limits] }
    const { picture, warnings } = await drawCited(paper, shown, platform, options, signal)
    const more = await notesOfDrawing(paper, number, first.regions, warnings)
    const strike = strikeNote(first.notes)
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
