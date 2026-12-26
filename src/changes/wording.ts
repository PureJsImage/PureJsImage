import { align, type Hunk, hunksOf, movedParts, numbered } from './align.ts'
import { phrases } from './captions.ts'
import { around, type Line, type Word } from './paper.ts'
import type { Box } from './places.ts'

/** A place on a page, in pixels of the page grid. */
export interface TextPlace {
  readonly page: number
  readonly box: Box
  readonly text: string
}

/** One change of the words. */
export interface WordChange {
  /**
   * `value`: a number changed. `words`: other words in a line. `new` and `gone`: lines or parts of
   * them. `running`: a line at the top or bottom of the pages, such as a date or a title.
   */
  readonly kind: 'value' | 'words' | 'new' | 'gone' | 'running'
  readonly old?: TextPlace
  readonly new?: TextPlace
  /** What the value belongs to: the first cell of its row and the head of its column, or the words around it. */
  readonly near?: string
  /** This many places changed in the same way. The places are those of the first one. */
  readonly times?: number
  /** Number of lines, when it is more than one. */
  readonly lines?: number
}

/** A word of the text that runs through all pages. */
interface Token extends Word {
  readonly page: number
  readonly line: Line
  /** Position in the line. */
  readonly at: number
}

export interface PageLines {
  readonly page: number
  readonly height: number
  readonly lines: readonly Line[]
}

const months =
  /^(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)[.,]?$/iu
const textOf = (words: readonly { readonly text: string }[]) =>
  words.map((word) => word.text).join(' ')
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
        place: { page, box: line.box, text: textOf(line.words) },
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
function runningChanges(old: Heads, next: Heads): WordChange[] {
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

function placeOf(tokens: readonly Token[]): TextPlace | undefined {
  const [first] = tokens
  if (!first) return
  const here = tokens.filter((token) => token.page === first.page)
  return {
    page: first.page,
    box: around(here.map(({ box }) => box)),
    text: shorten(textOf(tokens)),
  }
}

const mostText = 200
const shorten = (text: string) =>
  text.length > mostText ? `${text.slice(0, mostText - 3).trimEnd()}...` : text

const hasDigit = ({ text }: Word) => /\d/u.test(text)
/** Programs split and hyphenate words in different places. */
const joined = (tokens: readonly Word[]) =>
  tokens
    .map((token) => token.text)
    .join('')
    .replace(/[-\u00AD\u2010\s]/gu, '')

/** The head of the column above a cell of a table. */
function columnOf(token: Token, lines: readonly Line[]) {
  const [x, y, w] = token.box
  const above = lines.filter((line) => line.box[1] + line.box[3] / 2 < y)
  for (const line of above.sort((a, b) => b.box[1] - a.box[1]).slice(0, 60)) {
    const cells = phrases([line])
    if (cells.length < 2) continue
    const cell = cells.find(({ box }) => Math.min(x + w, box[0] + box[2]) > Math.max(x, box[0]))
    if (cell && !cell.words.some((word) => /^[-+]?[\d.,]+$/u.test(word.text)))
      return textOf(cell.words)
  }
  return
}

/** Names a changed value by its row and column, or by the words around it. */
function nearOf(tokens: readonly Token[], pages: ReadonlyMap<number, readonly Line[]>) {
  const [first] = tokens
  const last = tokens.at(-1)
  if (!first || !last) return
  const cells = phrases([first.line])
  if (cells.length > 2) {
    const [label] = cells
    const row = label && label.box[0] < first.box[0] ? textOf(label.words) : ''
    const column = tokens.length < 4 ? columnOf(first, pages.get(first.page) ?? []) : ''
    return [row, column].filter(Boolean).join(', ') || undefined
  }
  const { words } = first.line
  const end = last.line === first.line ? last.at + 1 : words.length
  const before = textOf(words.slice(Math.max(0, first.at - 4), first.at))
  const after = textOf(words.slice(end, end + 4))
  const { caption } = first.line
  // The caption names the thing better than the words around the value.
  if (caption && !caption.startsWith(textOf(words).slice(0, 40)))
    return `${caption}: ${before} ... ${after}`.trim()
  return before || after ? `${before} ... ${after}`.trim() : undefined
}

/** Cuts a part of the text into whole lines and the rest before and after them. */
function lineParts(tokens: readonly Token[]) {
  let from = tokens.findIndex((token) => token.at === 0)
  let end = tokens.findLastIndex((token) => token.at === token.line.words.length - 1) + 1
  if (from < 0 || end <= from) [from, end] = [tokens.length, tokens.length]
  return { head: tokens.slice(0, from), lines: tokens.slice(from, end), tail: tokens.slice(end) }
}

/** Two places without the comma or bracket that both values have. */
function bare(old: TextPlace | undefined, next: TextPlace | undefined) {
  if (!old || !next) return []
  const [from, to] = [old.text.match(/[),;:.%]+$/u)?.[0], next.text.match(/[),;:.%]+$/u)?.[0]]
  if (!from || from !== to || from === '%') return [old, next]
  const cut = (place: TextPlace) => ({ ...place, text: place.text.slice(0, -from.length) })
  return [cut(old), cut(next)]
}

