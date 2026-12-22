import type { TableOutput } from '../../programs/types.ts'
import type { Table } from '../table.ts'

/** Values that are not there, such as the mean of an object without samples. */
const cell = (value: number | undefined) =>
  value === undefined || !Number.isFinite(value) ? '' : String(value)

/** One line for each row, with the names of the columns first. Other programs know this form. */
function csv({ columns, rowCount }: Table) {
  const lines = [columns.map(({ name }) => name).join(',')]
  for (let row = 0; row < rowCount; row++)
    lines.push(columns.map(({ values }) => cell(values[row])).join(','))
  return `${lines.join('\r\n')}\r\n`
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
