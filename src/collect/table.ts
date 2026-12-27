import { cell } from '../blocks/results/table-file.ts'
import type { Line } from './types.ts'

/** Where the files of a line are, in the folder of the result. */
export interface Saved {
  readonly spectra?: string
  readonly spectraSha256?: string
  readonly citation: string
  readonly citationSha256: string
  readonly pictureSha256?: string
  readonly picture?: string
}

const columns = [
  'file',
  'name',
  'item',
  'state',
  'value',
  'unit',
  'min',
  'max',
  'within',
  'text',
  'unit in file',
  'page',
  'row',
  'heading',
  'question',
  'notes',
  'citation',
  'picture',
  'source sha256',
  'citation sha256',
  'picture sha256',
] as const

/** A number with a sign, which can have a unit without digits behind it, such as "-3.5 dBm". */
const signed = /^[-+][\d.,]*\d(?:e[-+]?\d+)?(?: ?[\p{L}%°/]+)?$/iu

/** Spreadsheets run a text that starts like a formula, and it can come from any file. */
const plain = (value: number | string | undefined) =>
  typeof value === 'string' && /^[=+\-@\t\r]/u.test(value) && !signed.test(value)
    ? `'${value}`
    : value

export const csvLines = (rows: readonly (readonly (number | string | undefined)[])[]) =>
  rows.map((row) => `${row.map((value) => cell(plain(value))).join(',')}\r\n`).join('')

export const tableHead = csvLines([columns])

export const tableLines = (
  lines: readonly (Line & { readonly saved?: Saved })[],
  source?: string,
) =>
  csvLines(
    lines.map((line) => [
      line.file,
      line.name,
      line.item,
      line.state,
      line.value,
      line.unit,
      line.min,
      line.max,
      line.within,
      line.text,
      line.fileUnit,
      line.page,
      line.row,
      line.heading,
      line.question,
      line.notes.join(' '),
      line.saved?.citation,
      line.saved?.picture,
      source,
      line.saved?.citationSha256,
      line.saved?.pictureSha256,
    ]),
  )

/** The table as text that a spreadsheet opens. */
export const csvOf = (lines: readonly Line[]) => tableHead + tableLines(lines)