const linesIn = (tokens: readonly Token[]) => new Set(tokens.map((token) => token.line)).size

function entry(
  kind: 'new' | 'gone',
  tokens: readonly Token[],
  pages: ReadonlyMap<number, readonly Line[]>,
): WordChange[] {
  const place = placeOf(tokens)
  if (!place) return []
  const lines = linesIn(tokens)
  const [first] = tokens
  const whole = first?.at === 0
  const near = whole ? undefined : nearOf(tokens, pages)
  return [
    {
      kind,
      [kind === 'new' ? 'new' : 'old']: place,
      ...(near ? { near } : {}),
      ...(lines > 1 ? { lines } : {}),
    },
  ]
}

interface Sides {
  readonly old: readonly Token[]
  readonly new: readonly Token[]
}

/** The changes in one place. */
function changesOf(
  { old, new: next }: Sides,
  oldPages: ReadonlyMap<number, readonly Line[]>,
  newPages: ReadonlyMap<number, readonly Line[]>,
): WordChange[] {
  if (!old.length) return entry('new', next, newPages)
  if (!next.length) return entry('gone', old, oldPages)
  if (joined(old) === joined(next)) return []
  const [one, two] = [lineParts(old), lineParts(next)]
  // A new row next to a changed value: the row is one change, and the value another one.
  if (!one.lines.length !== !two.lines.length) {
    const lines = one.lines.length
      ? entry('gone', one.lines, oldPages)
      : entry('new', two.lines, newPages)
    const rest = {
      old: one.lines.length ? [...one.head, ...one.tail] : old,
      new: two.lines.length ? [...two.head, ...two.tail] : next,
    }
    return [
      ...(rest.old.length || rest.new.length ? changesOf(rest, oldPages, newPages) : []),
      ...lines,
    ]
  }
  if (old.length === next.length && old.every(hasDigit) && next.every(hasDigit))
    return old.flatMap((token, i): WordChange[] => {
      const other = next[i]
      const [from, to] = other ? bare(placeOf([token]), placeOf([other])) : []
      if (!other || !from || !to || token.text === other.text) return []
      const near = nearOf([other], newPages) ?? nearOf([token], oldPages)
      return [{ kind: 'value', old: from, new: to, ...(near ? { near } : {}) }]
    })
  const [from, to] = [placeOf(old), placeOf(next)]
  const near = nearOf(next, newPages)
  if (!from || !to) return []
  return [{ kind: 'words', old: from, new: to, ...(near && linesIn(next) < 3 ? { near } : {}) }]
}

/** Moves a new or lost part so that it starts at the start of a line, where the text allows it. */
function slid({ old, new: next }: Hunk, a: readonly Token[], b: readonly Token[]): Hunk {
  const [tokens, [from, end]] = old[0] === old[1] ? [b, next] : [a, old]
  if (old[0] !== old[1] && next[0] !== next[1]) return { old, new: next }
  for (let by = 0; by < 12; by++) {
    const first = tokens[from - by]
    if (first?.at === 0)
      return old[0] === old[1]
        ? { old: [old[0] - by, old[1] - by], new: [from - by, end - by] }
        : { old: [from - by, end - by], new: [next[0] - by, next[1] - by] }
    if (tokens[from - by - 1]?.text !== tokens[end - by - 1]?.text) break
  }
  return { old, new: next }
}

/** Leaves out words at the ends that stand on the other side of the change too. */
function trimmed({ old, new: next }: Hunk, a: readonly Token[], b: readonly Token[]): Hunk {
  const same = (n: number, i: number, j: number) => {
    for (let k = 0; k < n; k++) if (!a[i + k] || a[i + k]?.text !== b[j + k]?.text) return false
    return true
  }
  let [i, end] = old
  let [j, stop] = next
  if (i === end || j === stop) return { old, new: next }
  for (let n = 3; n; n--) {
    if (stop - n > j && same(n, end, stop - n)) stop -= n
    else if (end - n > i && same(n, end - n, stop)) end -= n
    if (stop - n > j && same(n, i - n, j)) j += n
    else if (end - n > i && same(n, i, j - n)) i += n
  }
  return { old: [i, end], new: [j, stop] }
}

