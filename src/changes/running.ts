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

interface Repeated {
  readonly page: number
  readonly line: Line
  readonly key: string
}

/** The text of each line without the number of its page, for lines that differ only in numbers. */
function withoutPageNumbers(group: readonly Repeated[]) {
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
    if (known && lines.length > (group.length > 1 ? 1 : 0))
      for (const { line } of lines) texts.get(line)?.splice(i, 1, '')
  }
  return texts
}

/** Splits lines at the top and bottom that come back on the pages from the rest of the text. */
export function running(pages: readonly PageLines[]) {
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
  for (const group of Map.groupBy(outer, ({ key }) => key).values()) {
    const texts = withoutPageNumbers(group)
    const same = Map.groupBy(group, ({ line }) => texts.get(line)?.join(' ') ?? '')
    for (const [text, lines] of same) {
      const [first] = lines
      if (!first || lines.length < enough) continue
      const { key, page, line } = first
      heads.set(`${key.split(' ')[0]} ${text}`, {
        key,
        pages: lines.length,
        place: {
          page,
          box: line.box,
          text: textOf(line.words),
          ...(line.words.some((word) => word.unsure) ? { unsure: true } : {}),
        },
      })
      for (const { line } of lines) outside.add(line)
    }
  }
  const tokens = pages.flatMap(({ page, lines }) =>
    lines.flatMap((line) =>
      outside.has(line) ? [] : line.words.map((word, at): Token => ({ ...word, page, line, at })),
    ),
  )
  return { heads, tokens }
}

type Heads = ReadonlyMap<string, Head>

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
