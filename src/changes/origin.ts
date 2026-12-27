import { type PageLines, sameSpot, type Token } from './lines.ts'

/** For each page of one file: the page of the other file that most of its words are on. */
export type Origin = ReadonlyMap<number, { readonly page: number; readonly still: number }>

export interface Vote {
  readonly old: number
  readonly new: number
  /** Words that are on both pages, and how many of them stand on the same place. */
  words: number
  still: number
}

export function votesOf(
  a: readonly Token[],
  b: readonly Token[],
  toOld: Int32Array,
  /** Votes of words that are compared elsewhere. */
  more: readonly Vote[],
): Vote[] {
  const votes = new Map(more.map((vote) => [`${vote.old} ${vote.new}`, { ...vote }]))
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

export function originOf(votes: readonly Vote[], side: 'old' | 'new'): Origin {
  const best = new Map<number, Vote>()
  for (const vote of votes)
    if (vote.words > (best.get(vote[side])?.words ?? 0)) best.set(vote[side], vote)
  const other = side === 'new' ? 'old' : 'new'
  return new Map(
    [...best].map(([page, vote]) => [page, { page: vote[other], still: shareOf(vote) }]),
  )
}

/** Joins each page with one page of the other file. Words that stand still say the most. */
export function pagesOf(votes: readonly Vote[]): Origin {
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
export function wholePages(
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
