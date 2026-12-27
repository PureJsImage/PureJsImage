import { type Hunk, hunksOf, movedParts } from './align.ts'
import { otherCaption } from './captions.ts'
import { cellNames, movedCells } from './cellmoves.ts'
import { matesOf } from './grid.ts'
import { joinLines, merged, parted, settle, slid, trimmed } from './hunks.ts'
import { sameText } from './letters.ts'
import {
  around,
  type Line,
  type PageLines,
  sameSpot,
  type Token,
  textOf,
  type Word,
} from './lines.ts'
import { inOrder, mirrored } from './mirror.ts'
import { cellNameOf, nearOf } from './near.ts'
import type { Box } from './places.ts'
import { rowChanges, running, runningChanges } from './running.ts'
import { alignPages } from './titles.ts'
import { traded } from './trade.ts'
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

const mostText = 4000
const shorten = (text: string) =>
  text.length > mostText ? `${text.slice(0, mostText - 3).trimEnd()}...` : text

const hasDigit = ({ text }: Word) => /\d/u.test(text)
const joined = (tokens: readonly Word[]) => tokens.map((token) => token.text).join('')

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
  const near = whole ? cellNameOf(tokens, pages) : nearOf(tokens, pages)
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
  if (sameText(old, next)) return []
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

/** Three or more equal changes are one, except for cells of tables, which have names of their own. */
function grouped(changes: readonly WordChange[], cells: ReadonlySet<WordChange>) {
  const groups = Map.groupBy(changes, (change) => {
    if (cells.has(change)) return change
    const { kind, old, new: next } = change
    if (kind === 'value' || kind === 'words') return `${old?.text}\n${next?.text}`
    // Such as a word across all pages. It stands on the same place of each of them.
    const place = old ?? next
    return kind !== 'running' && place ? `${kind} ${place.box.map(Math.round)} ${place.text}` : kind
  })
  return [...groups.values()].flatMap((group) => {
    const [first] = group
    if (!first || group.length < 3 || first.kind === 'running') return group
    const { kind } = first
    const everywhere = kind === 'gone' || kind === 'new' ? { kind: 'running' as const } : {}
    return [{ ...first, ...everywhere, times: group.length }]
  })
}

/** Leaves out text that only stands elsewhere, and heads of tables that a page repeats. */
function withoutMoves(
  changes: readonly WordChange[],
  a: readonly Token[],
  b: readonly Token[],
  { origin, back }: { readonly origin: Origin; readonly back: Origin },
): { readonly changes: readonly WordChange[]; readonly moved: number } {
  // A line can stand at the edge of the page in one file only, so that it counts as running there.
  const gone = changes.filter((change) => !change.new)
  const dropped = new Set<WordChange>()
  for (const change of changes) {
    if (change.old) continue
    // A short value that is gone in one row and new in another one is no move.
    const text = change.new?.text ?? ''
    const twin = gone.find((g) => !dropped.has(g) && text.length > 11 && g.old?.text === text)
    if (twin) dropped.add(twin).add(change)
  }
  const texts = (tokens: readonly Token[]) =>
    Map.groupBy(new Set(tokens.map((token) => token.line)), (line) => textOf(line.words))
  const [from, to] = [texts(a), texts(b)]
  const [oldPage, newPage] = [a, b].map((tokens) => Map.groupBy(tokens, ({ page }) => page))
  const tops = (tokens: readonly Token[]) =>
    new Map(tokens.toReversed().map((token) => [token.page, token.line.box[1]]))
  const [fromTop, toTop] = [tops(a), tops(b)]
  const kept = changes.filter((change) => {
    if (dropped.has(change)) return false
    const place =
      change.kind === 'gone' ? change.old : change.kind === 'new' ? change.new : undefined
    if (!place || change.lines) return true
    // A table repeats its head only where the text runs over to another page.
    if (((change.old ? back : origin).get(place.page)?.still ?? 1) > 0.9) return true
    const [here, there, top] = change.kind === 'gone' ? [from, to, fromTop] : [to, from, toTop]
    if (place.box[1] > (top.get(place.page) ?? 0) + 2) return true
    // The page is gone with all its words.
    const page = (change.old ? oldPage : newPage)?.get(place.page) ?? []
    if (textOf(page) === place.text) return true
    return !((here.get(place.text)?.length ?? 0) > 1 && there.has(place.text))
  })
  return { changes: kept, moved: dropped.size / 2 }
}

/** For each page of one file: the page of the other file that most of its words are on. */
export type Origin = ReadonlyMap<number, { readonly page: number; readonly still: number }>

