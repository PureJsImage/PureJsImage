import type { Mate } from './grid.ts'
import type { Token } from './lines.ts'
import { type Move, moves } from './trades.ts'

interface Part {
  readonly old: readonly Token[]
  readonly new: readonly Token[]
  readonly pages: { readonly old?: number | undefined; readonly new?: number | undefined }
}

/** Two words this near stand on the same place, in pixels. */
const near = 6
const cell = 8
/** Near a word, so many pixels and such a share of the words tell that no row or line moved. */
const reach = 48
const leastCalm = 0.85
const leastAround = 3

/** True without a word right before or after it, as in a line of text. */
const isApart = ({ line: { words }, at, box: [x, , w, h] }: Token) =>
  words.every(({ box }, i) => i === at || Math.max(x - box[0] - box[2], box[0] - x - w) > h / 2)

/** Finds the word with the same text that stands on a place of a page. */
function placesOf(tokens: readonly Token[], pageOf: (token: Token) => number) {
  const key = (page: number, text: string, x: number, y: number) => `${page} ${x} ${y} ${text}`
  const at = ({ box: [x, y, , h] }: Token) =>
    [Math.floor(x / cell), Math.floor((y + h) / cell)] as const
  const places = new Map<string, Token>()
  for (const token of tokens) places.set(key(pageOf(token), token.text, ...at(token)), token)
  return (token: Token, page: number) => {
    const [x, y] = at(token)
    for (let dy = -1; dy <= 1; dy++)
      for (let dx = -1; dx <= 1; dx++) {
        const found = places.get(key(page, token.text, x + dx, y + dy))
        if (found && stands(found, token)) return found
      }
    return
  }
}

const stands = ({ box: [x, y, w, h] }: Token, { box: [u, v, t, k] }: Token) =>
  Math.abs(x - u) < Math.max(2, Math.min(near, w / 2, t / 2)) && Math.abs(y + h - v - k) < near

/**
 * Tells how the words around a word stand. `calm`: nearly all of them, or the other words of its row
 * and above all its name, are where they were in the other file. Text that moved down can have an
 * equal word on any place. `still`: not one line around the word moved.
 */
function rowsAround(tokens: readonly Token[], stood: (token: Token) => boolean) {
  const middle = ({ box }: Token) => box[1] + box[3] / 2
  const bands = Map.groupBy(tokens, (token) => `${token.page} ${Math.round(middle(token) / cell)}`)
  const rows = new Map<string, ReturnType<typeof countRow>>()
  const countRow = (page: number, band: number) => {
    const on = [-1, 0, 1].flatMap((by) => bands.get(`${page} ${band + by}`) ?? [])
    let [around, stand] = [0, 0]
    for (let by = -reach / cell; by <= reach / cell; by++)
      for (const other of bands.get(`${page} ${band + by}`) ?? []) {
        around++
        if (stood(other)) stand++
      }
    const first = on.toSorted((a, b) => a.box[0] - b.box[0]).slice(0, 2)
    return { first, still: on.filter(stood).length, all: on.length, around, stand }
  }
  const rowOf = (token: Token) => {
    const band = Math.round(middle(token) / cell)
    const key = `${token.page} ${band}`
    const row = rows.get(key) ?? countRow(token.page, band)
    rows.set(key, row)
    return row
  }
  return {
    calm(token: Token) {
      const row = rowOf(token)
      const own = stood(token) ? 1 : 0
      if (row.around > leastAround && row.stand - own > leastCalm * (row.around - 1)) return true
      const name = row.first.find((other) => other !== token)
      const still = row.still - own
      return !!name && stood(name) && still >= (row.all - 1) / 3
    },
    still(token: Token) {
      const { still, all, around, stand } = rowOf(token)
      // The word itself, and the one that took its place.
      return (
        stand >= Math.min(3, around - 2) && stand > leastCalm * (around - 2) && still >= all - 2
      )
    },
  }
}

/**
 * Of equal words, such as the marks of a table, the order of the text can leave over one that stands
 * where it was before. Gives the place in its stead that has no such word in the other file. A changed
 * cell of a table becomes a part of its own.
 */
