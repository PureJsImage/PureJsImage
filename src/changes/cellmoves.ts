import { type Line, type Phrase, type Token, textOf, type Word } from './lines.ts'
import { nearOf } from './near.ts'
import { besides, type Row, rowsOf } from './table.ts'

/** The same words of a table in both files. */
interface Moved {
  readonly old: readonly Token[]
  readonly new: readonly Token[]
}

interface Place {
  readonly row: Row
  readonly at: number
  readonly cell: Phrase
}

/** The cells of one page by their words, and the words of the text. */
interface Page {
  readonly rows: readonly Row[]
  readonly places: ReadonlyMap<Word, Place>
  readonly tokens: ReadonlyMap<Word, Token>
}

function pageOf(lines: readonly Line[], tokens: readonly Token[]): Page {
  const rows = rowsOf(lines)
  const places = new Map<Word, Place>()
  for (const [at, row] of rows.entries())
    for (const cell of row.cells) for (const word of cell.words) places.set(word, { row, at, cell })
  const own = new Map<Word, Token>()
  for (const token of tokens) {
    const word = token.line.words[token.at]
    if (word) own.set(word, token)
  }
  return { rows, places, tokens: own }
}

/** A longer cell is running text, which other words around it push to the side. */
const mostWords = 5
const mostRows = 60

/**
 * Finds the cells of tables whose words are the same while they stand below another heading or beside
 * another name. The order of the words does not show it when the cells between are empty.
 */
export function movedCells(
  a: readonly Token[],
  b: readonly Token[],
  partners: ReadonlyMap<Token, Token>,
  pages: ReadonlyMap<number, { readonly page: number }>,
  oldPages: ReadonlyMap<number, readonly Line[]>,
  newPages: ReadonlyMap<number, readonly Line[]>,
): Moved[] {
  const [olds, news] = [a, b].map((tokens) => Map.groupBy(tokens, ({ page }) => page))
  const moved: Moved[] = []
  for (const [page, { page: from }] of pages) {
    const [before, after] = [oldPages.get(from), newPages.get(page)]
    if (!before || !after) continue
    moved.push(
      ...onPage(
        pageOf(before, olds?.get(from) ?? []),
        pageOf(after, news?.get(page) ?? []),
        partners,
      ),
    )
  }
  return moved
}

function onPage(before: Page, after: Page, partners: ReadonlyMap<Token, Token>): Moved[] {
  const told = new Set<Phrase>()
  /** Cells of one row that have no partner in the order of the text. */
  const inRow = new Map<Word, Word>()
  const moved: Moved[] = []
  /** The same cell in the other file. */
  const partnerOf = ({ words }: Phrase, from: Page, to: Page): Place | undefined => {
    let place: Place | undefined
    for (const word of words) {
      const token = from.tokens.get(word)
      const other = token && partners.get(token)
      const own = other ? other.line.words[other.at] : inRow.get(word)
      const found = own && to.places.get(own)
      if (!found || (place && found.cell !== place.cell)) return
      place = found
    }
    return place?.cell.words.length === words.length ? place : undefined
  }
  for (const { cells } of after.rows) {
    const [label] = cells
    const row = cells.length > 1 && label && partnerOf(label, after, before)?.row
    if (!row) continue
    const free = (all: readonly Phrase[], page: Page) =>
      all.filter(({ words }) =>
        words.every((word) => {
          const token = page.tokens.get(word)
          return token && !partners.has(token)
        }),
      )
    const olds = Map.groupBy(free(row.cells, before), ({ words }) => textOf(words))
    for (const [text, [next, ...more]] of Map.groupBy(free(cells, after), (c) => textOf(c.words))) {
      const [old, ...others] = olds.get(text) ?? []
      if (!old || !next || more.length || others.length) continue
      for (const [i, word] of next.words.entries()) {
        const other = old.words[i]
        if (other) inRow.set(word, other).set(other, word)
      }
    }
  }
  /** The nearest cell above that has a partner, with its place in the other file. */
  const above = ({ at, cell }: Place, from: Page, to: Page) => {
    for (let k = at - 1; k >= Math.max(0, at - mostRows); k--)
      for (const other of from.rows[k]?.cells ?? []) {
        if (told.has(other) || besides(other.box, cell.box) <= 0) continue
        const partner = partnerOf(other, from, to)
        if (partner) return partner.cell
      }
    return
  }
  /** The name at the start of the row stands in another row of the other file. */
  const otherName = ({ row, cell }: Place, there: Place, from: Page, to: Page) => {
    const [label] = row.cells
    if (!label || label === cell || label.words.length > mostWords) return false
    const partner = partnerOf(label, from, to)
    return !!partner && partner.row !== there.row
  }
  for (const [at, row] of after.rows.entries()) {
    if (row.cells.length < 2) continue
    for (const cell of row.cells) {
      if (cell.words.length > mostWords) continue
      const here: Place = { row, at, cell }
      const there = partnerOf(cell, after, before)
      if (!there || there.row.cells.length < 2) continue
      const names =
        cell !== row.cells[0] &&
        otherName(here, there, after, before) &&
        otherName(there, here, before, after)
      const beside = row.cells.some(
        (one) => one !== cell && partnerOf(one, after, before)?.row === there.row,
      )
      if (!names && !beside) continue
      const [head, was] = [above(here, after, before), above(there, before, after)]
      const heads =
        beside &&
        head &&
        was &&
        besides(head.box, there.cell.box) <= 0 &&
        besides(was.box, cell.box) <= 0
      if (!names && !heads) continue
      told.add(cell).add(there.cell)
      const tokensOf = (page: Page, { words }: Phrase) =>
        words.flatMap((word) => page.tokens.get(word) ?? [])
      moved.push({ old: tokensOf(before, there.cell), new: tokensOf(after, cell) })
    }
  }
  return moved
}

/** Two different names of one value, or nothing when they do not say what moved. */
export function cellNames(
  { old, new: next }: Moved,
  oldPages: ReadonlyMap<number, readonly Line[]>,
  newPages: ReadonlyMap<number, readonly Line[]>,
) {
  const [was, near] = [nearOf(old, oldPages), nearOf(next, newPages)]
  return was && near && was !== near ? { near, was } : {}
}
