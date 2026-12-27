import type { TableOutput } from '../../programs/types.ts'
import type { Table } from '../table.ts'

/** Values that are not there, such as the mean of an object without samples, are empty. */
export function cell(value: number | string | undefined) {
  if (typeof value === 'string')
    return /[",\r\n]/u.test(value) ? `"${value.replaceAll('"', '""')}"` : value
  return value === undefined || !Number.isFinite(value) ? '' : String(value)
}

/** Columns of equal length, as numbers or text. */
interface Columns {
  readonly rowCount: number
  readonly columns: readonly {
    readonly name: string
    readonly integers?: BigInt64Array | BigUint64Array
    readonly text?: ReadonlyMap<number, string>
    readonly values: Float64Array | Uint32Array | readonly string[]
  }[]
}

/** A decimal string keeps all the digits when a number would round in JSON. */
export function tableValue({ values, integers, text }: Columns['columns'][number], row: number) {
  const integer = integers?.[row]
  const value = values[row] ?? Number.NaN
  if (integer && !Number.isSafeInteger(value)) return String(integer)
  return text?.get(row) ?? value
}

/** One line for each row, with the names of the columns first. Other programs know this form. */
export function csv({ columns, rowCount }: Columns) {
  const lines = [columns.map(({ name }) => cell(name)).join(',')]
  for (let row = 0; row < rowCount; row++)
    lines.push(columns.map((column) => cell(tableValue(column, row))).join(','))
  return `${lines.join('\r\n')}\r\n`
}

/** A table as a file. Its width and height are the numbers of columns and rows. */
export function tableFile(table: Table, format: TableOutput['format'], exact = table.exact) {
  const bytes = new TextEncoder().encode(
    format === 'csv' ? csv(table) : JSON.stringify({ ...table.toJSON(), exact }),
  )
  return {
    bytes,
    size: bytes.length,
    mimeType: format === 'csv' ? 'text/csv' : 'application/json',
    width: table.columns.length,
    height: table.rowCount,
  }
}
