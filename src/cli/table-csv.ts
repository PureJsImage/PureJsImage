import { quoted } from '../cite/choose.ts'
import type { PageTable, TableRow, TableValue } from '../cite/table-types.ts'
import { pagesOf } from '../cite/value.ts'
import { csvLines } from '../collect/table.ts'
import { invalidInput } from '../errors.ts'
import { NotesOnce } from './notes-once.ts'
import {
  allValues,
  headingOf,
  mostPlaces,
  type Noted,
  named,
  notesOf,
  oneLine,
} from './table-text.ts'

/** Headings of one CSV file. A spreadsheet stops at 16,384 columns. */
const mostHeadings = 1000

/** What a line of the CSV is about. */
interface CsvLine {
  readonly file: string
  readonly table?: PageTable
  readonly number?: number
  readonly row?: TableRow
  readonly cells: ReadonlyMap<string, string | number>
  readonly unit?: string
  readonly sure: boolean
  readonly notes: readonly Noted[]
  readonly picture?: string | undefined
}

/** Names of columns that no heading of a table can take. */
const own = [
  'file',
  'page',
  'table',
  'title',
  'group',
  'row',
  'unit of numbers',
  'sure',
  'notes',
  'picture',
]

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

/** One row from its values above and below a page break. */
function bothParts(row: TableRow, rest: TableRow): TableRow {
  const left = new Set(rest.values.filter(({ text }) => text))
  const values = row.values.map((value) => {
    const more = [...left].find(
      ({ heading, column }) => named(heading) === named(value.heading) && column === value.column,
    )
    if (!more) return value
    left.delete(more)
    if (!value.text) return more
    // A text that goes on. Two numbers are none.
    const { number: _, unit: __, ...both } = value
    return {
      ...both,
      text: `${value.text} ${more.text}`,
      sure: value.sure && more.sure,
      notes: [...value.notes, ...more.notes],
    }
  })
  return { ...row, values: [...values, ...left] }
}

