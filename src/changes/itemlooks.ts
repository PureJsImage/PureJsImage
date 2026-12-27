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
  const free = (items: readonly FigureItem[]) =>
    items.filter(({ product }) => product && !product.name && !partners.has(product))
  const join = (one: FigureItem, two: FigureItem, sure: boolean) => {
    if (!one.product || !two.product) return
    partners.set(one.product, two.product).set(two.product, one.product)
    if (!sure) doubt.add(one.product).add(two.product)
  }
  const [before, after] = [free(olds), free(news)]
  if (!before.length || !after.length) return
  const alike: { one: FigureItem; two: FigureItem; score: number }[] = []
  for (const two of after)
    for (const one of await matcher.alike(two, before))
      if (one.product && two.product)
        alike.push({
          one,
          two,
          score: common(one.product, two.product) + (onePlace(one, two) ? 0.01 : 0),
        })
  const text = ({ product }: FigureItem) => (product ? keyOf(wordsOf(product)) : '')
  const looksLike = new Set(
    alike.map(({ one, two }) => `${olds.indexOf(one)} ${news.indexOf(two)}`),
  )
  const joinEqual = (keyFor: (item: FigureItem) => string | undefined) => {
    for (const two of free(news)) {
      const key = keyFor(two)
      if (!key || !/\d/u.test(key)) continue
      const [equal, twins] = [free(olds), free(news)].map((items) =>
        items.filter((item) => keyFor(item) === key),
      )
      const [one] = equal ?? []
      if (one && equal?.length === 1 && twins?.length === 1)
        join(one, two, looksLike.has(`${olds.indexOf(one)} ${news.indexOf(two)}`))
    }
  }
  // The price is the same, but the picture may be another one. Two products can trade pictures.
  joinEqual(text)
  joinEqual(priceOf)
  alike.sort((a, b) => b.score - a.score)
  for (const { one, two, score } of alike) {
    if (!free([one]).length || !free([two]).length) continue
    // Several products can show one picture. Then the words have to say which one it is.
    const rivals = alike.filter(
      (pair) =>
        (pair.one === one) !== (pair.two === two) &&
        free([pair.one]).length &&
        free([pair.two]).length &&
        pair.score > score - 0.01,
    )
    if (!rivals.length) join(one, two, true)
  }
  if (placesStay(products))
    for (const two of free(news)) {
      const one = free(olds).find((item) => onePlace(item, two))
      if (one?.product && two.product && common(one.product, two.product) >= 0.5)
        join(one, two, false)
    }
  // What is left on both sides can be a new product or one with another picture and price.
  const last = [free(olds), free(news)] as const
  if (last[0].length && last[1].length)
    for (const { product } of [...last[0], ...last[1]]) if (product) doubt.add(product)
}
