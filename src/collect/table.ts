import { csvLines } from '../blocks/results/table-file.ts'
import type { Line } from './types.ts'

/** Where the files of a line are, in the folder of the result. */
export interface Saved {
  readonly citation?: string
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
] as const

export const tableHead = csvLines([columns])

export const tableLines = (lines: readonly (Line & { readonly saved?: Saved })[]) =>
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
    ]),
  )

/** The table as text that a spreadsheet opens. */
export const csvOf = (lines: readonly Line[]) => tableHead + tableLines(lines)
