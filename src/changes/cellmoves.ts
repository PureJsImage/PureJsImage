import { type Line, type Phrase, type Token, textOf, type Word } from './lines.ts'
import { nearOf } from './near.ts'
import type { Box } from './places.ts'
import { besides, headingOf, isName, type Row, rowsOf } from './table.ts'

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
  /** How often each text is a cell. */
  readonly texts: ReadonlyMap<string, number>
}

/** The words of a page that a program turned stand upright, and its rows are columns. */
function isTurned(lines: readonly Line[]) {
  const long = lines.flatMap(({ words }) => words.filter(({ text }) => text.length > 3))
  return long.filter(({ box }) => box[3] > box[2]).length > long.length / 2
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
  const texts = new Map<string, number>()
  for (const { cells } of rows)
    for (const { words } of cells) texts.set(textOf(words), (texts.get(textOf(words)) ?? 0) + 1)
  return { rows, places, tokens: own, texts }
}

/** A longer cell is running text, which other words around it push to the side. */
const mostWords = 5
const mostRows = 60

const samePlace = ([x, y, , h]: Box, [u, v, , k]: Box) =>
  Math.abs(x - u) < h / 2 && Math.min(y + h, v + k) > Math.max(y, v)

const isValue = ({ words }: Phrase) =>
  words.length === 1 || words.some(({ text }) => /\d/u.test(text))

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
    if (!before || !after || isTurned(before) !== isTurned(after)) continue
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
  /** Cells of one row that have no partner in the order of the text. */
  const inRow = new Map<Word, Word>()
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
  /** The heading, or else the nearest cell above with words that the page has once. */
  const above = ({ at, cell }: Place, from: Page, to: Page) => {
    const heading = headingOf(cell, at, from.rows)
    const found = heading && partnerOf(heading.first, from, to)
    if (found) return found.cell
    for (let k = at - 1; k >= Math.max(0, at - mostRows); k--)
      for (const other of from.rows[k]?.cells ?? []) {
        if (besides(other.box, cell.box) <= 0 || from.texts.get(textOf(other.words)) !== 1) continue
        const partner = partnerOf(other, from, to)
        if (partner) return partner.cell
      }
    return
  }
  /** The name at the start of the row stands in another row of the other file. */
  const otherName = ({ row, cell }: Place, there: Place, from: Page, to: Page) => {
    const [label] = row.cells
    if (!label || label === cell || label.words.length > mostWords || !isName(label)) return false
    const partner = partnerOf(label, from, to)
    return !!partner && partner.row !== there.row
  }
  const isMoved = (here: Place, there: Place) => {
    // Without a heading, two columns of running text look like a table too.
    const sure =
      isValue(here.cell) ||
      (headingOf(here.cell, here.at, after.rows) && headingOf(there.cell, there.at, before.rows))
    if (!sure) return false
    if (otherName(here, there, after, before) && otherName(there, here, before, after)) return true
    const beside = here.row.cells.some(
      (one) => one !== here.cell && isName(one) && partnerOf(one, after, before)?.row === there.row,
    )
    if (!beside) return false
    const [head, was] = [above(here, after, before), above(there, before, after)]
    return (
      !!head &&
      !!was &&
      besides(head.box, there.cell.box) <= 0 &&
      besides(was.box, here.cell.box) <= 0
    )
  }
  const pairs: { here: Place; there: Place; text: string }[] = []
  for (const [at, row] of after.rows.entries())
    for (const cell of row.cells) {
      const there = partnerOf(cell, after, before)
      if (!there || row.cells.length < 2 || there.row.cells.length < 2) continue
      // On its old place, a value only seems to be in another row or below another heading.
      if (samePlace(cell.box, there.cell.box)) continue
      if (cell.words.length <= mostWords)
        pairs.push({ here: { row, at, cell }, there, text: textOf(cell.words) })
    }
  // The order of the text pairs equal marks of a table in any way. A mark that stands below the same
  // heading and beside the same name in both files did not move.
  const [oldNames, newNames] = [namesIn(before), namesIn(after)]
  const spare = Map.groupBy(
    pairs.filter(({ there }) => !stands(there, before, newNames)),
    ({ text }) => text,
  )
  const [moved, rest]: [Moved[], typeof pairs] = [[], []]
  const add = (here: Place, there: Place) => {
    if (!isMoved(here, there)) return
    const tokensOf = (page: Page, { cell }: Place) =>
      cell.words.flatMap((word) => page.tokens.get(word) ?? [])
    moved.push({ old: tokensOf(before, there), new: tokensOf(after, here) })
  }
  for (const pair of pairs) {
    if (stands(pair.here, after, oldNames)) continue
    const own = spare.get(pair.text)
    const at = own?.indexOf(pair) ?? -1
    if (at < 0) rest.push(pair)
    else {
      own?.splice(at, 1)
      add(pair.here, pair.there)
    }
  }
  for (const { here, there, text } of rest) add(here, spare.get(text)?.shift()?.there ?? there)
  return moved
}

/** The name of the row, the text of the cell, and the headings that such cells have. */
type Names = ReadonlyMap<string, ReadonlySet<string>>

const keyOf = ({ row, cell }: Place) =>
  `${textOf(row.cells[0]?.words ?? [])}\n${textOf(cell.words)}`

function namesIn({ rows }: Page): Names {
  const names = new Map<string, Set<string>>()
  for (const [at, row] of rows.entries()) {
    if (row.cells.length < 2) continue
    for (const cell of row.cells) {
      const key = keyOf({ row, at, cell })
      const heads = names.get(key) ?? new Set()
      names.set(key, heads.add(headingOf(cell, at, rows)?.text ?? ''))
    }
  }
  return names
}

function stands(place: Place, { rows }: Page, others: Names) {
  const heads = others.get(keyOf(place))
  const heading = headingOf(place.cell, place.at, rows)?.text
  return !!heading && !!heads?.has(heading)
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
