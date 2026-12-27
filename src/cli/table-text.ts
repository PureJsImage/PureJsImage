import { quoted } from '../cite/choose.ts'
import type { PageTable, TableRow, TableValue } from '../cite/table-types.ts'
import { csvLines } from '../collect/table.ts'
import { invalidInput } from '../errors.ts'

/** Places that a note names before it only counts them. */
const mostPlaces = 4
/** Headings of one CSV file. A spreadsheet stops at 16,384 columns. */
const mostHeadings = 1000

const named = (names: readonly string[]) => names.join(' > ')
/** One line for a cell, whatever its text has. */
const oneLine = (text: string) => text.replace(/[\s\p{Cc}]+/gu, ' ').trim()
const headingOf = ({ heading, column }: TableValue) =>
  heading.length ? oneLine(named(heading)) : `column ${column}`

/** The notes of some values, each one once, with the places that have it. */
function notesOf(
  values: readonly TableValue[],
  placeOf: (value: TableValue) => string,
): readonly string[] {
  const places = new Map<string, Set<string>>()
  for (const value of values)
    for (const note of value.notes) {
      const known = places.get(note)
      if (known) known.add(placeOf(value))
      else places.set(note, new Set([placeOf(value)]))
    }
  const all = new Set(values.map(placeOf)).size
  return [...places].map(([note, own]) => {
    if (own.size === all && all > 1) return `All values: ${note}`
    const shown = [...own].slice(0, mostPlaces).join('; ')
    return `${shown}${own.size > mostPlaces ? ` and ${own.size - mostPlaces} more` : ''}: ${note}`
  })
}

/** Whether a value is the same merged cell as another one. */
const isSame = (value: TableValue, other: TableValue | undefined) =>
  !!other &&
  !!(value.rows ?? value.headings) &&
  value.text === other.text &&
  value.region.x === other.region.x &&
  value.region.y === other.region.y

/** A table for people and models: a line for each row, with all names of the row. */
export function tableText(
  { page, title, kind, columns, rows, notes }: PageTable,
  number: number,
  pictureOf: (row: TableRow) => string | undefined,
): string {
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
    const head = row.group !== group && row.group ? [`[${oneLine(row.group)}]`] : []
    group = row.group
    return [
      ...head,
      [oneLine(named(row.row)) || '(no name)', ...cells, ...(picture ? [picture] : [])].join(' | '),
    ]
  })
  const values = rows.flatMap((row) => row.values.map((value) => ({ value, row })))
  const rowOf = new Map(values.map(({ value, row }) => [value, row]))
  const doubts = notesOf(
    values.flatMap(({ value }) => (value.sure || value.isName ? [] : [value])),
    (value) =>
      [oneLine(named(rowOf.get(value)?.row ?? [])), ...(kind === 'list' ? [] : [headingOf(value)])]
        .filter(Boolean)
        .join(', '),
  )
  return [
    `Page ${page}, ${kind} ${number}${title ? `: ${oneLine(title)}` : ''}`,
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
    ...(doubts.length ? ['? is not sure:', ...doubts.map((note) => `- ${oneLine(note)}`)] : []),
    ...notes.filter((note) => !doubts.some((doubt) => doubt.endsWith(note))).map(oneLine),
  ].join('\n')
}

/** What a line of the CSV is about. */
interface CsvLine {
  readonly file: string
  readonly table?: PageTable
  readonly number?: number
  readonly row?: TableRow
  readonly cells: ReadonlyMap<string, string | number>
  readonly unit?: string
  readonly sure: boolean
  readonly notes: readonly string[]
  readonly picture?: string | undefined
}

const before = ['file', 'page', 'table', 'title', 'group', 'row'] as const
const after = ['unit of numbers', 'sure', 'notes'] as const

/** The number with the zeros that the file prints, because 7.70 says more than 7.7. */
function asPrinted(number: number, text: string) {
  const printed = /\d(?:[\d.,\s]*\d)?/u.exec(text)?.[0] ?? ''
  const decimals = /[.,](\d{1,20})$/u.exec(printed)?.[1] ?? ''
  const same = number.toFixed(decimals.length)
  const digits = (of: string) => of.replace(/\D/gu, '')
  return Number(same) === number && digits(same) === digits(printed) ? same : number
}