export interface Wording {
  readonly changes: readonly WordChange[]
  /** Passages that stand on another line or page. */
  readonly moved: number
  /** New pages with places that were not compared, because a font does not say what its letters are. */
  readonly unread: readonly number[]
  readonly unreadOld: readonly number[]
  /** Words that belong to a change. */
  readonly told: ReadonlySet<Token>
}

/** A shorter rest of a passage says little when letters that cannot be read stand beside it. */
const leastPassage = 8

/** The reader gives this letter when a font does not say which one it draws. */
export const unknownLetter = '\uFFFD'
const isUnread = ({ text }: Word) => text.includes(unknownLetter)

/**
 * Leaves out the words that stand on a place that looks the same. A new or moved passage can begin
 * with the same words as the one that stood there before. It stays whole, as far as it can be read.
 */
function without(
  { old, new: next }: Sides,
  standing: ReadonlySet<Token | WordChange>,
  kept: ReadonlySet<Token>,
): Sides {
  const changed = (token: Token) => kept.has(token) || !standing.has(token)
  const left = { old: old.filter(changed), new: next.filter(changed) }
  const [all, rest] = [old.length + next.length, left.old.length + left.new.length]
  const readable = ![...old, ...next].some(isUnread)
  return readable && rest > all / 2 ? { old, new: next } : left
}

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

