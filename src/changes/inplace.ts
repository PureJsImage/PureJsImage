import { changeAt, leastOther, onEdge } from './drawings.ts'
import { alikeOn, type FigureItem, isIcon, placeOf, tooSmall } from './figures.ts'
import type { Matcher } from './matcher.ts'
import { leastUnlike, type PagePair } from './pages.ts'
import { meets } from './places.ts'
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

/** The places that differ in a figure that both pages show on one place, when it is surely edited. */
async function editsOf(pair: PagePair, item: FigureItem) {
  if (pair.rough || pair.share(item.inner).edges >= mostEdges) return []
  const { grid } = item.paper.pages[item.page - 1] ?? { grid: [0, 0] as const }
  const spots = pair.spots
    .filter(({ box }) => meets(box, item.inner, 0) && !(item.whole && onEdge(box, grid)))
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
) {
  const figures: FigureChange[] = []
  const taken = new Set<FigureItem>()
  for (const item of news) {
    const pair = pairs.get(item.page)
    if (!pair || pair.turn) continue
    const old = olds.find(
      (other) => !taken.has(other) && other.page === pair.old && sameBox(other, item),
    )
    const edits = old ? await editsOf(pair, item) : []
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
