import { align, hunksOf, movedParts, numbered } from './align.ts'
import { otherCaption } from './captions.ts'
import { joinLines, merged, parted, settle, slid, trimmed } from './hunks.ts'
import { around, type Line, type PageLines, type Token, textOf, type Word } from './lines.ts'
import { nearOf } from './near.ts'
import type { Box } from './places.ts'
import { running, runningChanges } from './running.ts'
import type { TextPlace, WordChange } from './types.ts'

function placeOf(tokens: readonly Token[]): TextPlace | undefined {
  const [first] = tokens
  if (!first) return
  const here = tokens.filter((token) => token.page === first.page)
  return {
    page: first.page,
    box: around(here.map(({ box }) => box)),
    text: shorten(textOf(tokens)),
    ...(tokens.some((token) => token.unsure) ? { unsure: true } : {}),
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
  const captions = [old[0]?.line.caption, next[0]?.line.caption]
  if (captions[0] && captions[1] && otherCaption(captions[0], captions[1]))
    return [...entry('gone', old, oldPages), ...entry('new', next, newPages)]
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
): { readonly changes: readonly WordChange[]; readonly moved: number } {
  const plain = (place: TextPlace | undefined) => place?.text.replace(/\s/gu, '') ?? ''
  // A line can stand at the edge of the page in one file only, so that it counts as running there.
  const gone = changes.filter((change) => !change.new)
  const dropped = new Set<WordChange>()
  for (const change of changes) {
    if (change.old) continue
    // A short value that is gone in one row and new in another one is no move.
    const text = plain(change.new)
    const twin = gone.find((g) => !dropped.has(g) && text.length > 11 && plain(g.old) === text)
    if (twin) dropped.add(twin).add(change)
  }
  const texts = (tokens: readonly Token[]) =>
    Map.groupBy(new Set(tokens.map((token) => token.line)), (line) => textOf(line.words))
  const [from, to] = [texts(a), texts(b)]
  const tops = (tokens: readonly Token[]) =>
    new Map(tokens.toReversed().map((token) => [token.page, token.line.box[1]]))
  const [fromTop, toTop] = [tops(a), tops(b)]
  const kept = changes.filter((change) => {
    if (dropped.has(change)) return false
    const place =
      change.kind === 'gone' ? change.old : change.kind === 'new' ? change.new : undefined
    if (!place || change.lines) return true
    const [here, there, top] = change.kind === 'gone' ? [from, to, fromTop] : [to, from, toTop]
    if (place.box[1] > (top.get(place.page) ?? 0) + 2) return true
    return !((here.get(place.text)?.length ?? 0) > 1 && there.has(place.text))
  })
  return { changes: kept, moved: dropped.size / 2 }
}

export interface Wording {
  readonly changes: readonly WordChange[]
  /** Passages that stand on another line or page. */
  readonly moved: number
  /** For each new page with words: the old page that most of its words come from. */
  readonly origin: ReadonlyMap<number, { readonly page: number; readonly still: number }>
  /** New pages with places that were not compared, because a font does not say what its letters are. */
  readonly unread: readonly number[]
}

/** The reader gives this letter when a font does not say which one it draws. */
export const unknownLetter = '\uFFFD'
const isUnread = ({ text }: Word) => text.includes(unknownLetter)

/** True when the known letters of the pattern stand in the text in the same order. */
function couldBe(pattern: string, text: string) {
  const parts = pattern.split(/\uFFFD+/u)
  const [first = '', last = ''] = [parts[0], parts.at(-1)]
  if (text.length < first.length + last.length) return false
  if (!text.startsWith(first) || !text.endsWith(last)) return false
  let at = first.length
  for (const part of parts.slice(1, -1)) {
    const found = text.indexOf(part, at)
    if (found < 0) return false
    at = found + part.length
  }
  return at <= text.length - last.length
}

const covers = (word: { page: number; box: Box }, page: number, [x, y, w, h]: Box) =>
  word.page === page &&
  Math.min(x + w, word.box[0] + word.box[2]) > Math.max(x, word.box[0]) &&
  Math.min(y + h, word.box[1] + word.box[3]) + 10 > Math.max(y, word.box[1])

/** Words that stand in the same place on the page as before, whatever order the file has them in. */
function unmoved(
  a: readonly Token[],
  b: readonly Token[],
  { toNew, toOld }: { readonly toNew: Int32Array; readonly toOld: Int32Array },
  origin: Wording['origin'],
) {
  const free = Map.groupBy(
    [...a.keys()].filter((i) => toNew[i] === -1),
    (i) => `${a[i]?.page} ${a[i]?.text}`,
  )
  const [old, next] = [new Map<number, number>(), new Map<number, number>()]
  for (const [j, token] of b.entries()) {
    if (toOld[j] !== -1) continue
    const list = free.get(`${origin.get(token.page)?.page ?? token.page} ${token.text}`)
    const at = list?.findIndex((i) => {
      const box = a[i]?.box ?? [0, 0]
      return Math.abs(box[0] - token.box[0]) < 6 && Math.abs(box[1] - token.box[1]) < 6
    })
    if (!list || at === undefined || at < 0) continue
    for (const i of list.splice(at, 1)) {
      old.set(i, j)
      next.set(j, i)
    }
  }
  return { old, next }
}

function originOf(a: readonly Token[], b: readonly Token[], toOld: Int32Array): Wording['origin'] {
  const votes = new Map<number, Map<number, { words: number; still: number }>>()
  for (const [j, i] of toOld.entries()) {
    const [from, to] = [a[i], b[j]]
    if (!from || !to) continue
    const pages = votes.get(to.page) ?? new Map<number, { words: number; still: number }>()
    votes.set(to.page, pages)
    const vote = pages.get(from.page) ?? { words: 0, still: 0 }
    pages.set(from.page, vote)
    vote.words++
    if (Math.abs(from.box[0] - to.box[0]) < 3 && Math.abs(from.box[1] - to.box[1]) < 3) vote.still++
  }
  return new Map(
    [...votes].flatMap(([page, pages]) => {
      const [best] = [...pages].sort(([, one], [, two]) => two.words - one.words)
      if (!best) return []
      const [from, { words, still }] = best
      return [[page, { page: from, still: still / words }] as const]
    }),
  )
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
  const joins = align(...ids)
  const { toNew, toOld } = joins
  settle(toNew, toOld, a, b)
  // Two products can have most words in common, such as "Print, 40 x 30 cm".
  for (const [j, i] of toOld.entries()) {
    const [from, to] = [a[i]?.line.caption, b[j]?.line.caption]
    if (!from || !to || !otherCaption(from, to)) continue
    toOld[j] = -1
    toNew[i] = -1
  }
  joinLines(toNew, toOld, a, b)
  const origin = originOf(a, b, toOld)
  const still = unmoved(a, b, joins, origin)
  const hunks = merged(
    hunksOf(toNew, toOld).flatMap((hunk) => parted(trimmed(slid(hunk, a, b), a, b), a, b)),
    b,
  )
  const inside = (side: 'old' | 'new', at: number | undefined) =>
    at !== undefined && hunks.some((hunk) => hunk[side][0] <= at && at < hunk[side][1])
  const unread = new Set<number>()
  const inOld = (token: Token) => token.page
  const inNew = (token: Token) => origin.get(token.page)?.page ?? token.page
  const lost = {
    old: a.filter(isUnread).map((token) => ({ page: inOld(token), box: token.box })),
    new: b.filter(isUnread).map((token) => ({ page: inNew(token), box: token.box })),
  }
  const changes = hunks.flatMap(({ old: [i, j], new: [k, l] }) => {
    const sides = {
      old: a.slice(i, j).filter((_, n) => !inside('new', still.old.get(i + n))),
      new: b.slice(k, l).filter((_, n) => !inside('old', still.next.get(k + n))),
    }
    const [one, two] = [joined(sides.old), joined(sides.new)]
    const letters = [one, two].some((text) => text.includes(unknownLetter))
    // Letters that cannot be read can also stand in this place of the other file.
    const hidden = !one
      ? lost.old.some((word) => sides.new.some((token) => covers(word, inNew(token), token.box)))
      : !two && lost.new.some((word) => sides.old.some((t) => covers(word, inOld(t), t.box)))
    if (!letters && !hidden) return changesOf(sides, oldPages, newPages)
    const same = letters && (two.includes(unknownLetter) ? couldBe(two, one) : couldBe(one, two))
    const page = (b[k] ?? b[k - 1])?.page
    if (!same && page) unread.add(page)
    return []
  })
  const heads = runningChanges(before.heads, after.heads).filter(({ old, new: next }) => {
    if (![old, next].some((place) => place?.text.includes(unknownLetter))) return true
    unread.add(next?.page ?? 1)
    return false
  })
  const left = withoutMoves([...heads, ...changes], a, b)
  return {
    changes: grouped(left.changes),
    moved: movedParts(toOld).length + left.moved,
    origin,
    unread: [...unread].sort((one, two) => one - two),
  }
}
