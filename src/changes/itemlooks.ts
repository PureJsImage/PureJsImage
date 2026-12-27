import type { FigureItem } from './figures.ts'
import type { Matcher } from './matcher.ts'
import { isValue, keyOf } from './names.ts'
import type { Product, Products } from './products.ts'

/** Two places of products in two editions differ by less. */
const nearby = 24

const wordsOf = ({ lines }: Product) => lines.flatMap(({ words }) => words)

/** The only line with a price, such as `USD 43.74`. */
function priceOf({ product }: FigureItem) {
  const prices = product?.lines.filter(({ words }) => words.some(isValue)) ?? []
  return prices.length === 1 ? keyOf(prices[0]?.words ?? []) : undefined
}

/** The share of the words that both products have. */
function common(one: Product, two: Product) {
  const left = wordsOf(two).map(({ text }) => text)
  const all = Math.max(wordsOf(one).length, left.length)
  let shared = 0
  for (const { text } of wordsOf(one)) {
    const at = left.indexOf(text)
    if (at < 0) continue
    left.splice(at, 1)
    shared++
  }
  return all ? shared / all : 1
}

const onePlace = (one: FigureItem, two: FigureItem) =>
  one.page === two.page &&
  Math.abs(one.box[0] - two.box[0]) < nearby &&
  Math.abs(one.box[1] - two.box[1]) < nearby

/** Products that stay on their places, so that a place says which product it is. */
function placesStay({ old, partners }: Products) {
  let [stay, all] = [0, 0]
  for (const one of old) {
    const two = partners.get(one)
    if (!two) continue
    all++
    const still =
      one.page === two.page &&
      Math.abs(one.figure.box[0] - two.figure.box[0]) < nearby &&
      Math.abs(one.figure.box[1] - two.figure.box[1]) < nearby
    if (still) stay++
  }
  return all > 3 && stay > 0.8 * all
}

interface Alike {
  readonly one: FigureItem
  readonly two: FigureItem
  /** Higher when more of the words are equal. */
  readonly score: number
}

/** Groups by a key, and leaves out what has none. */
function grouped<K>(items: readonly FigureItem[], keyFor: (item: FigureItem) => K | undefined) {
  const groups = new Map<K, FigureItem[]>()
  for (const item of items) {
    const key = keyFor(item)
    if (key === undefined) continue
    const group = groups.get(key)
    if (group) group.push(item)
    else groups.set(key, [item])
  }
  return groups
}

/**
 * Says if another free pair with one of the two pictures is as good. `alike` starts with the best
 * pairs, and a picture that got its partner never becomes free again.
 */
function rivalsIn(alike: readonly Alike[], isFree: (item: FigureItem) => boolean) {
  const lists = new Map<FigureItem, { readonly pairs: Alike[]; start: number }>()
  for (const pair of alike)
    for (const item of [pair.one, pair.two]) {
      const list = lists.get(item)
      if (list) list.pairs.push(pair)
      else lists.set(item, { pairs: [pair], start: 0 })
    }
  const isOpen = ({ one, two }: Alike) => isFree(one) && isFree(two)
  const hasRival = (item: FigureItem, own: Alike) => {
    const list = lists.get(item)
    if (!list) return false
    const { pairs } = list
    for (let first = pairs[list.start]; first && !isOpen(first); first = pairs[list.start])
      list.start++
    for (let i = list.start; i < pairs.length; i++) {
      const pair = pairs[i]
      if (!pair || pair.score <= own.score - 0.01) return false
      if (pair !== own && isOpen(pair)) return true
    }
    return false
  }
  return (pair: Alike) => hasRival(pair.one, pair) || hasRival(pair.two, pair)
}

/**
 * Pairs the products that no line names. First those with equal words or an equal price, then those
 * that look alike, and last those on the same place. Pairs whose pictures differ can be two products,
 * so they go into `doubt`.
 */
export async function pairByLooks(
  products: Products,
  olds: readonly FigureItem[],
  news: readonly FigureItem[],
  matcher: Matcher<FigureItem>,
) {
  const { partners, doubt } = products
  const isFree = ({ product }: FigureItem) => !!product && !product.name && !partners.has(product)
  const [before, after] = [olds.filter(isFree), news.filter(isFree)]
  if (!before.length || !after.length) return
  const join = (one: FigureItem, two: FigureItem, sure: boolean) => {
    if (!one.product || !two.product) return
    partners.set(one.product, two.product).set(two.product, one.product)
    if (!sure) doubt.add(one.product).add(two.product)
  }
  const alike: Alike[] = []
  const looksLike = new Map<FigureItem, ReadonlySet<FigureItem>>()
  for (const two of after) {
    const found = await matcher.alike(two, before)
    looksLike.set(two, new Set(found))
    for (const one of found)
      if (one.product && two.product) {
        const score = common(one.product, two.product) + (onePlace(one, two) ? 0.01 : 0)
        alike.push({ one, two, score })
      }
  }
  /** Joins two products when each is the only free one of its file with this key. */
  const joinEqual = (keyFor: (item: FigureItem) => string | undefined) => {
    const [from, to] = [before, after].map((items) => grouped(items.filter(isFree), keyFor))
    for (const [key, [two, ...twins]] of to ?? []) {
      const [one, ...others] = from?.get(key) ?? []
      if (one && two && !others.length && !twins.length && /\d/u.test(key))
        join(one, two, !!looksLike.get(two)?.has(one))
    }
  }
  // The price is the same, but the picture may be another one. Two products can trade pictures.
  joinEqual(({ product }) => (product ? keyOf(wordsOf(product)) : ''))
  joinEqual(priceOf)
  alike.sort((a, b) => b.score - a.score)
  const hasRival = rivalsIn(alike, isFree)
  // Several products can show one picture. Then the words have to say which one it is.
  for (const pair of alike)
    if (isFree(pair.one) && isFree(pair.two) && !hasRival(pair)) join(pair.one, pair.two, true)
  if (placesStay(products)) {
    const onPage = grouped(before.filter(isFree), ({ page }) => page)
    for (const two of after) {
      if (!isFree(two)) continue
      const one = onPage.get(two.page)?.find((item) => isFree(item) && onePlace(item, two))
      if (one?.product && two.product && common(one.product, two.product) >= 0.5)
        join(one, two, false)
    }
  }
  // What is left on both sides can be a new product or one with another picture and price.
  const last = [before.filter(isFree), after.filter(isFree)] as const
  if (last[0].length && last[1].length)
    for (const { product } of [...last[0], ...last[1]]) if (product) doubt.add(product)
}