/** The unit that most numbers of a row have. */
function unitIn(values: readonly TableValue[]) {
  const counts = new Map<string, number>()
  for (const { unit, number } of values)
    if (unit !== undefined && number !== undefined) counts.set(unit, (counts.get(unit) ?? 0) + 1)
  return [...counts].reduce<readonly [string | undefined, number]>(
    (best, one) => (one[1] > best[1] ? one : best),
    [undefined, 0],
  )[0]
}

/** Lines of all files under one set of headings. */
export class CsvTable {
  readonly #lines: CsvLine[] = []
  readonly #headings = new Set<string>()

  /** A line about a whole file, or about what is missing from it. */
  note(file: string, note: string) {
    this.#lines.push({ file, cells: new Map(), sure: false, notes: [note] })
  }

  add(file: string, table: PageTable, number: number, row: TableRow, picture: string | undefined) {
    const values = row.values.filter(({ isName }) => !isName)
    const most = unitIn(values)
    const numbers = values.filter(({ number }) => number !== undefined)
    // A cell such as "0.5 W" beside milliwatts keeps its words. For "0.5" below "Limit (W)" the
    // heading names the unit, and then the numbers of this line have several.
    const isWords = ({ unit, text }: TableValue) =>
      unit !== undefined && unit !== most && text.includes(unit)
    const plain = numbers.filter((value) => !isWords(value))
    const isMixed = plain.some(({ unit }) => unit !== undefined && unit !== most)
    const without = most === undefined ? [] : plain.filter((value) => value.unit === undefined)
    const cells = new Map<string, string | number>()
    for (const value of row.values) {
      const heading = table.kind === 'list' ? 'value' : headingOf(value)
      let name = heading
      for (
        let i = 2;
        cells.has(name) || [...before, ...after, 'picture'].some((one) => one === name);
        i++
      )
        name = `${heading} (${i})`
      this.#headings.add(name)
      const { number, text } = value
      const isNumber = number !== undefined && plain.includes(value)
      cells.set(name, isNumber ? asPrinted(number, text) : oneLine(text))
    }
    if (this.#headings.size > mostHeadings)
      throw invalidInput(
        `These tables have more than ${mostHeadings} headings, which are too many columns for one CSV file. Choose rows with --row, or use --json.`,
      )
    const merged = values.flatMap(({ rows, ...value }) =>
      rows
        ? [
            `${headingOf(value)}: One cell for ${rows.length} rows, ${rows
              .slice(0, mostPlaces)
              .map((one) => quoted(named(one)))
              .join(', ')}${rows.length > mostPlaces ? ' and others' : ''}.`,
          ]
        : [],
    )
    this.#lines.push({
      file,
      table,
      number,
      row,
      cells,
      ...(most === undefined || isMixed ? {} : { unit: most }),
      sure: row.values.every(({ sure }) => sure),
      notes: [
        ...notesOf(row.values, headingOf),
        ...merged,
        ...(isMixed ? ['The numbers of this line have several units. See the headings.'] : []),
        ...(without.length && !isMixed
          ? [
              `The file gives no unit for ${without.map((one) => quoted(headingOf(one))).join(', ')}.`,
            ]
          : []),
        ...table.notes,
      ].map(oneLine),
      picture,
    })
  }

  text(hasPictures: boolean) {
    const headings = [...this.#headings]
    return csvLines([
      [...before, ...headings, ...after, ...(hasPictures ? ['picture'] : [])],
      ...this.#lines.map(({ file, table, number, row, cells, unit, sure, notes, picture }) => [
        file,
        table?.page,
        number,
        table?.title === undefined ? undefined : oneLine(table.title),
        row?.group === undefined ? undefined : oneLine(row.group),
        row && oneLine(named(row.row)),
        ...headings.map((heading) => cells.get(heading)),
        unit,
        sure ? 'yes' : 'no',
        [...new Set(notes)].join(' '),
        ...(hasPictures ? [picture] : []),
      ]),
    ])
  }
}