/** The words that are in both files. A change that moved to the start of a line changes the pairs. */
function partnersOf(
  hunks: readonly Hunk[],
  toNew: Int32Array,
  a: readonly Token[],
  b: readonly Token[],
) {
  const own = { old: new Uint8Array(a.length), new: new Uint8Array(b.length) }
  for (const hunk of hunks) {
    own.old.fill(1, ...hunk.old)
    own.new.fill(1, ...hunk.new)
  }
  const partners = new Map<Token, Token>()
  const link = (i: number, j: number) => {
    const [from, to] = [a[i], b[j]]
    if (from && to) partners.set(from, to).set(to, from)
    own.old[i] = 1
    own.new[j] = 1
  }
  for (const [i, j] of toNew.entries()) if (j >= 0 && !own.old[i] && !own.new[j]) link(i, j)
  const rest = Map.groupBy(
    [...b.keys()].filter((j) => !own.new[j]),
    (j) => b[j]?.text,
  )
  for (const [i, { text }] of a.entries()) {
    const j = own.old[i] ? undefined : rest.get(text)?.shift()
    if (j !== undefined) link(i, j)
  }
  return partners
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
  origin: Origin,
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

interface Vote {
  readonly old: number
  readonly new: number
  /** Words that are on both pages, and how many of them stand on the same place. */
  words: number
  still: number
}

function votesOf(a: readonly Token[], b: readonly Token[], toOld: Int32Array): Vote[] {
  const votes = new Map<string, Vote>()
  for (const [j, i] of toOld.entries()) {
    const [from, to] = [a[i], b[j]]
    if (!from || !to) continue
    const key = `${from.page} ${to.page}`
    const vote = votes.get(key) ?? { old: from.page, new: to.page, words: 0, still: 0 }
    votes.set(key, vote)
    vote.words++
    if (sameSpot(from.box, to.box)) vote.still++
  }
  return [...votes.values()]
}

const shareOf = ({ words, still }: Vote) => still / words

function originOf(votes: readonly Vote[], side: 'old' | 'new'): Origin {
  const best = new Map<number, Vote>()
  for (const vote of votes)
    if (vote.words > (best.get(vote[side])?.words ?? 0)) best.set(vote[side], vote)
  const other = side === 'new' ? 'old' : 'new'
  return new Map(
    [...best].map(([page, vote]) => [page, { page: vote[other], still: shareOf(vote) }]),
  )
}

/** Joins each page with one page of the other file. Words that stand still say the most. */
function pagesOf(votes: readonly Vote[]): Origin {
  const score = ({ words, still }: Vote) => words + 3 * still
  const apart = (vote: Vote) => Math.abs(vote.new - vote.old)
  const ranked = votes.toSorted(
    (a, b) => score(b) - score(a) || apart(a) - apart(b) || a.old + a.new - b.old - b.new,
  )
  const pages = new Map<number, { page: number; still: number }>()
  const taken = new Set<number>()
  for (const vote of ranked) {
    if (pages.has(vote.new) || taken.has(vote.old)) continue
    pages.set(vote.new, { page: vote.old, still: shareOf(vote) })
    taken.add(vote.old)
  }
  return pages
}

/** Fewer words in common say that the text of a page runs over to the next one. */
const leastWhole = 0.8

/** The old page of each new one that has the same text, so that the same titles belong to it. */
function wholePages(
  pages: Origin,
  votes: readonly Vote[],
  a: readonly Token[],
  b: readonly Token[],
  /** The pages of the new file, when both files have the same number of them. */
  even: readonly PageLines[],
) {
  const count = (tokens: readonly Token[]) => {
    const counts = new Map<number, number>()
    for (const { page } of tokens) counts.set(page, (counts.get(page) ?? 0) + 1)
    return counts
  }
  const [olds, news] = [count(a), count(b)]
  const whole = new Map<number, number>()
  for (const { old, new: page, words, still } of votes) {
    if (pages.get(page)?.page !== old) continue
    const all = Math.max(olds.get(old) ?? 0, news.get(page) ?? 0)
    if (still >= all / 2 || words >= leastWhole * all) whole.set(page, old)
  }
  // Pages with nothing but running lines belong together by their number.
  for (const { page } of even) if (!olds.has(page) && !news.has(page)) whole.set(page, page)
  return whole
}

type Both<T> = { readonly old: T; readonly new: T }

/** The words of two files, joined by their text. */
export interface Matched {
  readonly tokens: Both<readonly Token[]>
  /** The same word in the other file. */
  readonly partners: ReadonlyMap<Token, Token>
  /** Words without a partner. */
  readonly free: Both<readonly Token[]>
  /** Changes of the lines that come back on the pages. */
  readonly heads: readonly WordChange[]
  /** The old page for each new one. No page is there twice. */
  readonly pages: Origin
  /** The changes without the ones that stand on a place that looks the same in both files. */
  changes(standing: ReadonlySet<Token | WordChange>): Wording
}

/**
 * Joins the words of two files. A word that comes back can have several partners that fit, so the
 * two files are always compared in the same direction. The answer for the other one is its mirror.
 */
export function matchWords(old: readonly PageLines[], next: readonly PageLines[]): Matched {
  if (inOrder(old, next)) return joinedTexts(old, next)
  const { tokens, partners, free, heads, pages, changes } = joinedTexts(next, old)
  const seen = new Map(heads.map((head) => [mirrored(head), head]))
  return {
    tokens: { old: tokens.new, new: tokens.old },
    partners,
    free: { old: free.new, new: free.old },
    heads: [...seen.keys()],
    pages: new Map([...pages].map(([page, own]) => [own.page, { ...own, page }])),
    changes(standing) {
      const own = [...standing].map((item) => ('kind' in item ? (seen.get(item) ?? item) : item))
      const found = changes(new Set(own))
      return {
        ...found,
        changes: found.changes.map(mirrored),
        unread: found.unreadOld,
        unreadOld: found.unread,
      }
    },
  }
}

function joinedTexts(old: readonly PageLines[], next: readonly PageLines[]): Matched {
  const [before, after] = [running(old), running(next)]
  const [a, b] = [before.tokens, after.tokens]
  const linesOf = (pages: readonly PageLines[]) =>
    new Map(pages.map(({ page, lines }) => [page, lines]))
  const [oldPages, newPages] = [linesOf(old), linesOf(next)]
  const joins = alignPages(a, b)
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
  const votes = votesOf(a, b, toOld)
  const origin = originOf(votes, 'new')
  const still = unmoved(a, b, joins, origin)
  const hunks = merged(
    hunksOf(toNew, toOld).flatMap((hunk) => parted(trimmed(slid(hunk, a, b), a, b), a, b)),
    b,
  )
  const inside = (side: 'old' | 'new', at: number | undefined) =>
    at !== undefined && hunks.some((hunk) => hunk[side][0] <= at && at < hunk[side][1])
  const found = hunks.map(({ old: [i, j], new: [k, l] }) => ({
    old: a.slice(i, j).filter((_, n) => !inside('new', still.old.get(i + n))),
    new: b.slice(k, l).filter((_, n) => !inside('old', still.next.get(k + n))),
    pages: { old: (a[i] ?? a[i - 1])?.page, new: (b[k] ?? b[k - 1])?.page },
  }))
  const pageOf = {
    old: (token: Token) => token.page,
    new: (token: Token) => origin.get(token.page)?.page ?? token.page,
  }
  /** Words with letters that no font names, which can stand for any other word of the place. */
  const lost = {
    old: a.filter(isUnread).map((token) => ({ page: pageOf.old(token), box: token.box })),
    new: b.filter(isUnread).map((token) => ({ page: pageOf.new(token), box: token.box })),
  }
  const meetsLost = (token: Token, side: 'old' | 'new') =>
    lost[side === 'old' ? 'new' : 'old'].some((word) =>
      covers(word, pageOf[side](token), token.box),
    )
  const partners = partnersOf(hunks, toNew, a, b)
  for (const [i, j] of still.old) {
    const [from, to] = [a[i], b[j]]
    if (from && to) partners.set(from, to).set(to, from)
  }
  const back = originOf(votes, 'old')
  const pages = pagesOf(votes)
  const mateOf = matesOf([a, oldPages], [b, newPages], {
    old: new Map([...pages].map(([page, { page: from }]) => [from, page])),
    new: new Map([...pages].map(([page, { page: from }]) => [page, from])),
  })
  const { parts, kept, sure } = traded(found, partners, a, b, pageOf, mateOf)
  const headGroups = [
    ...runningChanges(before.heads, after.heads).map((change) => [change]),
    ...rowChanges(
      { ...before, pages: oldPages },
      { ...after, pages: newPages },
      wholePages(pages, votes, a, b, old.length === next.length ? next : []),
    ),
  ]
  const heads = headGroups.flat()
  const moved = movedCells(a, b, partners, pages, oldPages, newPages)
  const inCells = new Set(moved.flatMap((cell) => [...cell.old, ...cell.new]))
  const cells = moved.flatMap((cell): WordChange[] => {
    const [from, to] = [placeOf(cell.old), placeOf(cell.new)]
    const names = cellNames(cell, oldPages, newPages)
    return from && to ? [{ kind: 'cell', old: from, new: to, ...names }] : []
  })
  return {
    tokens: { old: a, new: b },
    partners,
    pages,
    free: { old: parts.flatMap((part) => part.old), new: parts.flatMap((part) => part.new) },
    heads,
    changes(standing) {
      const unread = { old: new Set<number>(), new: new Set<number>() }
      const missed = (pages: {
        readonly old?: number | undefined
        readonly new?: number | undefined
      }) => {
        if (pages.old) unread.old.add(pages.old)
        if (pages.new) unread.new.add(pages.new)
      }
      const told = new Set<Token>(inCells)
      const ofCells = new Set<WordChange>()
      const compared = (sides: Sides) => {
        const found = changesOf(sides, oldPages, newPages)
        if ([...sides.old, ...sides.new].every((token) => sure.has(token)))
          for (const change of found) ofCells.add(change)
        if (found.length) for (const token of [...sides.old, ...sides.new]) told.add(token)
        return found
      }
      const changes = parts.flatMap(({ pages, ...all }) => {
        const part = {
          old: all.old.filter((token) => !inCells.has(token)),
          new: all.new.filter((token) => !inCells.has(token)),
        }
        if (sameText(part.old, part.new)) return []
        const sides = without(part, standing, kept)
        const [one, two] = [joined(sides.old), joined(sides.new)]
        if ([one, two].some((text) => text.includes(unknownLetter))) {
          // These words do not look the same, so fitting letters are no proof.
          missed(pages)
          if (two.includes(unknownLetter) ? couldBe(two, one) : couldBe(one, two)) return []
          // One sign that no font names does not hide a long passage.
          const known = {
            old: sides.old.filter((token) => !isUnread(token)),
            new: sides.new.filter((token) => !isUnread(token)),
          }
          const more = Math.abs(known.old.length - known.new.length)
          return more >= leastPassage ? compared(known) : []
        }
        if (one && two) return compared(sides)
        // Letters that cannot be read can also stand in this place of the other file.
        const side = one ? 'old' : 'new'
        const known = sides[side].filter((token) => !meetsLost(token, side))
        if (known.length === sides[side].length) return compared(sides)
        missed(pages)
        if (known.length < leastPassage) return []
        return compared({ old: [], new: [], [side]: known })
      })
      const outer = headGroups.flatMap((group) => {
        const [first, ...more] = group.filter((head) => {
          if (standing.has(head)) return false
          if (![head.old, head.new].some((place) => place?.text.includes(unknownLetter)))
            return true
          missed({ old: head.old?.page, new: head.new?.page })
          return false
        })
        if (!first) return []
        return [more.length ? { ...first, times: more.length + 1 } : first]
      })
      const left = withoutMoves([...outer, ...changes, ...cells], a, b, { origin, back })
      return {
        changes: grouped(left.changes, ofCells),
        moved: movedParts(toOld).length + left.moved,
        unread: [...unread.new].sort((one, two) => one - two),
        unreadOld: [...unread.old].sort((one, two) => one - two),
        told,
      }
    },
  }
}
