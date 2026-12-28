import type { PageTable, TableRow, TableValue } from '../cite/table-types.ts'
import type { NotesOnce } from './notes-once.ts'

/** Places that a note names before it only counts them. */
export const mostPlaces = 4

export const named = (names: readonly string[]) => names.join(' > ')
/** One line for a cell, whatever its text has. */
export const oneLine = (text: string) => text.replace(/[\s\p{Cc}]+/gu, ' ').trim()
export const headingOf = ({ heading, column }: TableValue) =>
  heading.length ? oneLine(named(heading)) : `column ${column}`

export const allValues = 'All values that are not sure'

/** A note with the values that have it, or without them when all have it. */
export interface Noted {
  readonly places?: string | undefined
  readonly note: string
}

/** The notes of some values, each one once, with the places that have it. */
export function notesOf(
  values: readonly TableValue[],
  placeOf: (value: TableValue) => string,
): readonly Noted[] {
  const places = new Map<string, Set<string>>()
  for (const value of values)
    for (const note of value.notes) {
      const known = places.get(note)
      if (known) known.add(placeOf(value))
      else places.set(note, new Set([placeOf(value)]))
    }
  const all = new Set(values.map(placeOf)).size
  return [...places].map(([text, own]) => {
    const note = oneLine(text)
    if (own.size === all && all > 1) return { places: allValues, note }
    const shown = [...own].slice(0, mostPlaces).join('; ')
    return {
      places: `${shown}${own.size > mostPlaces ? ` and ${own.size - mostPlaces} more` : ''}`,
      note,
    }
  })
}

/** Whether a value is the same merged cell as another one. */
const isSame = (value: TableValue, other: TableValue | undefined) =>
  !!other &&
  !!(value.rows ?? value.headings) &&
  value.text === other.text &&
  value.region.x === other.region.x &&
  value.region.y === other.region.y

/** Why values of a table are not sure, and where. */
export function doubtsIn({ kind, rows }: PageTable): readonly Noted[] {
  const values = rows.flatMap((row) => row.values.map((value) => ({ value, row })))
  const rowOf = new Map(values.map(({ value, row }) => [value, row]))
  return notesOf(
    values.flatMap(({ value }) => (value.sure || value.isName ? [] : [value])),
    (value) =>
      [oneLine(named(rowOf.get(value)?.row ?? [])), ...(kind === 'list' ? [] : [headingOf(value)])]
        .filter(Boolean)
        .join(', '),
  )
}

/** Where a table begins that goes on from another page. */
function pagesOf({ goesOnFrom, headingsOn }: PageTable) {
  if (goesOnFrom === undefined) return ''
  const heads = headingsOn === undefined ? '' : `, headings from page ${headingsOn}`
  return `, goes on from page ${goesOnFrom}${heads}`
}

/** A table for people and models: a line for each row, with all names of the row. */
export function tableText(
  table: PageTable,
  number: number,
  pictureOf: (row: TableRow) => string | undefined,
  once: NotesOnce,
): string {
  const { page, title, kind, columns, rows, notes } = table
  const used = new Set<string>()
  const isKept = ({ isName }: TableValue) => !isName
  const shown = columns
    .map((heading, i) => ({ heading, column: i + 1 }))
    .filter(({ column }) =>
      rows.some(({ values }) => values.some((one) => one.column === column && isKept(one))),
    )
  const cellOf = (value: TableValue, row: TableRow, above: TableRow | undefined) => {
    const marks = [
      ...(value.sure ? [] : ['?']),
      ...(above?.values.some((other) => isSame(value, other)) ? ['↑'] : []),
      ...(row.values.some(
        (other) => other.column < value.column && !other.isName && isSame(value, other),
      )
        ? ['←']
        : []),
    ]
    for (const mark of marks) used.add(mark)
    return [oneLine(value.text) || '(empty)', ...marks].join(' ')
  }
  let group: string | undefined
  const lines = rows.flatMap((row, i) => {
    const cells = shown.map(({ column }) =>
      row.values
        .filter((one) => one.column === column && isKept(one))
        .map((value) => cellOf(value, row, rows[i - 1]))
        .join(' / '),
    )
    const picture = pictureOf(row)
    const isNew = row.group !== group
    const head = isNew ? [row.group ? `[${oneLine(row.group)}]` : '[no group]'] : []
    group = row.group
    const name = [
      oneLine(named(row.row)) || '(no name)',
      ...(row.startsOn === undefined ? [] : [`(begins on page ${row.startsOn})`]),
      ...(row.goesOnTo === undefined ? [] : [`(goes on on page ${row.goesOnTo})`]),
    ].join(' ')
    return [...head, [name, ...cells, ...(picture ? [picture] : [])].join(' | ')]
  })
  const doubts = doubtsIn(table)
  return [
    `Page ${page}, ${kind} ${number}${pagesOf(table)}${title ? `: ${oneLine(title)}` : ''}`,
    ...(kind === 'list'
      ? []
      : [
          ['Row', ...shown.map(({ heading, column }) => named(heading) || `column ${column}`)]
            .map(oneLine)
            .join(' | '),
        ]),
    ...lines,
    ...(used.has('↑') ? ['↑ is the same merged cell as in the row above.'] : []),
    ...(used.has('←') ? ['← is the same merged cell as in a column before.'] : []),
    ...(doubts.length
      ? ['? is not sure:', ...doubts.map(({ places, note }) => `- ${places}: ${once.short(note)}`)]
      : []),
    ...notes
      .map(oneLine)
      .filter((text) => !doubts.some(({ note }) => note === text))
      .map((note) => once.short(note)),
  ].join('\n')
}