export function traded(
  parts: readonly Part[],
  partners: Map<Token, Token>,
  a: readonly Token[],
  b: readonly Token[],
  pageOf: { readonly old: (token: Token) => number; readonly new: (token: Token) => number },
  mateOf: (token: Token, side: 'old' | 'new') => Mate,
): {
  readonly parts: Part[]
  readonly sure: ReadonlySet<Token>
  readonly moved: readonly Move[]
  readonly calm: {
    readonly old: (token: Token) => boolean
    readonly new: (token: Token) => boolean
  }
} {
  const inParts = {
    old: new Set(parts.flatMap((part) => part.old)),
    new: new Set(parts.flatMap((part) => part.new)),
  }
  const free = { old: new Set(inParts.old), new: new Set(inParts.new) }
  const place = { old: placesOf(b, pageOf.new), new: placesOf(a, pageOf.old) }
  const queue = { old: [] as Token[], new: [] as Token[] }
  const stood = {
    old: (token: Token) => !!place.old(token, pageOf.old(token)),
    new: (token: Token) => !!place.new(token, pageOf.new(token)),
  }
  const rows = { old: rowsAround(a, stood.old), new: rowsAround(b, stood.new) }
  const cells = new Map<string, { old: Token[]; new: Token[] }>()
  const sure = new Set<Token>()
  const leave = (token: Token, side: 'old' | 'new') => {
    free[side].add(token)
    queue[side].push(token)
  }
  for (const [side, other, tokens] of [
    ['old', 'new', a],
    ['new', 'old', b],
  ] as const)
    for (const token of tokens) {
      const mate = mateOf(token, side)
      const partner = partners.get(token)
      // A row whose name has a partner went to another page.
      const label = mate.label?.some((word) => partners.has(word))
      // Programs set spaces in other ways, so one of them can seem to have other cells.
      const same = stood[side](token) && rows[side].calm(token)
      if (mate.changed && !label && !same) {
        const key = `${pageOf[side](token)}\n${mate.changed}`
        const cell = cells.get(key) ?? { old: [], new: [] }
        cells.set(key, cell)
        for (const word of [...(cell[side].length ? [] : (mate.label ?? [])), token]) {
          cell[side].push(word)
          sure.add(word)
          leave(word, side)
        }
        if (!partner) continue
        partners.delete(token)
        partners.delete(partner)
        leave(partner, other)
      } else if (!partner) {
        free[side].add(token)
        if (mate.token || rows[side].calm(token)) queue[side].push(token)
      }
    }
  for (const [own, other] of [
    ['old', 'new'],
    ['new', 'old'],
  ] as const)
    for (let token = queue[own].pop(); token; token = queue[own].pop()) {
      if (sure.has(token) || !free[own].has(token)) continue
      const mate = mateOf(token, own).token
      const there = mate ?? place[own](token, pageOf[own](token))
      if (!there || sure.has(there)) continue
      const loser = partners.get(there)
      const stays = loser && pageOf[own](loser) === pageOf[other](there) && stands(loser, there)
      if (loser && !mate && (stays || !rows[own].calm(loser))) continue
      if (loser && mateOf(there, other).token === loser) continue
      partners.set(token, there).set(there, token)
      free[own].delete(token)
      free[other].delete(there)
      if (!loser) continue
      partners.delete(loser)
      leave(loser, own)
    }
  // Two equal words that both stand still belong together.
  for (const token of a) {
    const [partner, there] = [partners.get(token), place.old(token, pageOf.old(token))]
    const other = there && partners.get(there)
    if (!partner || !other || partner === there || !rows.old.calm(token)) continue
    if (mateOf(token, 'old').token === partner || mateOf(there, 'new').token === other) continue
    partners.set(token, there).set(there, token).set(other, partner).set(partner, other)
  }
  const alone = (side: 'old' | 'new') => (token: Token) =>
    !stood[side](token) && rows[side].still(token) && isApart(token)
  const { pairs, single } = moves(a, partners, pageOf, { old: alone('old'), new: alone('new') })
  for (const pair of pairs)
    for (const token of [pair.old, pair.new]) {
      free.old.delete(token)
      free.new.delete(token)
      const partner = partners.get(token)
      if (partner) partners.delete(partner)
      partners.delete(token)
    }
  const rest = (tokens: readonly Token[], side: 'old' | 'new') =>
    tokens.filter((token) => free[side].has(token) && !sure.has(token))
  /** Words that no part had before, with the ones that follow each other together. */
  const more = (side: 'old' | 'new') => {
    const runs: Token[][] = []
    let last = -2
    for (const [i, token] of (side === 'old' ? a : b).entries()) {
      if (!free[side].has(token) || sure.has(token) || inParts[side].has(token)) continue
      if (i === last + 1) runs.at(-1)?.push(token)
      else runs.push([token])
      last = i
    }
    return runs.map((run) => ({ old: [], new: [], [side]: run, pages: { [side]: run[0]?.page } }))
  }
  // In the order of the new text, and then what is gone.
  const order = new Map([...b, ...a].map((token, i) => [token, i]))
  const orderOf = (part: Part) => {
    const [first] = part.new.length ? part.new : part.old
    return first ? (order.get(first) ?? 0) : 0
  }
  return {
    parts: [
      ...parts.map((part) => ({
        ...part,
        old: rest(part.old, 'old'),
        new: rest(part.new, 'new'),
      })),
      ...[...cells.values()].map((cell) => ({
        ...cell,
        pages: { old: cell.old[0]?.page, new: cell.new[0]?.page },
      })),
      ...pairs.map((pair) => ({
        old: [pair.old],
        new: [pair.new],
        pages: { old: pair.old.page, new: pair.new.page },
      })),
      ...more('old'),
      ...more('new'),
    ]
      .filter((part) => part.old.length || part.new.length)
      .sort((one, two) => orderOf(one) - orderOf(two)),
    sure,
    moved: single,
    calm: { old: rows.old.calm, new: rows.new.calm },
  }
}
