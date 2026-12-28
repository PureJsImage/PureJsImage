import { type Line, type PageLines, type Token, textOf } from './lines.ts'
import type { TextPlace, WordChange } from './types.ts'

const months =
  /^(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)[.,]?$/iu
/** The same for each page, whatever its number or date is. */
const pattern = ({ words }: Line) =>
  words.map(({ text }) => (months.test(text) ? 'M' : text.replace(/\d+/gu, '#'))).join(' ')

interface Head {
  readonly key: string
  readonly place: TextPlace
  pages: number
}

const placeOf = (page: number, line: Line): TextPlace => ({
  page,
  box: line.box,
  text: textOf(line.words),
  ...(line.words.some((word) => word.unsure) ? { unsure: true } : {}),
})

interface Repeated {
  readonly page: number
  readonly line: Line
  readonly key: string
}

/** A running line on one page. */
export interface Row {
  readonly page: number
  readonly side: string
  readonly line: Line
  /** The words without the number of the page. */
  readonly text: string
  /** How far the numbers are ahead of the page. */
  readonly ahead: string
  /** The numbers can count the pages of the file. */
  readonly counts: boolean
}

/** The text of each line without the number of its page, for lines that differ only in numbers. */
function withoutPageNumbers(group: readonly Repeated[], pages: number) {
  const ahead = new Map<Line, string>()
  const others = new Set<Line>()
  const texts = new Map(group.map(({ line }) => [line, line.words.map((word) => word.text)]))
  const length = group[0]?.line.words.length ?? 0
  for (let i = 0; i < length; i++) {
    const step = ({ page, line }: Repeated) => {
      const text = line.words[i]?.text ?? ''
      return /\d/u.test(text) ? Number(text.replace(/\D/gu, '')) - page : Number.NaN
    }
    const steps = Map.groupBy(group, step)
    const [best] = [...steps].sort(([, a], [, b]) => b.length - a.length)
    if (!best || Number.isNaN(best[0])) continue
    const [offset, lines] = best
    // One page tells little: only a number at the end can be its number.
    const known =
      group.length > 1
        ? lines.length > group.length / 2
        : offset === 0 && (length < 3 || i === length - 1)
    if (!known || lines.length <= (group.length > 1 ? 1 : 0)) continue
    // Numbers of batches count up too, but they begin at 101 or go on after the last page.
    const fits = lines.every(({ page }) => page + offset >= 1 && page + offset <= pages)
    for (const { line } of lines) {
      texts.get(line)?.splice(i, 1, '')
      ahead.set(line, `${ahead.get(line) ?? ''} ${i}+${offset}`)
      if (!fits) others.add(line)
    }
  }
  return { texts, ahead, others }
}

/**
 * Splits lines at the top and bottom that come back on the pages from the rest of the text. `known`
 * are the ones of the other file, which can have more pages with letters that can be read.
 */
export function running(pages: readonly PageLines[], known?: Heads) {
  const edge = pages.length > 1 ? 0.1 : 0.06
  const outer = pages.flatMap(({ page, lines, height }) =>
    lines.flatMap((line): Repeated[] => {
      const middle = (line.box[1] + line.box[3] / 2) / height
      const side = middle < edge ? 'top' : middle > 1 - edge ? 'bottom' : ''
      return side && !line.caption ? [{ page, line, key: `${side} ${pattern(line)}` }] : []
    }),
  )
  const enough = pages.length > 1 ? Math.max(2, 0.25 * pages.length) : 1
  const heads = new Map<string, Head>()
  const outside = new Set<Line>()
  const rows: Row[] = []
  for (const group of Map.groupBy(outer, ({ key }) => key).values()) {
    const { texts, ahead, others } = withoutPageNumbers(group, pages.length)
    const same = Map.groupBy(group, ({ line }) => texts.get(line)?.join(' ') ?? '')
    for (const [text, lines] of same) {
      const [first] = lines
      if (!first) continue
      const { key, page, line } = first
      const side = key.split(' ')[0] ?? ''
      if (lines.length < enough && !known?.has(`${side} ${text}`)) continue
      heads.set(`${side} ${text}`, {
        key,
        pages: lines.length,
        place: placeOf(page, line),
      })
      for (const { page, line } of lines) {
        outside.add(line)
        rows.push({
          page,
          side,
          line,
          text: `${side} ${text}`,
          ahead: ahead.get(line) ?? '',
          counts: !others.has(line),
        })
      }
    }
  }
  const tokens = pages.flatMap(({ page, lines }) =>
    lines.flatMap((line) =>
      outside.has(line) ? [] : line.words.map((word, at): Token => ({ ...word, page, line, at })),
    ),
  )
  return { heads, tokens, rows }
}

