import { type Line, type Token, textOf, type Word } from './lines.ts'
import { headingOf, isName, rowsOf } from './table.ts'

/** The cells beside one name of a page, by their headings. */
interface Named {
  readonly label: readonly Token[]
  readonly cells: Map<string, Token[]>
  /** Every cell has a heading of its own. */
  sure: boolean
}

interface Cell {
  readonly name: string
  readonly heading: string
}

interface Grid {
  readonly rows: ReadonlyMap<string, Named>
  readonly headings: ReadonlySet<string>
  readonly cellOf: ReadonlyMap<Token, Cell>
}

/** Longer cells are running text in columns, and wider rows are no table that a person reads. */
const mostWords = 5
const mostCells = 60

/** The tables of a page, as far as each value has one name at the left and one heading above it. */
function gridOf(lines: readonly Line[], tokens: readonly Token[]): Grid {
  const own = new Map<Word, Token>()
  for (const token of tokens) {
    const word = token.line.words[token.at]
    if (word) own.set(word, token)
  }
  const named = new Map<string, Named>()
  const headings = new Set<string>()
  const cellOf = new Map<Token, Cell>()
  const rows = rowsOf(lines)
  for (const [at, { cells }] of rows.entries()) {
    const [first] = cells
    if (!first || !isName(first) || cells.length > mostCells || first.words.length > mostWords)
      continue
    const name = textOf(first.words)
    const before = named.get(name)
    if (before) before.sure = false
    const label = first.words.flatMap((word) => own.get(word) ?? [])
    const row: Named = before ?? { label, cells: new Map(), sure: true }
    named.set(name, row)
    for (const cell of cells.slice(1)) {
      const heading = headingOf(cell, at, rows)?.text
      if (!heading || cell.words.length > mostWords || row.cells.has(heading)) {
        row.sure = false
        continue
      }
      headings.add(heading)
      const words = cell.words.flatMap((word) => own.get(word) ?? [])
      row.cells.set(heading, words)
      for (const token of words) cellOf.set(token, { name, heading })
    }
  }
  return { rows: named, headings, cellOf }
}

export interface Mate {
  /** The same word in the same cell of the other file. */
  readonly token?: Token | undefined
  /** The name of the cell. The word is not in this cell of the other file, which was read well. */
  readonly changed?: string
  /** The name of a row that only this file has. */
  readonly label?: readonly Token[]
}

type PagesOf = ReadonlyMap<number, readonly Line[]>

/** Finds the words of tables in the other file by the name of the row and the heading. */
export function matesOf(
  [a, oldPages]: readonly [readonly Token[], PagesOf],
  [b, newPages]: readonly [readonly Token[], PagesOf],
  other: Record<'old' | 'new', ReadonlyMap<number, number>>,
) {
  const reader = (tokens: readonly Token[], pages: PagesOf) => {
    const on = Map.groupBy(tokens, ({ page }) => page)
    const grids = new Map<number, Grid>()
    return (page: number) => {
      const grid = grids.get(page) ?? gridOf(pages.get(page) ?? [], on.get(page) ?? [])
      grids.set(page, grid)
      return grid
    }
  }
  /** The names of rows with values that the other page does not have. */
  const lonely = new Map<Grid, number>()
  const lonelyIn = (grid: Grid, there: Grid) => {
    const known = lonely.get(grid)
    if (known !== undefined) return known
    const rows = [...grid.rows].filter(([name, { cells }]) => cells.size && !there.rows.has(name))
    lonely.set(grid, rows.length)
    return rows.length
  }
  const read = { old: reader(a, oldPages), new: reader(b, newPages) }
  return (token: Token, side: 'old' | 'new'): Mate => {
    const page = other[side].get(token.page)
    const here = read[side](token.page)
    const cell = here.cellOf.get(token)
    const own = here.rows.get(cell?.name ?? '')
    if (!cell || !own?.sure || page === undefined) return {}
    const there = read[side === 'old' ? 'new' : 'old'](page)
    const row = there.rows.get(cell.name)
    if (!there.headings.has(cell.heading)) return {}
    // A new row. When the other page has a row of its own too, one of them can have a new name.
    if (!row) return lonelyIn(there, here) ? {} : { changed: cell.name, label: own.label }
    if (!row.sure) return {}
    const nth = (own.cells.get(cell.heading) ?? [])
      .filter(({ text }) => text === token.text)
      .indexOf(token)
    const found = (row.cells.get(cell.heading) ?? []).filter(({ text }) => text === token.text)[nth]
    if (found) return { token: found }
    // The value can stand in the next cell now, or two cells are one because they are near.
    const words = (one: Named) => [...one.cells.values()].flat().map(({ text }) => text)
    if (words(own).sort().join(' ') === words(row).sort().join(' ')) return {}
    return { changed: `${cell.name}\n${cell.heading}` }
  }
}