/** Joins changes that only a small word separates, so that a new phrase is one change. */
function merged(hunks: readonly Hunk[], b: readonly Token[]) {
  const out: Hunk[] = []
  for (const hunk of hunks) {
    const last = out.at(-1)
    const [gap, same] = last ? [hunk.new[0] - last.new[1], hunk.old[0] - last.old[1]] : [0, 0]
    const full = (h: Hunk) => h.new[1] > h.new[0] && h.old[1] > h.old[0]
    const between = last ? b.slice(last.new[1], hunk.new[0]) : []
    const prose = (h: Hunk) => b.slice(h.new[0], h.new[1]).some((token) => !hasDigit(token))
    if (
      last &&
      gap === same &&
      gap > 0 &&
      gap < 3 &&
      full(last) &&
      full(hunk) &&
      prose(last) &&
      prose(hunk) &&
      !between.some(hasDigit)
    )
      out[out.length - 1] = {
        old: [last.old[0], hunk.old[1]],
        new: [last.new[0], hunk.new[1]],
      }
    else out.push(hunk)
  }
  return out
}

/** Three or more equal changes are one. */
function grouped(changes: readonly WordChange[]) {
  const groups = Map.groupBy(changes, ({ kind, old, new: next }) =>
    kind === 'value' || kind === 'words' ? `${old?.text}\n${next?.text}` : Symbol(),
  )
  return [...groups.values()].flatMap((group) => {
    const [first] = group
    return first && group.length > 2 ? [{ ...first, times: group.length }] : group
  })
}

/** Leaves out text that only stands elsewhere, and heads of tables that a page repeats. */
function withoutMoves(
  changes: readonly WordChange[],
  a: readonly Token[],
  b: readonly Token[],
): WordChange[] {
  const plain = (place: TextPlace | undefined) => place?.text.replace(/\s/gu, '') ?? ''
  const gone = changes.filter((change) => change.kind === 'gone')
  const dropped = new Set<WordChange>()
  for (const change of changes) {
    if (change.kind !== 'new') continue
    const twin = gone.find((g) => !dropped.has(g) && plain(g.old) === plain(change.new))
    if (twin) dropped.add(twin).add(change)
  }
  const texts = (tokens: readonly Token[]) =>
    Map.groupBy(new Set(tokens.map((token) => token.line)), (line) => textOf(line.words))
  const [from, to] = [texts(a), texts(b)]
  const tops = (tokens: readonly Token[]) =>
    new Map(tokens.toReversed().map((token) => [token.page, token.line.box[1]]))
  const [fromTop, toTop] = [tops(a), tops(b)]
  return changes.filter((change) => {
    if (dropped.has(change)) return false
    const place =
      change.kind === 'gone' ? change.old : change.kind === 'new' ? change.new : undefined
    if (!place || change.lines) return true
    const [here, there, top] = change.kind === 'gone' ? [from, to, fromTop] : [to, from, toTop]
    if (place.box[1] > (top.get(place.page) ?? 0) + 2) return true
    return !((here.get(place.text)?.length ?? 0) > 1 && there.has(place.text))
  })
}

export interface Wording {
  readonly changes: readonly WordChange[]
  /** Passages that stand on another line or page. */
  readonly moved: number
  /** For each new page with words: the old page that most of its words come from. */
  readonly origin: ReadonlyMap<number, { readonly page: number; readonly still: number }>
}

/** Compares the words of two files. */
export function compareWords(old: readonly PageLines[], next: readonly PageLines[]): Wording {
  const [before, after] = [running(old), running(next)]
  const [a, b] = [before.tokens, after.tokens]
  const linesOf = (pages: readonly PageLines[]) =>
    new Map(pages.map(({ page, lines }) => [page, lines]))
  const [oldPages, newPages] = [linesOf(old), linesOf(next)]
  const ids = numbered(
    a.map((token) => token.text),
    b.map((token) => token.text),
  )
  const { toNew, toOld } = align(...ids)
  const hunks = merged(
    hunksOf(toNew, toOld).map((hunk) => trimmed(slid(hunk, a, b), a, b)),
    b,
  )
  const changes = hunks.flatMap(({ old: [i, j], new: [k, l] }) =>
    changesOf({ old: a.slice(i, j), new: b.slice(k, l) }, oldPages, newPages),
  )
  const votes = new Map<number, Map<number, [number, number]>>()
  for (const [j, i] of toOld.entries()) {
    const [from, to] = [a[i], b[j]]
    if (!from || !to) continue
    const pages = votes.get(to.page) ?? new Map<number, [number, number]>()
    votes.set(to.page, pages)
    const vote = pages.get(from.page) ?? [0, 0]
    pages.set(from.page, vote)
    vote[0]++
    if (Math.abs(from.box[0] - to.box[0]) < 3 && Math.abs(from.box[1] - to.box[1]) < 3) vote[1]++
  }
  const origin = new Map(
    [...votes].flatMap(([page, pages]) => {
      const [best] = [...pages].sort(([, [m]], [, [n]]) => n - m)
      return best ? [[page, { page: best[0], still: best[1][1] / best[1][0] }] as const] : []
    }),
  )
  return {
    changes: [
      ...runningChanges(before.heads, after.heads),
      ...grouped(withoutMoves(changes, a, b)),
    ],
    moved: movedParts(toOld).length,
    origin,
  }
}
