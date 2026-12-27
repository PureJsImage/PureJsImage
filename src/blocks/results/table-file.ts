import type { TableOutput } from '../../programs/types.ts'
import type { Table } from '../table.ts'

/** A number with a sign, which can have a unit without digits behind it, such as "-3.5 dBm". */
const signed = /^[-+][\d.,]*\d(?:e[-+]?\d+)?(?: ?[\p{L}%°/]+)?$/iu

/** Spreadsheets run a text that starts like a formula, and it can come from any file. */
const plain = (text: string) =>
  /^[=+\-@\t\r]/u.test(text) && !signed.test(text) ? `'${text}` : text

/** Values that are not there, such as the mean of an object without samples, are empty. */
function cell(value: number | string | undefined) {
  if (typeof value === 'string') {
    const text = plain(value)
    return /[",\r\n]/u.test(text) ? `"${text.replaceAll('"', '""')}"` : text
  }
  return value === undefined || !Number.isFinite(value) ? '' : String(value)
}

/** Some lines of a table without its head. */
export const csvLines = (rows: readonly (readonly (number | string | undefined)[])[]) =>
  rows.map((row) => `${row.map(cell).join(',')}\r\n`).join('')

/** Columns of equal length, as numbers or text. */
interface Columns {
  readonly rowCount: number
  readonly columns: readonly {
    readonly name: string
    readonly values: Float64Array | Uint32Array | readonly string[]
  }[]
}

/** One line for each row, with the names of the columns first. Other programs know this form. */
export function csv({ columns, rowCount }: Columns) {
  const rows: (number | string | undefined)[][] = [columns.map(({ name }) => name)]
  for (let row = 0; row < rowCount; row++) rows.push(columns.map(({ values }) => values[row]))
  return csvLines(rows)
}

/** A table as a file. Its width and height are the numbers of columns and rows. */
export function tableFile(table: Table, format: TableOutput['format']) {
  const bytes = new TextEncoder().encode(format === 'csv' ? csv(table) : JSON.stringify(table))
  return {
    bytes,
    size: bytes.length,
    mimeType: format === 'csv' ? 'text/csv' : 'application/json',
    width: table.columns.length,
    height: table.rowCount,
  }
}
