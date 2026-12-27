import { invalidInput } from '../../errors.ts'
import type { SkippedInput } from '../../inspect/collection.ts'
import type { Program } from '../../programs/types.ts'
import { csv, tableValue } from '../results/table-file.ts'
import { count } from '../shared/words.ts'
import type { Table } from '../table.ts'

export interface ManyColumn {
  readonly name: string
  /** `file` holds names. Every other column holds numbers, and `NaN` where a file has none. */
  readonly values: Float64Array | Uint32Array | readonly string[]
  readonly text?: ReadonlyMap<number, string>
  readonly unit?: string
}

/** Where a result comes from. */
interface Place {
  readonly file: string
  /** Position on the axis of `each`. */
  readonly position?: number
}

/** A file, or a position of it, that gave rows. */
export interface ManyResult extends Place {
  readonly rowCount: number
  /** The steps with every automatic number that was found here. */
  readonly program: Program
  /** False when a smaller level or a resized image was measured. */
  readonly exact: boolean
  readonly report: string
}

/** A file, or a position of it, that gave no rows because something went wrong. */
export interface ManyFailure extends Place {
  readonly code: string
  readonly message: string
  /** A program that would run, when the file holds several images. */
  readonly suggested?: Program
}

/** A file in a folder that was left out. `no-image` is for notes, scripts and other files. */
export interface ManySkipped {
  readonly file: string
  readonly reason: 'no-image' | Exclude<SkippedInput['reason'], 'unreadable'>
}

/** Rows of one result, before they are joined. */
export interface Part extends ManyResult {
  readonly table: Table
}

/** The columns of all tables, in the order in which they appear. */
function join(parts: readonly Part[], rowCount: number, named: boolean, each: string | undefined) {
  const files: string[] = []
  const positions = new Uint32Array(each === undefined ? 0 : rowCount)
  const numbers = new Map<
    string,
    ManyColumn & { text?: Map<number, string>; readonly values: Float64Array | Uint32Array }
  >()
  let start = 0
  for (const { file, position = 0, table } of parts) {
    const end = start + table.rowCount
    if (named) for (let row = start; row < end; row++) files.push(file)
    if (each !== undefined) positions.fill(position, start, end)
    for (const { name, unit, values, integers } of table.columns) {
      let column = numbers.get(name)
      if (!column) {
        const whole = parts.every(
          ({ table }) =>
            table.columns.find((other) => other.name === name)?.values instanceof Uint32Array,
        )
        const values = whole
          ? new Uint32Array(rowCount)
          : new Float64Array(rowCount).fill(Number.NaN)
        column = { name, values, ...(unit ? { unit } : {}) }
        numbers.set(name, column)
      }
      column.values.set(values, start)
      if (integers)
        for (let i = 0; i < values.length; i++) {
          const value = tableValue({ name, values, integers }, i)
          if (typeof value === 'string') {
            column.text ??= new Map()
            column.text.set(start + i, value)
          }
        }
    }
    start = end
  }
  return [
    ...(named ? [{ name: 'file', values: files }] : []),
    ...(each === undefined
      ? []
      : [{ name: numbers.has(each) ? `${each} position` : each, values: positions }]),
    ...numbers.values(),
  ]
}

const placeOf = ({ file, position }: Place, each = 'position') =>
  position === undefined ? file : `${file}, ${each} ${position}`

/** One line for each kind of failure, with the first files that have it. */
function failureLines(failed: readonly ManyFailure[], each: string | undefined) {
  const kinds = Map.groupBy(failed, ({ code, message }) => `${code}. ${message.split('\n')[0]}`)
  return Array.from(kinds, ([reason, places]) => {
    const names = firstNames(places.map((place) => placeOf(place, each)))
    return places.length === 1
      ? `FAILED ${names}: ${reason}`
      : `FAILED ${count(places.length)} times: ${reason} These are ${names}.`
  })
}

/** The names of the first files in a list. */
function firstNames(names: readonly string[]) {
  const more = names.length - 3
  return `${names.slice(0, 3).join('; ')}${more > 0 ? `, and ${count(more)} more` : ''}`
}

