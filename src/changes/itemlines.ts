import { align, numbered } from './align.ts'
import { placeOf } from './entries.ts'
import { sameText } from './letters.ts'
import { type Token, textOf } from './lines.ts'
import type { WordChange } from './types.ts'

/** The words of one line. A line that a writer broke into two is still one. */
type Row = readonly Token[]
interface Rows {
  readonly old: Row
  readonly new: Row
}

export interface ComparedRows {
  /** The same words in both files. */
  readonly links: readonly (readonly [Token, Token])[]
  readonly changed: readonly Rows[]
  /** Lines that only one of the files has. */
  readonly gone: readonly Row[]
  readonly added: readonly Row[]
}

const keyOf = (row: Row) => row.map(({ text }) => text).join('')

/** Joins the words of two equal lines, also when a program cuts them into other pieces. */
function linked(old: Row, next: Row): [Token, Token][] {
  const letters = (row: Row) => row.flatMap((token) => [...token.text].map(() => token))
  const [a, b] = [letters(old), letters(next)]
  return a.flatMap((token, i) => {
    const other = b[Math.min(b.length - 1, i)]
    const known = a[i - 1] === token && b[i - 1] === other
    return other && !known ? [[token, other] as [Token, Token]] : []
  })
}

/** Two lines with half of the words of the shorter one in common are one line that changed. */
const leastCommon = 0.5

/**
 * Puts lines together that a writer broke at another place. The other file shows which ones belong
 * together: both have words of one of its lines.
 */
function joinedRows(olds: readonly Row[], news: readonly Row[]): Rows[] {
  const [a, b] = [olds.flat(), news.flat()]
  const rowOf = new Map<Token, number>()
  for (const [i, row] of [...olds, ...news].entries()) for (const token of row) rowOf.set(token, i)
  const all = [...olds, ...news]
  const shared = new Map<string, number>()
  const [one, two] = numbered(
    a.map(({ text }) => text),
    b.map(({ text }) => text),
  )
  for (const [j, i] of align(one, two).toOld.entries()) {
    const [from, to] = [a[i], b[j]]
    if (!from || !to) continue
    const key = `${rowOf.get(from)} ${rowOf.get(to)}`
    shared.set(key, (shared.get(key) ?? 0) + 1)
  }
  const group = all.map((_, i) => i)
  const find = (i: number): number => (group[i] === i ? i : find(group[i] ?? i))
  for (const [key, count] of shared) {
    const [i = 0, j = 0] = key.split(' ').map(Number)
    const least = Math.min(all[i]?.length ?? 0, all[j]?.length ?? 0)
    if (count >= leastCommon * least) group[find(j)] = find(i)
  }
  return [...Map.groupBy(all.keys(), find).values()].map((members) => {
    const rows = [...members]
    return {
      old: rows.filter((i) => i < olds.length).flatMap((i) => all[i] ?? []),
      new: rows.filter((i) => i >= olds.length).flatMap((i) => all[i] ?? []),
    }
  })
}

/** The most lines that a writer makes of one. */
const mostParts = 4

/** Lines in a row that together say the same in both files, broken at other places. */
function equalRuns(olds: readonly Row[], news: readonly Row[]) {
  const found: Rows[] = []
  const free = new Set([...olds, ...news])
  const runs = (rows: readonly Row[], from: number) =>
    Array.from({ length: mostParts }, (_, i) => rows.slice(from, from + i + 1)).filter(
      (run, i) => run.length === i + 1 && run.every((row) => free.has(row)),
    )
  for (let i = 0; i < olds.length; i++)
    for (let j = 0; j < news.length; j++)
      for (const one of runs(olds, i)) {
        const [old, key] = [one.flat(), keyOf(one.flat())]
        const other = runs(news, j).find((run) => keyOf(run.flat()) === key)
        if (!other || !one.every((row) => free.has(row)) || !sameText(old, other.flat())) continue
        for (const row of [...one, ...other]) free.delete(row)
        found.push({ old, new: other.flat() })
      }
  return {
    found,
    olds: olds.filter((row) => free.has(row)),
    news: news.filter((row) => free.has(row)),
  }
}

const shapeOf = (row: Row) => keyOf(row).replace(/\d+/gu, '0')

/** Compares the lines of one product. Their order says nothing. */
export function compareRows(olds: readonly Row[], news: readonly Row[]): ComparedRows {
  const links: [Token, Token][] = []
  const equal = equalRuns(olds, news)
  for (const rows of equal.found) links.push(...linked(rows.old, rows.new))
  const [left, right] = [equal.olds, equal.news]
  const changed: Rows[] = []
  const [gone, added]: [Row[], Row[]] = [[], []]
  for (const rows of left.length && right.length ? joinedRows(left, right) : []) {
    if (!rows.new.length) gone.push(rows.old)
    else if (!rows.old.length) added.push(rows.new)
    else if (sameText(rows.old, rows.new)) links.push(...linked(rows.old, rows.new))
    else changed.push(rows)
  }
  if (!left.length || !right.length) return { links, changed, gone: left, added: right }
  // "51.20" and "43.74" share no word. A line of the same form comes first, then the next one.
  const isLike = [
    (old: Row, next: Row) => shapeOf(old) === shapeOf(next),
    (old: Row, next: Row) => /\d/u.test(keyOf(old)) === /\d/u.test(keyOf(next)),
  ]
  for (const like of isLike)
    for (const old of [...gone]) {
      const next = added.find((row) => like(old, row))
      if (!next) continue
      gone.splice(gone.indexOf(old), 1)
      added.splice(added.indexOf(next), 1)
      changed.push({ old, new: next })
    }
  const [old, next] = [gone[0], added[0]]
  if (old && next && gone.length === 1 && added.length === 1)
    return { links, changed: [...changed, { old, new: next }], gone: [], added: [] }
  return { links, changed, gone, added }
}

const hasDigit = ({ text }: Token) => /\d/u.test(text)

/** The change of a whole line, with the words that differ. */
export function rowChange({ old, new: next }: Rows, near: string | undefined): WordChange[] {
  const [from, to] = [placeOf(old), placeOf(next)]
  if (!from || !to) return []
  let start = 0
  while (start < Math.min(old.length, next.length) && old[start]?.text === next[start]?.text)
    start++
  let end = 0
  while (
    end < Math.min(old.length, next.length) - start &&
    old.at(-1 - end)?.text === next.at(-1 - end)?.text
  )
    end++
  const [one, two] = [old.slice(start, old.length - end), next.slice(start, next.length - end)]
  const value = one.length === two.length && one.every(hasDigit) && two.every(hasDigit)
  return [
    {
      kind: value ? 'value' : 'words',
      old: from,
      new: to,
      part: { old: textOf(one), new: textOf(two) },
      ...(near ? { near } : {}),
    },
  ]
}
