import { type Hunk, hunksOf, movedParts } from './align.ts'
import { otherCaption } from './captions.ts'
import { cellNames, movedCells } from './cellmoves.ts'
import { changesOf, grouped, joined, placeOf, type Sides } from './entries.ts'
import { matesOf } from './grid.ts'
import { joinLines, merged, parted, settle, slid, trimmed } from './hunks.ts'
import { sameText } from './letters.ts'
import { type PageLines, type Token, textOf, type Word } from './lines.ts'
import { inOrder, mirrored } from './mirror.ts'
import { type Origin, originOf, pagesOf, type Vote, votesOf, wholePages } from './origin.ts'
import type { Box } from './places.ts'
import { rowChanges, running, runningChanges, sideTitles } from './running.ts'
import { alignPages } from './titles.ts'
import { traded } from './trade.ts'
import type { WordChange } from './types.ts'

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
function without({ old, new: next }: Sides, standing: ReadonlySet<Token | WordChange>): Sides {
  const changed = (token: Token) => !standing.has(token)
  const left = { old: old.filter(changed), new: next.filter(changed) }
  const [all, rest] = [old.length + next.length, left.old.length + left.new.length]
  const readable = ![...old, ...next].some(isUnread)
  return readable && rest > all / 2 ? { old, new: next } : left
}

/** True when the known letters of the pattern stand in the text in the same order. */
export function couldBe(pattern: string, text: string) {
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

/** True for two words of lines that stand equally high, whatever font they have. */
const level = ({ box: [, y, , h] }: Token, { box: [, v, , k] }: Token) =>
  Math.abs(y + h - v - k) < Math.max(10, 0.6 * h, 0.6 * k)

/**
 * Words without a partner whose line stands higher or lower in the other file, as most of its other
 * words tell. An equal word on the old place belongs to another sentence.
 */
function leftBehind(
  own: readonly Token[],
  other: readonly Token[],
  partner: Int32Array,
  samePage: (one: Token, two: Token) => boolean,
) {
  const found: Token[] = []
  for (const [at, token] of own.entries()) {
    if (partner[at] !== -1) continue
    let left = 0
    for (const step of [-1, 1])
      for (let i = at + step; own[i]?.line === token.line; i += step) {
        const [word, twin] = [own[i], other[partner[i] ?? -1]]
        if (word && twin && !isUnread(word))
          left += samePage(word, twin) && level(word, twin) ? -1 : 1
      }
    if (left > 0) found.push(token)
  }
  return found
}

/** Words that stand in the same place on the page as before, whatever order the file has them in. */
function unmoved(
  a: readonly Token[],
  b: readonly Token[],
  { toNew, toOld }: { readonly toNew: Int32Array; readonly toOld: Int32Array },
  origin: Origin,
  left: ReadonlySet<Token>,
) {
  const free = Map.groupBy(
    [...a.entries()].flatMap(([i, token]) => (toNew[i] !== -1 || left.has(token) ? [] : [i])),
    (i) => `${a[i]?.page} ${a[i]?.text}`,
  )
  const [old, next] = [new Map<number, number>(), new Map<number, number>()]
  for (const [j, token] of b.entries()) {
    if (toOld[j] !== -1 || left.has(token)) continue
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

type Both<T> = { readonly old: T; readonly new: T }

/** The words of two files, joined by their text. */
export interface Matched {
  readonly tokens: Both<readonly Token[]>
  /** The same word in the other file. */
  readonly partners: ReadonlyMap<Token, Token>
  /** Words without a partner. */
  readonly free: Both<readonly Token[]>
  /** Changed words of tables, by the name of the row and the heading. */
  readonly sure: ReadonlySet<Token>
  /** True where the words around a word stand on their old places. */
  readonly calm: Both<(token: Token) => boolean>
  /** Words without a partner in a line that stands on another place in the other file. */
  readonly left: ReadonlySet<Token>
  /** Titles at the side of a page, which stand above the text in the other file. */
  readonly sideways: ReadonlySet<Token>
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
export function matchWords(
  old: readonly PageLines[],
  next: readonly PageLines[],
  /** Pages that have words in common which are not in these lines. */
  votes: readonly Vote[] = [],
): Matched {
  if (inOrder(old, next)) return joinedTexts(old, next, votes)
  const matched = joinedTexts(
    next,
    old,
    votes.map((vote) => ({ ...vote, old: vote.new, new: vote.old })),
  )
  const { tokens, partners, free, sure, calm, heads, pages, changes } = matched
  const seen = new Map(heads.map((head) => [mirrored(head), head]))
  return {
    tokens: { old: tokens.new, new: tokens.old },
    partners,
    free: { old: free.new, new: free.old },
    sure,
    calm: { old: calm.new, new: calm.old },
    left: matched.left,
    sideways: matched.sideways,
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

function joinedTexts(
  old: readonly PageLines[],
  next: readonly PageLines[],
  more: readonly Vote[],
): Matched {
  const before = running(old, running(next).heads)
  const after = running(next, before.heads)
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
  const votes = votesOf(a, b, toOld, more)
  const origin = originOf(votes, 'new')
  const pageOf = {
    old: (token: Token) => token.page,
    new: (token: Token) => origin.get(token.page)?.page ?? token.page,
  }
  const left = new Set([
    ...leftBehind(a, b, toNew, (one, two) => one.page === pageOf.new(two)),
    ...leftBehind(b, a, toOld, (one, two) => pageOf.new(one) === two.page),
  ])
  const still = unmoved(a, b, joins, origin, left)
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
  const { parts, sure, calm, moved: single } = traded(found, partners, a, b, pageOf, mateOf)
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
    free: {
      old: [...parts, ...single].flatMap((part) => part.old),
      new: [...parts, ...single].flatMap((part) => part.new),
    },
    sure,
    calm,
    left,
    sideways: new Set([
      ...sideTitles(a, after.rows, (page) => back.get(page)?.page),
      ...sideTitles(b, before.rows, (page) => origin.get(page)?.page),
    ]),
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
        const sides = without(part, standing)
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
      const away = single.filter(
        (move) => ![move.old, move.new].some((token) => standing.has(token) || inCells.has(token)),
      )
      const rest = withoutMoves([...outer, ...changes, ...cells], a, b, { origin, back })
      return {
        changes: grouped(rest.changes, ofCells),
        moved: Math.max(movedParts(toOld).length + rest.moved, away.length),
        unread: [...unread.new].sort((one, two) => one - two),
        unreadOld: [...unread.old].sort((one, two) => one - two),
        told,
      }
    },
  }
}