interface Run {
  readonly failed: readonly ManyFailure[]
  readonly skipped: readonly ManySkipped[]
  /** How many files were measured or failed. */
  readonly files: number
  readonly named: boolean
  readonly each?: string | undefined
}

function reportOf(parts: readonly Part[], { failed, skipped, files, each }: Run, rowCount: number) {
  const warnings = parts.flatMap((part) => {
    const text = part.report
      .split('\n')
      .find((line) => line.startsWith('CHECK ') || line.includes('calculates in float64'))
    return text ? [{ place: placeOf(part, each), text: text.replace(/^CHECK /u, '') }] : []
  })
  const [first] = warnings
  const empty = parts.filter((part) => !part.rowCount).length
  const what = each === undefined ? 'file' : 'position'
  return [
    `${count(files)} file${files === 1 ? '' : 's'}${each === undefined ? '' : `, each position of ${each}`}: ${count(parts.length)} read, ${count(failed.length)} failed. ${count(rowCount)} rows.`,
    ...(empty ? [`${count(empty)} ${what}${empty === 1 ? '' : 's'} gave no rows.`] : []),
    ...failureLines(failed, each),
    ...(skipped.length
      ? [
          `${count(skipped.length)} other file${skipped.length === 1 ? ' was' : 's were'} skipped: ${firstNames(skipped.map(({ file, reason }) => (reason === 'no-image' ? file : `${file} (${reason})`)))}.`,
        ]
      : []),
    ...(first
      ? [
          `CHECK ${count(warnings.length)} of ${count(parts.length)} ${what}s have a warning. The first, for ${first.place}: ${first.text}`,
        ]
      : []),
  ].join('\n')
}

/** One table from many files, or from every position of an axis, and the files that failed. */
export class ManyTable {
  readonly rowCount: number
  /** `file` comes first, then the axis of `each`, then the numbers. */
  readonly columns: readonly ManyColumn[]
  /** What gave rows, in the order of the table. */
  readonly results: readonly ManyResult[]
  readonly failed: readonly ManyFailure[]
  /** Files of a folder that are no images. A file that was named by hand is never here. */
  readonly skipped: readonly ManySkipped[]
  /** False when a smaller level or a resized image was measured somewhere. */
  readonly exact: boolean
  /** Plain text for a person or an agent. */
  readonly report: string

  /** @internal */
  constructor(parts: readonly Part[], run: Run) {
    this.rowCount = parts.reduce((sum, { table }) => sum + table.rowCount, 0)
    this.columns = join(parts, this.rowCount, run.named, run.each)
    this.results = parts.map(({ table: _table, ...result }) => result)
    this.failed = run.failed
    this.skipped = run.skipped
    this.exact = parts.every(({ exact }) => exact)
    this.report = reportOf(parts, run, this.rowCount)
  }

  /** The values of one column: names for `file`, numbers for every other one. */
  column(name: 'file'): readonly string[]
  column(name: string): Float64Array | Uint32Array
  column(name: string) {
    const column = this.columns.find((item) => item.name === name)
    if (!column)
      throw invalidInput(
        `There is no column "${name}". Columns: ${this.columns.map((item) => item.name).join(', ')}.`,
      )
    return column.values
  }

  /** Rows by column name, all of them or the first ones. */
  rows(limit = this.rowCount): readonly Readonly<Record<string, number | string>>[] {
    return Array.from({ length: Math.min(limit, this.rowCount) }, (_, row) =>
      Object.fromEntries(this.columns.map((column) => [column.name, tableValue(column, row)])),
    )
  }

  /** One line for each row, with the names of the columns first. */
  toCSV(): string {
    return csv(this)
  }

  /** The columns with their units, every row, and what failed. */
  toJSON() {
    return {
      exact: this.exact,
      columns: this.columns.map(({ name, unit }) => ({ name, ...(unit ? { unit } : {}) })),
      rows: this.rows(),
      failed: this.failed,
      skipped: this.skipped,
    }
  }
}
