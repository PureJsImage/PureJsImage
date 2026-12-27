import { align, movedParts, numbered } from './align.ts'
import { type Line, sameSpot, type Token } from './lines.ts'

/** A line with the place of its first word in the text. */
interface Row {
  readonly line: Line
  readonly at: number
}

function rowsOf(tokens: readonly Token[]) {
  const pages = new Map<number, Row[]>()
  for (const [at, { page, line }] of tokens.entries()) {
    if (at && tokens[at - 1]?.line === line) continue
    const rows = pages.get(page)
    if (rows) rows.push({ line, at })
    else pages.set(page, [{ line, at }])
  }
  return pages
}

const wordsIn = (rows: readonly Row[]) => rows.reduce((sum, { line }) => sum + line.words.length, 0)

/** The equal words of two lines on the same place that begin with the same word, if they are most. */
function equalWords(one: Row, two: Row): [number, number][] {
  const [a, b] = [one.line.words, two.line.words]
  const [first, other] = [a[0], b[0]]
  if (!first || !other || first.text !== other.text || !sameSpot(first.box, other.box)) return []
  const equal = (i: number, j: number) => a[i]?.text === b[j]?.text
  const pairs: [number, number][] = []
  const least = Math.min(a.length, b.length)
  if (a.length === b.length) {
    for (let i = 0; i < least; i++) if (equal(i, i)) pairs.push([i, i])
  } else {
    let i = 0
    while (i < least && equal(i, i)) pairs.push([i, i++])
    for (let k = 1; k <= least - i && equal(a.length - k, b.length - k); k++)
      pairs.push([a.length - k, b.length - k])
  }
  if (pairs.length < Math.max(a.length, b.length) / 2) return []
  return pairs.map(([i, j]) => [one.at + i, two.at + j])
}

function equalRows(olds: readonly Row[], news: readonly Row[]) {
  const tops = Map.groupBy(olds, ({ line }) => Math.round(line.box[1] / 4))
  return news.flatMap((row) => {
    const top = Math.round(row.line.box[1] / 4)
    for (const other of [top, top - 1, top + 1].flatMap((v) => tops.get(v) ?? [])) {
      const pairs = equalWords(other, row)
      if (pairs.length) return pairs
    }
    return []
  })
}

/** With fewer words on the same place, a page says nothing about what moved. */
const leastStanding = 0.6
/** Old pages that are tried for one new page. */
const mostPages = 4

/**
 * Words of pages whose lines stand where they stood before. Two tables with the same rows can change
 * their values so that each looks like the other one, below titles that stay in place.
 */
function standingWords(
  a: readonly Token[],
  b: readonly Token[],
  toOld: Int32Array,
  moves: readonly (readonly [number, number])[],
) {
  const [olds, news] = [rowsOf(a), rowsOf(b)]
  const links = new Map<number, Map<number, number>>()
  for (const [j, i] of toOld.entries()) {
    const [from, to] = [a[i]?.page, b[j]?.page]
    if (from === undefined || to === undefined) continue
    const own = links.get(to) ?? new Map<number, number>()
    links.set(to, own.set(from, (own.get(from) ?? 0) + 1))
  }
  const sources = new Set<number>()
  const pages = new Set<number>()
  for (const [from, end] of moves)
    for (let j = from; j < end; j++) {
      const [i, page] = [toOld[j] ?? -1, b[j]?.page]
      const source = a[i]?.page
      if (page !== undefined) pages.add(page)
      if (source !== undefined) sources.add(source)
    }
  const found: { score: number; old: number; page: number; pairs: [number, number][] }[] = []
  for (const [page, rows] of news) {
    const own = [...(links.get(page) ?? [])].sort(([, m], [, n]) => n - m).map(([old]) => old)
    const tried = new Set([page, ...own.slice(0, mostPages)])
    for (const old of tried) {
      const others = olds.get(old)
      if (!others || !(pages.has(page) || sources.has(old))) continue
      const all = Math.max(wordsIn(rows), wordsIn(others))
      const pairs = equalRows(others, rows)
      if (pairs.length < leastStanding * all) continue
      // Between two pages that are nearly equal, the one with the same number is the more likely one.
      found.push({ score: pairs.length / all + (old === page ? 0.05 : 0), old, page, pairs })
    }
  }
  const [from, to] = [new Set<number>(), new Set<number>()]
  return found
    .sort((one, two) => two.score - one.score || one.old + one.page - two.old - two.page)
    .flatMap(({ old, page, pairs }) => {
      if (from.has(old) || to.has(page)) return []
      from.add(old)
      to.add(page)
      return pairs
    })
}

/** Finds the same words in two files, and lets lines stay where they are when that explains more. */
export function alignPages(a: readonly Token[], b: readonly Token[]) {
  const [one, two] = numbered(
    a.map(({ text }) => text),
    b.map(({ text }) => text),
  )
  const found = align(one, two)
  const moves = movedParts(found.toOld)
  if (!moves.length) return found
  const standing = standingWords(a, b, found.toOld, moves)
  if (!standing.length) return found
  const other = align(one, two, standing)
  return movedParts(other.toOld).length < moves.length ? other : found
}
