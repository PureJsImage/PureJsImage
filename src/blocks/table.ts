import { invalidInput } from '../errors.ts'
import type { CropOptions } from '../pipeline.ts'
import type { Change, Program, ResultFacts } from '../programs/types.ts'
import { csv, tableValue } from './results/table-file.ts'

export interface TableColumn {
  readonly name: string
  readonly values: Float64Array | Uint32Array
  /** Original whole numbers. Zero means use the numeric column. */
  readonly integers?: BigUint64Array | BigInt64Array
  readonly unit?: string
}

/** One row by column name. `x`, `y`, `width` and `height` are ready for `region()`. */
export interface TableRow extends CropOptions {
  readonly [column: string]: number
}

/**
 * Named columns with units. Every row has the rectangle it describes in `x`, `y`, `width` and
 * `height`, counted in whole pixels from the top left of the source image at full resolution.
 */
export class Table implements ResultFacts {
  readonly rowCount: number
  readonly columns: readonly TableColumn[]
  /** The image axes that `x` and `y` count along. */
  readonly axes: readonly [string, string]
  /** The program with every number that was found. */
  readonly program: Program
  /** False for estimates and when a numeric column has lost digits. */
  readonly exact: boolean
  /** Plain text for a person or an agent. */
  readonly report: string
  readonly changes: readonly Change[]

  /** @internal The chain adds the facts. */
  constructor(
    rowCount: number,
    columns: readonly TableColumn[],
    axes: readonly [string, string],
    facts: ResultFacts = {
      program: { version: 1, steps: [] },
      exact: true,
      report: '',
      changes: [],
    },
  ) {
    this.rowCount = rowCount
    this.columns = columns
    this.axes = axes
    this.program = facts.program
    this.exact = facts.exact
    this.report = facts.report
    this.changes = facts.changes
  }

  /** The values of one column. Its unit is in `columns`. */
  column(name: string): Float64Array | Uint32Array {
    const column = this.columns.find((item) => item.name === name)
    if (!column)
      throw invalidInput(
        `There is no column "${name}". Columns: ${this.columns.map((item) => item.name).join(', ')}.`,
      )
    return column.values
  }

  row(index: number): TableRow {
    if (!Number.isSafeInteger(index) || index < 0 || index >= this.rowCount)
      throw invalidInput(
        this.rowCount
          ? `Choose a row from 0 through ${this.rowCount - 1}.`
          : 'This table has no rows.',
      )
    const value = (name: string) => this.column(name)[index] ?? Number.NaN
    return {
      ...Object.fromEntries(this.columns.map(({ name }) => [name, value(name)])),
      x: value('x'),
      y: value('y'),
      width: value('width'),
      height: value('height'),
    }
  }

  rows(): readonly TableRow[] {
    return Array.from({ length: this.rowCount }, (_, index) => this.row(index))
  }

  /** @internal A numeric column can be rounded even when the printed row is exact. */
  precisionNotes() {
    for (const { integers, values } of this.columns) {
      if (!integers) continue
      for (let i = 0; i < integers.length; i++) {
        const value = values[i] ?? NaN
        if (!Number.isFinite(value) || Math.abs(value) < 2 ** 52) continue
        const n = integers[i] ?? 0n
        if (!n || BigInt(value) !== n || String(value) !== String(n))
          return [
            'The numeric table calculates in float64. For all digits of large integers, use printedRow(), CSV or JSON.',
          ]
      }
    }
    return []
  }

  /** As in JSON and CSV, whole numbers outside the safe range are decimal strings. */
  printedRow(index: number): Readonly<Record<string, string | number>> {
    if (!Number.isSafeInteger(index) || index < 0 || index >= this.rowCount)
      throw invalidInput('Choose a row inside the table.')
    return Object.fromEntries(
      this.columns.map((column) => [column.name, tableValue(column, index)]),
    )
  }

  /** One line for each row, with the names of the columns first. */
  toCSV(): string {
    return csv(this)
  }

  /** The columns with their units, and every row. */
  toJSON() {
    return {
      exact: this.exact,
      axes: this.axes,
      columns: this.columns.map(({ name, unit }) => ({ name, ...(unit ? { unit } : {}) })),
      rows: Array.from({ length: this.rowCount }, (_, i) => this.printedRow(i)),
    }
  }
}