type Heads = ReadonlyMap<string, Head>

/**
 * The words of titles that run along the edge of a page. Another program can store the page on its
 * side, and then `other`, the same page of the other file, has the title above the text.
 */
export function sideTitles(
  tokens: readonly Token[],
  rows: readonly Row[],
  other: (page: number) => number | undefined,
): Token[] {
  const titles = Map.groupBy(rows, ({ page }) => page)
  return [...Map.groupBy(tokens, ({ line }) => line)].flatMap(([line, words]) => {
    const page = other(words[0]?.page ?? 0)
    if (page === undefined || line.box[3] < 4 * line.box[2]) return []
    const text = textOf(line.words)
    return titles.get(page)?.some((row) => textOf(row.line.words) === text) ? words : []
  })
}

/** Changes of the lines that come back on each page. */
export function runningChanges(old: Heads, next: Heads): WordChange[] {
  const gone = [...old].filter(([text]) => !next.has(text)).map(([, head]) => head)
  const changes: WordChange[] = []
  for (const [text, head] of next) {
    if (old.has(text)) continue
    const side = head.key.split(' ')[0]
    const at =
      gone.findIndex(({ key }) => key === head.key) >= 0
        ? gone.findIndex(({ key }) => key === head.key)
        : gone.findIndex(({ key }) => key.split(' ')[0] === side)
    const [before] = at < 0 ? [] : gone.splice(at, 1)
    const times = head.pages > 1 ? { times: head.pages } : {}
    changes.push({
      kind: 'running',
      ...(before ? { old: before.place } : {}),
      new: head.place,
      ...times,
    })
  }
  for (const { place, pages } of gone)
    changes.push({ kind: 'running', old: place, ...(pages > 1 ? { times: pages } : {}) })
  return changes
}

interface Side {
  readonly heads: Heads
  readonly rows: readonly Row[]
  /** All lines of each page. */
  readonly pages: ReadonlyMap<number, readonly Line[]>
}

/**
 * Compares the running lines of the pages that belong together. A title can come back in both files
 * and still stand on other pages than before. Changes that count up with the pages are one group.
 */
export function rowChanges(
  old: Side,
  next: Side,
  pairs: ReadonlyMap<number, number>,
): WordChange[][] {
  const byPage = (rows: readonly Row[]) => Map.groupBy(rows, ({ page }) => page)
  const [olds, news] = [byPage(old.rows), byPage(next.rows)]
  const groups = new Map<string, WordChange[]>()
  const tell = (from: Row | undefined, to: Row | undefined) => {
    const key = `${from?.text} ${from?.ahead}\n${to?.text} ${to?.ahead}`
    const change: WordChange = {
      kind: 'running',
      ...(from ? { old: placeOf(from.page, from.line) } : {}),
      ...(to ? { new: placeOf(to.page, to.line) } : {}),
    }
    const group = groups.get(key)
    if (group) group.push(change)
    else groups.set(key, [change])
  }
  const stands = ({ line }: Row, lines: readonly Line[] = []) =>
    lines.some(
      ({ words, box }) =>
        Math.abs(box[1] - line.box[1]) < 4 * line.box[3] && textOf(words) === textOf(line.words),
    )
  for (const [page, from] of pairs) {
    const [before, after] = [olds.get(from) ?? [], news.get(page) ?? []]
    const left = new Set(before)
    const added: Row[] = []
    for (const row of after) {
      const same = [...left].find(({ text }) => text === row.text)
      if (same) {
        left.delete(same)
        // One more page in front of them changes the numbers of pages. Others stay with their text.
        const counted = same.counts && row.counts && page !== from
        if (same.ahead !== row.ahead && !counted && !stands(same, [row.line])) tell(same, row)
      } else if (old.heads.has(row.text) && !stands(row, old.pages.get(from))) added.push(row)
    }
    const gone = [...left].filter(
      (row) => next.heads.has(row.text) && !stands(row, next.pages.get(page)),
    )
    for (const row of added) {
      const at = gone.findIndex(({ side }) => side === row.side)
      tell(at < 0 ? undefined : gone.splice(at, 1)[0], row)
    }
    for (const row of gone) tell(row, undefined)
  }
  return [...groups.values()]
}
