import type { Token } from './lines.ts'

/** When more words of a page moved, its text was set in another way. */
const mostMoves = 40

/** A word that stands on another place of the same page. */
export interface Move {
  readonly old: Token
  readonly new: Token
}

const meets = ([x, y, w, h]: Token['box'], [u, v, t, k]: Token['box']) =>
  Math.min(x + w, u + t) > Math.max(x, u) && Math.min(y + h, v + k) > Math.max(y, v) + 1

/**
 * Words that went to another place of the page while the words around both places stand still, such
 * as two names of a map that changed their places. Running text moves its words by whole lines.
 */
export function moves(
  a: readonly Token[],
  partners: ReadonlyMap<Token, Token>,
  pageOf: { readonly old: (token: Token) => number; readonly new: (token: Token) => number },
  /** True for a word that is not where it was, while the words around it are. */
  alone: { readonly old: (token: Token) => boolean; readonly new: (token: Token) => boolean },
): { readonly pairs: readonly Move[]; readonly single: readonly Move[] } {
  const moved = a.flatMap((token): Move[] => {
    const partner = partners.get(token)
    return partner &&
      pageOf.new(partner) === token.page &&
      !meets(token.box, partner.box) &&
      alone.old(token) &&
      alone.new(partner)
      ? [{ old: token, new: partner }]
      : []
  })
  const pairs: Move[] = []
  const single: Move[] = []
  for (const own of Map.groupBy(moved, (move) => move.old.page).values()) {
    if (own.length > mostMoves) continue
    for (const { old } of own) {
      const there = own.find((other) => meets(other.new.box, old.box))
      if (there) pairs.push({ old, new: there.new })
    }
    const placed = new Set(pairs.flatMap((pair) => [pair.old, pair.new]))
    single.push(...own.filter((move) => !placed.has(move.old) || !placed.has(move.new)))
  }
  return { pairs, single }
}