/** Lines of all files under one set of headings. */
export class CsvTable {
  readonly #lines: CsvLine[] = []
  readonly #names = new Set<string>()
  readonly #headings = new Set<string>()
  /** All headings from the left. A row can lack some of them. */
  readonly #inOrder = new Set<string>()
  /** Pages whose headings stand on an earlier page. */
  readonly #later: {
    readonly file: string
    readonly number: number
    readonly from: number
    readonly pages: number[]
  }[] = []

  /** A line about a whole file, or about what is missing from it. */
  note(file: string, note: string) {
    this.#lines.push({ file, cells: new Map(), sure: false, notes: [{ note: oneLine(note) }] })
  }

  /** All tables of a file. The parts of a table on several pages are one table. */
  add(
    file: string,
    tables: readonly PageTable[],
    pictureOf: (row: TableRow) => string | undefined,
  ) {
    let number = 0
    for (const [i, table] of tables.entries()) {
      const last = tables[i - 1]
      const goesOn = table.goesOnFrom !== undefined && table.goesOnFrom === last?.page
      if (!goesOn) number++
      if (table.headingsOn !== undefined) {
        const from = table.headingsOn
        const same = this.#later.find(
          (one) => one.file === file && one.number === number && one.from === from,
        )
        if (same) same.pages.push(table.page)
        else this.#later.push({ file, number, from, pages: [table.page] })
      }
      for (const value of table.rows
        .flatMap(({ values }) => values)
        .toSorted((a, b) => a.column - b.column))
        this.#inOrder.add(headingOf(value))
      for (const [r, row] of table.rows.entries()) {
        // This one stands in the line of its first part.
        if (goesOn && !r && row.startsOn === last?.page && last?.rows.at(-1)?.goesOnTo) continue
        const next = tables[i + 1]
        const rest = r === table.rows.length - 1 && row.goesOnTo === next?.page && next?.rows[0]
        const isBoth = rest && rest.startsOn === table.page
        const pictures = [pictureOf(row), isBoth ? pictureOf(rest) : undefined]
        this.#add(
          file,
          table,
          number,
          isBoth ? bothParts(row, rest) : row,
          pictures.filter(Boolean).join(' ') || undefined,
        )
      }
    }
  }

  #add(file: string, table: PageTable, number: number, row: TableRow, picture: string | undefined) {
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
    const free = (heading: string) => {
      let name = heading
      for (let i = 2; cells.has(name) || own.includes(name); i++) name = `${heading} (${i})`
      return name
    }
    const { nameHeadings = [] } = table
    const isNamed = nameHeadings.length > 0 && nameHeadings.length === row.row.length
    if (isNamed)
      for (const [i, text] of row.row.entries()) {
        const name = free(oneLine(nameHeadings[i] ?? ''))
        this.#names.add(name)
        cells.set(name, oneLine(text))
      }
    for (const value of row.values) {
      const heading = table.kind === 'list' ? 'value' : headingOf(value)
      // The names stand in their own columns.
      if (isNamed && nameHeadings.includes(heading) && (value.isName || !value.text)) continue
      const name = free(heading)
      this.#headings.add(name)
      const { number, text } = value
      const isNumber = number !== undefined && plain.includes(value)
      cells.set(name, isNumber ? asPrinted(number, text) : oneLine(text))
    }
    if (this.#headings.size + this.#names.size > mostHeadings)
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
    const known = new Set(table.notes)
    this.#lines.push({
      file,
      table,
      number,
      ...(isNamed ? { row: { ...row, row: [] } } : { row }),
      cells,
      ...(most === undefined || isMixed ? {} : { unit: most }),
      sure: row.values.every(({ sure }) => sure),
      notes: [
        ...notesOf(row.values, headingOf).filter(({ note }) => !known.has(note)),
        ...[
          ...merged,
          ...(isMixed ? ['The numbers of this line have several units. See the headings.'] : []),
          ...(without.length && !isMixed
            ? [
                `The file gives no unit for ${without.map((one) => quoted(headingOf(one))).join(', ')}.`,
              ]
            : []),
          ...table.notes,
        ].map((note) => ({ note: oneLine(note) })),
      ],
      picture,
    })
  }

  /** `isMany` says that the lines can be of several files. */
  text(isMany: boolean, hasPictures: boolean) {
    const lines = this.#lines
    const once = new NotesOnce()
    for (const { notes } of lines) once.add(notes.map(({ note }) => note))
    const written = lines.map(({ notes }) =>
      [
        ...new Set(
          notes.map(({ places, note }) => {
            const short = once.short(note)
            // The number alone says that it holds for the whole line.
            return places && (short === note || places !== allValues)
              ? `${places}: ${short}`
              : short
          }),
        ),
      ].join(' '),
    )
    const names = [...this.#names]
    const headings = [...new Set([...this.#inOrder, ...this.#headings])].filter(
      (heading) => this.#headings.has(heading) && !this.#names.has(heading),
    )
    type Cell = string | number | undefined
    type Column = readonly [string, (line: CsvLine, i: number) => Cell]
    const isUsed = ([, cellOf]: Column) => lines.some((line, i) => (cellOf(line, i) ?? '') !== '')
    const columns: readonly Column[] = [
      ...(isMany ? [['file', ({ file }) => file] satisfies Column] : []),
      ['page', ({ table }) => table?.page],
      // One table for each file needs no number.
      ...(lines.some(({ number }) => (number ?? 0) > 1)
        ? [['table', ({ number }) => number] satisfies Column]
        : []),
      ...[
        ['title', ({ table }) => table?.title && oneLine(table.title)] satisfies Column,
        ['group', ({ row }) => row?.group && oneLine(row.group)] satisfies Column,
        ['row', ({ row }) => row && oneLine(named(row.row))] satisfies Column,
      ].filter(isUsed),
      ...[...names, ...headings].map(
        (heading): Column => [heading, ({ cells }) => cells.get(heading)],
      ),
      ...[['unit of numbers', ({ unit }) => unit] satisfies Column].filter(isUsed),
      ['sure', ({ sure }) => (sure ? 'yes' : 'no')],
      ['notes', (_, i) => written[i]],
      ...(hasPictures ? [['picture', ({ picture }) => picture] satisfies Column] : []),
    ]
    const hasNumbers = columns.some(([heading]) => heading === 'table')
    const later = this.#later.map(({ file, number, from, pages }) => ({
      file,
      note: `The headings${hasNumbers ? ` of table ${number}` : ''} on ${pagesOf(pages)} are those of page ${from}.`,
    }))
    const last = [...later, ...once.lines().map((note) => ({ file: '', note }))]
    return csvLines([
      columns.map(([heading]) => heading),
      ...lines.map((line, i) => columns.map(([, cellOf]) => cellOf(line, i))),
      ...last.map(({ file, note }) =>
        columns.map(([heading]) => (heading === 'notes' ? note : heading === 'file' ? file : '')),
      ),
    ])
  }
}
