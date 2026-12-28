import type { InspectionOptions } from '../inspect/types.ts'
import type { WordOptions } from '../pdf-pages/page-reader.ts'
import type { CropOptions } from '../pipeline.ts'

/** A cell of a table, with the names of its row and its column. */
export interface TableValue {
  /** The words of the cell. Empty when it has none. */
  readonly text: string
  /** The names of the row, from the group to the row itself. */
  readonly row: readonly string[]
  /** The headings, from the wide one down. */
  readonly heading: readonly string[]
  /** Its place in `columns`, from 1. Two columns of a table can have the same heading. */
  readonly column: number
  /** Pixels of the page at the `size` of the table, as `cite` and `view` take them. */
  readonly region: Readonly<CropOptions>
  /** The text as a number. Left out when it is none, or when it can mean two numbers. */
  readonly number?: number
  /** As the cell or its heading writes it. */
  readonly unit?: string
  /** False when a name, the text or the number can be wrong. `notes` says why. */
  readonly sure: boolean
  readonly notes: readonly string[]
  /** All rows that a merged cell goes over. The same cell stands in each of them. */
  readonly rows?: readonly (readonly string[])[]
  /** All columns that a merged cell goes over. */
  readonly headings?: readonly (readonly string[])[]
  /** The cell is a part of the name of its row, so it is in `row` of the other values too. */
  readonly isName?: true
}

export interface TableRow {
  /** The names of the row, from the group to the row itself. Several rows can have the same. */
  readonly row: readonly string[]
  /** The line above some rows that names all of them. */
  readonly group?: string
  /** From the left. A cell that is empty stays in the list. */
  readonly values: readonly TableValue[]
  /** The page on which this row begins, when these are the values below the page break. */
  readonly startsOn?: number
  /** The page with more values of this row. Its row there has the same names. */
  readonly goesOnTo?: number
}

export interface PageTable {
  readonly page: number
  /** The page in pixels. Every `region` counts in them. */
  readonly size: { readonly width: number; readonly height: number }
  readonly region: Readonly<CropOptions>
  readonly title?: string
  /** The page with the part before, when the table goes on from there. */
  readonly goesOnFrom?: number
  /** The page that prints the headings, when this one does not. */
  readonly headingsOn?: number
  /** A `list` has a name and a value in each line, such as "Model: NX-200", and no headings. */
  readonly kind: 'table' | 'list'
  /** The headings of the columns from the left. A column without a heading has no names. */
  readonly columns: readonly (readonly string[])[]
  /** The headings over the names in `row`, one for each. Left out when a name has none. */
  readonly nameHeadings?: readonly string[]
  readonly rows: readonly TableRow[]
  readonly notes: readonly string[]
}

export interface TablesAnswer {
  readonly tables: readonly PageTable[]
  /** Pages that have words, and no table was found on them. */
  readonly pagesWithoutTables: readonly number[]
  /** Pages that have no stored words. A table can be in their picture. */
  readonly pagesWithoutWords: readonly number[]
  /** Pages whose words could not be read, for example because of a limit. `notes` says why. */
  readonly pagesNotRead: readonly number[]
  /** What was left out, and what can be missing. */
  readonly notes: readonly string[]
}

/** Which tables to read. */
export interface TableChoice {
  /** One page, from 1. All pages are read without it. */
  readonly page?: number
  /** Keep the rows with this name, by the rules of `cite`: one name, or names from the group down. */
  readonly row?: string | readonly string[]
  /** Keep the columns with this heading: one name, or names from the wide heading down. */
  readonly heading?: string | readonly string[]
  /** Cells to read at most, 20,000 by default. A note says when a file has more. */
  readonly maxCells?: number
}

export interface TablesOptions
  extends TableChoice,
    WordOptions,
    Pick<InspectionOptions, 'name' | 'limits' | 'signal'> {}
