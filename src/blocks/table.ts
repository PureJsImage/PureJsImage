import { invalidInput } from '../errors.ts'
import type { CropOptions } from '../pipeline.ts'

export interface TableColumn {
  readonly name: string
  readonly values: Float64Array | Uint32Array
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
export class Table {
  readonly rowCount: number
  readonly columns: readonly TableColumn[]
  /** The image axes that `x` and `y` count along. */
  readonly axes: readonly [string, string]

  /** @internal */
  constructor(rowCount: number, columns: readonly TableColumn[], axes: readonly [string, string]) {
    this.rowCount = rowCount
    this.columns = columns
    this.axes = axes
  }

  column(name: string): TableColumn {
    const column = this.columns.find((item) => item.name === name)
    if (!column)
      throw invalidInput(
        `There is no column "${name}". Columns: ${this.columns.map((item) => item.name).join(', ')}.`,
      )
    return column
  }

  row(index: number): TableRow {
    if (!Number.isSafeInteger(index) || index < 0 || index >= this.rowCount)
      throw invalidInput(
        this.rowCount
          ? `Choose a row from 0 through ${this.rowCount - 1}.`
          : 'This table has no rows.',
      )
    const value = (name: string) => this.column(name).values[index] ?? Number.NaN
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

  /** The columns with their units, and every row. */
  toJSON() {
    return {
      axes: this.axes,
      columns: this.columns.map(({ name, unit }) => ({ name, ...(unit ? { unit } : {}) })),
      rows: this.rows(),
    }
  }
}
