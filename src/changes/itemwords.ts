import { placeOf } from './entries.ts'
import { compareRows, rowChange } from './itemlines.ts'
import { sameSpot, type Token } from './lines.ts'
import type { Vote } from './origin.ts'
import type { Product, Products } from './products.ts'
import type { WordChange } from './types.ts'
import { couldBe, type Matched, unknownLetter } from './wording.ts'
import { brokenLines } from './wraps.ts'

type Row = readonly Token[]
interface Entry {
  readonly change: WordChange
  readonly product: Product
  readonly old: Row
  readonly new: Row
  /** The product stands elsewhere now, so its old place says nothing. */
  readonly moved: boolean
}

const nearby = 24
const isMoved = (one: Product, two: Product) =>
  one.figure.box.some((v, i) => Math.abs(v - (two.figure.box[i] ?? 0)) > nearby)

/** The words of each line. A line that the writer broke into two is one again. */
function rowsIn(items: readonly Product[]) {
  const goesOn = brokenLines(items)
  return ({ lines, page }: Product): Row[] => {
    const rows: Token[][] = []
    for (const [i, line] of lines.entries()) {
      const before = lines[i - 1]
      const row = line.words.map((word, at) => ({ ...word, page, line, at }))
      if (before && goesOn(before, line)) rows.at(-1)?.push(...row)
      else rows.push(row)
    }
    return rows
  }
}

const text = (row: Row) => row.map((token) => token.text).join('')
const isUnread = (row: Row) => row.some((token) => token.text.includes(unknownLetter))

/** The words of all products, compared product by product. */
export class ItemWords {
  readonly #entries: Entry[] = []
  readonly #links: (readonly [Token, Token])[] = []
  readonly #tokens: { old: Token[]; new: Token[] } = { old: [], new: [] }
  readonly #unread: { old: Set<number>; new: Set<number> } = { old: new Set(), new: new Set() }
  /** How many words each pair of pages has in common. */
  readonly votes: readonly Vote[]
  /** The product that a change belongs to. */
  readonly owners = new Map<WordChange, Product>()

  constructor({ old, new: news, partners }: Products) {
    const [oldRows, newRows] = [rowsIn(old), rowsIn(news)]
    for (const product of old) {
      const partner = partners.get(product)
      const rows = oldRows(product)
      this.#tokens.old.push(...rows.flat())
      if (!partner) {
        this.#whole(product, rows, 'gone')
        continue
      }
      const others = newRows(partner)
      this.#tokens.new.push(...others.flat())
      this.#pair(partner, rows, others, isMoved(product, partner) || product.page !== partner.page)
    }
    for (const product of news) {
      if (partners.has(product)) continue
      const rows = newRows(product)
      this.#tokens.new.push(...rows.flat())
      this.#whole(product, rows, 'new')
    }
    const votes = new Map<string, Vote>()
    for (const [from, to] of this.#links) {
      const key = `${from.page} ${to.page}`
      const vote = votes.get(key) ?? { old: from.page, new: to.page, words: 0, still: 0 }
      votes.set(key, vote)
      vote.words++
      if (sameSpot(from.box, to.box)) vote.still++
    }
    this.votes = [...votes.values()]
  }

  #add(product: Product, change: WordChange, old: Row, next: Row, moved = false) {
    this.#entries.push({ change, product, old, new: next, moved })
    this.owners.set(change, product)
  }

  /** A new or lost product is one change. */
  #whole(product: Product, rows: readonly Row[], kind: 'new' | 'gone', moved = false) {
    const all = rows.flat()
    const place = placeOf(all)
    if (!place) return
    const change = {
      kind,
      [kind === 'new' ? 'new' : 'old']: place,
      ...(product.name ? { near: product.name } : {}),
      ...(rows.length > 1 ? { lines: rows.length } : {}),
    }
    this.#add(product, change, kind === 'gone' ? all : [], kind === 'new' ? all : [], moved)
  }

  #pair(partner: Product, olds: readonly Row[], news: readonly Row[], moved: boolean) {
    const { links, changed, gone, added } = compareRows(olds, news)
    this.#links.push(...links)
    for (const rows of changed) {
      if (isUnread(rows.old) || isUnread(rows.new)) {
        const [one, two] = [text(rows.old), text(rows.new)]
        for (const token of rows.old) this.#unread.old.add(token.page)
        for (const token of rows.new) this.#unread.new.add(token.page)
        if (isUnread(rows.new) ? couldBe(two, one) : couldBe(one, two)) continue
      }
      for (const change of rowChange(rows, partner.name))
        this.#add(partner, change, rows.old, rows.new, moved)
    }
    for (const row of gone) this.#whole(partner, [row], 'gone', moved)
    for (const row of added) this.#whole(partner, [row], 'new', moved)
  }

  /** Adds the words of the products to those of the other text. */
  joined(matched: Matched): Matched {
    const partners = new Map(matched.partners)
    for (const [from, to] of this.#links) {
      partners.set(from, to)
      partners.set(to, from)
    }
    const own = new Set<Token>([...this.#tokens.old, ...this.#tokens.new])
    const { calm } = matched
    return {
      ...matched,
      tokens: {
        old: [...matched.tokens.old, ...this.#tokens.old],
        new: [...matched.tokens.new, ...this.#tokens.new],
      },
      partners,
      free: {
        old: [...matched.free.old, ...this.#entries.flatMap((entry) => entry.old)],
        new: [...matched.free.new, ...this.#entries.flatMap((entry) => entry.new)],
      },
      calm: {
        old: (token) => own.has(token) || calm.old(token),
        new: (token) => own.has(token) || calm.new(token),
      },
      changes: (standing) => {
        const found = matched.changes(standing)
        const left = this.#entries.filter(
          ({ moved, old, new: next }) =>
            moved || ![...old, ...next].every((token) => standing.has(token)),
        )
        const sorted = (one: readonly number[], two: ReadonlySet<number>) =>
          [...new Set([...one, ...two])].sort((a, b) => a - b)
        return {
          ...found,
          changes: [...found.changes, ...left.map(({ change }) => change)],
          unread: sorted(found.unread, this.#unread.new),
          unreadOld: sorted(found.unreadOld, this.#unread.old),
          told: new Set([...found.told, ...left.flatMap((entry) => [...entry.old, ...entry.new])]),
        }
      },
    }
  }
}
