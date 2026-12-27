import type { FigureItem, Version } from './figures.ts'
import type { Outcome } from './matcher.ts'
import type { Product, Products } from './products.ts'
import type { FigureChange, ItemCounts, ItemState, WordChange } from './types.ts'

const noName =
  'No line names this picture in both files, so it can be another one or the same one with changes. Look at both pages.'

const goneOf = (old: FigureItem, unsure: boolean): Outcome<FigureItem>[] => [
  unsure ? { verdict: 'unclear', reason: noName, old } : { verdict: 'gone', old },
]

/**
 * Two products with their own names stay two, also when they show one photo. Without a name, another
 * picture can belong to another product.
 */
export function outcomesOf(
  outcomes: readonly Outcome<FigureItem>[],
  { partners, doubt }: Products,
): Outcome<FigureItem>[] {
  return outcomes.flatMap((outcome): Outcome<FigureItem>[] => {
    const { old, new: next, verdict } = outcome
    const [one, two] = [old?.product, next?.product]
    if (old && next && one && two && partners.get(two) !== one)
      return [
        doubt.has(two)
          ? { verdict: 'unclear', reason: noName, new: next, was: old }
          : { verdict: 'new', new: next, was: old },
        ...(partners.has(one) ? [] : goneOf(old, doubt.has(one))),
      ]
    const own = two ?? one
    if (own && doubt.has(own) && verdict !== 'same' && verdict !== 'moved')
      return [{ ...outcome, verdict: 'unclear', reason: noName }]
    return [outcome]
  })
}

const otherPicture = new Set(['edited', 'other', 'mirrored', 'turned'])

/** What happened to each product, with its words and its picture together. */
export function countItems(
  { old, new: news, partners, doubt }: Products,
  figures: readonly FigureChange[],
  words: readonly WordChange[],
  owners: ReadonlyMap<WordChange, Product>,
  [one, two]: readonly [Version, Version],
): ItemCounts {
  const keyOf = (page: number, box: readonly number[]) => `${page} ${box.map(Math.round)}`
  const found = new Map<Product, FigureChange>()
  for (const [side, { items }] of [
    ['old', one],
    ['new', two],
  ] as const) {
    const byPlace = new Map(items.map((item) => [keyOf(item.page, item.box), item.product]))
    for (const figure of figures) {
      const place = figure[side]
      const product = place && byPlace.get(keyOf(place.page, place.box))
      if (product) found.set(product, figure)
    }
  }
  const changed = new Set(words.map((change) => owners.get(change)))
  const counts: Partial<Record<ItemState, number>> = {}
  const add = (state: ItemState) => {
    counts[state] = (counts[state] ?? 0) + 1
  }
  // Products without a name and a partner can be the same ones in both files.
  const alone = (items: readonly Product[]) =>
    items.filter((product) => !partners.has(product) && doubt.has(product)).length
  for (let i = Math.max(alone(old), alone(news)); i > 0; i--) add('unclear')
  for (const product of news) {
    const partner = partners.get(product)
    if (!partner) {
      if (!doubt.has(product)) add('new')
      continue
    }
    const verdict = found.get(product)?.verdict ?? 'same'
    const [text, picture] = [changed.has(product), otherPicture.has(verdict)]
    if (verdict === 'unclear') add('unclear')
    else if (text) add(picture ? 'both' : 'words')
    else if (picture) add('picture')
    else add(verdict === 'moved' || partner.page !== product.page ? 'moved' : 'same')
  }
  for (const product of old) if (!partners.has(product) && !doubt.has(product)) add('gone')
  return counts
}

const names: readonly (readonly [ItemState, string])[] = [
  ['same', 'same'],
  ['moved', 'only moved'],
  ['words', 'with changed words'],
  ['picture', 'with a changed picture'],
  ['both', 'with both changed'],
  ['unclear', 'unclear'],
  ['new', 'new'],
  ['gone', 'gone'],
]

export function itemsLine(counts: ItemCounts) {
  const parts = names.flatMap(([state, name]) =>
    counts[state] ? [`${counts[state]} ${name}`] : [],
  )
  const all = Object.values(counts).reduce((sum, count) => sum + count, 0)
  return `${all} item${all === 1 ? '' : 's'}: ${parts.join(', ')}`
}
