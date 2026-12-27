import { changeAt, leastOther, onEdge } from './drawings.ts'
import {
  alikeOn,
  common,
  type FigureItem,
  isIcon,
  itemOf,
  placeOf,
  tooSmall,
  type Version,
} from './figures.ts'
import type { Matcher, Outcome } from './matcher.ts'
import { onlyByWords } from './overwords.ts'
import { leastUnlike, type PagePair } from './pages.ts'
import type { Paper } from './paper.ts'
import type { Box } from './places.ts'
import type { Products } from './products.ts'
import type { Spot } from './sight.ts'
import type { FigureChange } from './types.ts'

/** In a picture that moved by a pixel or two, more of the sharp edges differ. */
const mostEdges = 0.15
/** Places that get a second look. */
const mostSeen = 4
/** Such a difference is no trace of how a program draws a line. */
const clear = 45

/** Weak places, such as the rings of a JPEG around a line. The pictures themselves say more. */
const isWeak = (edits: readonly Spot[]) => edits.every(({ strength }) => strength < clear)

const sameBox = (one: FigureItem, two: FigureItem) =>
  one.box.every((v, i) => Math.abs(v - (two.box[i] ?? 0)) < 1)

/** True for one product, and for two pictures that belong to none. */
const isSameProduct = (one: FigureItem, two: FigureItem, products: Products | undefined) =>
  one.product && two.product
    ? products?.partners.get(two.product) === one.product && !products.doubt.has(two.product)
    : !one.product && !two.product

/** The places that differ in a figure that both pages show on one place, when it is surely edited. */
async function editsOf(pair: PagePair, item: FigureItem) {
  if (pair.rough || pair.share(item.inner).edges >= mostEdges) return []
  const { grid } = item.paper.pages[item.page - 1] ?? { grid: [0, 0] as const }
  const spots = pair.spots
    .flatMap((spot) => {
      // A place can reach from the words beside a picture into it.
      const box = common(spot.box, item.inner)
      if (!box || (item.whole && onEdge(spot.box, grid))) return []
      return [{ ...spot, box, core: common(spot.core, item.inner) ?? box }]
    })
    .sort((a, b) => b.strength - a.strength)
  const again = await pair.closer(spots.slice(0, mostSeen).map(({ core }) => core))
  // Otherwise it can be a trace of how a program saved the picture.
  const sure = again.some(
    (strength, i) => strength >= ((spots[i]?.bare ?? 0) >= leastUnlike ? leastOther : clear),
  )
  if (!sure) return []
  return spots.filter((spot, i) =>
    i < mostSeen ? (again[i] ?? 0) >= leastUnlike : spot.strength >= clear,
  )
}

/** True when two pictures cover each other for the most part. */
function isSamePlace(a: Box, b: Box) {
  const [, , w = 0, h = 0] = common(a, b) ?? []
  return w * h > 0.5 * Math.max(a[2] * a[3], b[2] * b[3])
}

/** In a picture that is really new, nearly all sharp edges are new. */
const newEdges = 0.9
const otherKind =
  'Only one of the files stores this as a picture. The other page shows nearly the same there. Look at both pages.'

/** Programs turn some shapes into pictures. Such a picture is not new when the old page shows it too. */
export async function drawnBefore(
  outcome: Outcome<FigureItem>,
  [one, two]: readonly [Paper, Paper],
  pairs: ReadonlyMap<number, PagePair>,
  matcher: Matcher<FigureItem>,
): Promise<Outcome<FigureItem>> {
  const { verdict, old, new: next, was } = outcome
  const item = next ?? old
  if ((verdict !== 'new' && verdict !== 'gone') || was || !item || item.whole) return outcome
  const pair = [...pairs.values()].find((pair) => item.page === (next ? pair.new : pair.old))
  if (!pair || pair.turn) return outcome
  const place = next ? item.box : pair.toNew(item.box)
  if (item.product) {
    // The photo of another product that stands there is no copy of this one.
    const [paper, page, there] = next
      ? [one, pair.old, pair.toOld(item.box)]
      : [two, pair.new, place]
    if (paper.figures.some((other) => other.page === page && isSamePlace(other.box, there)))
      return outcome
  }
  if (pair.share(place).edges >= newEdges) return outcome
  const shown = next
    ? itemOf(one, { ...item, page: pair.old, box: pair.toOld(item.box) })
    : itemOf(two, { ...item, page: pair.new, box: place })
  const [before, after] = next ? [shown, next] : [item, shown]
  await matcher.prepare(after, before)
  const compared = matcher.known(before, after)
  if (!compared?.placed || compared.found.verdict === 'other') return outcome
  const { verdict: found, changes } = compared.found
  return {
    ...(found === 'same' ? { verdict: found } : { verdict: 'unclear', reason: otherKind }),
    ...(changes ? { changes } : {}),
    old: before,
    new: after,
  }
}

/** Does the work of the matcher for the figures of two pages while the drawings are in memory. */
export async function prepareFigures(
  pair: PagePair,
  one: readonly FigureItem[],
  two: readonly FigureItem[],
  matcher: Matcher<FigureItem>,
) {
  const olds = one.filter(({ page }) => page === pair.old)
  const news = two.filter(({ page }) => page === pair.new)
  for (const item of [...olds, ...news]) await matcher.prepare(item)
  if (pair.turn) return
  // The pair remembers what it looked at, so these questions cost nothing when they come again.
  const alike = await alikeOn(pair, olds, news)
  for (const item of news) {
    const old = olds.find((other) => sameBox(other, item))
    if (!old || alike.has(item)) continue
    if (isWeak(await editsOf(pair, item))) await matcher.prepare(item, old)
  }
}

/**
 * Compares figures on the same place of both pages, when most of what they show is equal. Both pages
 * are drawn with the same scale, so the places that differ are the changes.
 */
export async function inPlace(
  olds: readonly FigureItem[],
  news: readonly FigureItem[],
  pairs: ReadonlyMap<number, PagePair>,
  matcher: Matcher<FigureItem>,
  [one, two]: readonly [Version, Version],
  products?: Products,
) {
  const figures: FigureChange[] = []
  const taken = new Set<FigureItem>()
  for (const item of news) {
    const pair = pairs.get(item.page)
    if (!pair || pair.turn) continue
    const old = olds.find(
      (other) =>
        !taken.has(other) &&
        other.page === pair.old &&
        sameBox(other, item) &&
        isSameProduct(other, item, products),
    )
    const found = old ? await editsOf(pair, item) : []
    const edits = found.filter((spot) => !onlyByWords(pair, spot.box, one, two))
    if (!old || !edits.length) continue
    if (isWeak(edits) && matcher.known(old, item)) continue
    taken.add(old).add(item)
    figures.push({
      name: item.name,
      ...(isIcon(item) ? tooSmall : { verdict: 'edited' }),
      old: placeOf(old),
      new: placeOf(item),
      changes: edits.map((spot) => changeAt(pair, spot)),
    })
  }
  const left = (items: readonly FigureItem[]) => items.filter((item) => !taken.has(item))
  return { figures, olds: left(olds), news: left(news) }
}
