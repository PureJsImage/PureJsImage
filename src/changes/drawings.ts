import type { Version } from './figures.ts'
import type { Change } from './judge.ts'
import { sameSpot, type Word } from './lines.ts'
import type { Move } from './moves.ts'
import type { Origin } from './origin.ts'
import { type Lost, leastUnlike, type PagePair } from './pages.ts'
import { type Box, meets } from './places.ts'
import type { Spot } from './sight.ts'
import type { FigureChange } from './types.ts'
import type { Matched, Wording } from './wording.ts'

/** A smaller difference where both pages show something is how another program draws a line. */
export const leastOther = 24
/** A page with more places gets a new look at the strongest ones only. */
const mostPlaces = 100

const otherLook =
  'Lines or shapes look different here. It can be a change or another way to draw them. Look at both pages.'
const more = 'Other lines, or the background of words, look different here too. Look at both pages.'
const sameWords =
  'The words are the same, but they or their background look different. Look at both pages.'

/** Programs draw the border of a picture up to two pixels further out. */
const border = 2
/** The second look at a place shows this much around it. */
const around = 7

/** The largest part of a place that no figure covers. Figures have their own comparison. */
function beside(place: Box, figures: readonly Box[], margin = border): Box | undefined {
  let rest = place
  for (const figure of figures) {
    if (!meets(figure, rest, margin - 1)) continue
    const [x, y, w, h] = rest
    const [left, top] = [figure[0] - margin, figure[1] - margin]
    const [right, bottom] = [figure[0] + figure[2] + margin, figure[1] + figure[3] + margin]
    const parts: Box[] = [
      [x, y, left - x, h],
      [right, y, x + w - right, h],
      [x, y, w, top - y],
      [x, bottom, w, y + h - bottom],
    ]
    const largest = parts
      .filter(([, , wide, high]) => wide >= 4 && high >= 4)
      .sort((a, b) => b[2] * b[3] - a[2] * a[3])[0]
    if (!largest) return undefined
    rest = largest
  }
  return rest
}

/** Programs round the size of a page, so that its last pixels can be paper. */
export const onEdge = ([x, y, w, h]: Box, [wide, high]: readonly [number, number]) =>
  x + w < 4 || y + h < 4 || x > wide - 4 || y > high - 4

/** A place that looks different, as a change of a picture or of the page. */
export function changeAt(pair: PagePair, { box, strength }: Spot): Change {
  const [x, y, w, h] = box.map(Math.round)
  const place: Box = [x ?? 0, y ?? 0, Math.max(1, w ?? 0), Math.max(1, h ?? 0)]
  return {
    old: pair.toOld(place),
    new: place,
    kind: 'detail',
    strength: Math.round((20 * strength) / leastUnlike) / 10,
  }
}

interface Texts {
  readonly matched: Matched
  readonly wording: Wording
}

/** Finds out if words explain a difference, because they changed or moved. */
function changedWords({ matched, wording }: Texts, one: Version, two: Version, pair: PagePair) {
  const sideOf = (side: 'old' | 'new') => {
    const [page, { lines }] = side === 'old' ? [pair.old, one] : [pair.new, two]
    const tokens = matched.tokens[side].filter((token) => token.page === page)
    const lined = new Set(tokens.map(({ line }) => line))
    const placed = <T extends Word>(word: T) => ({
      word,
      box: side === 'old' ? pair.toNew(word.box) : word.box,
    })
    return {
      tokens: tokens.map(placed),
      // Lines at the top and bottom of all pages.
      heads: (lines.get(page) ?? [])
        .filter((line) => !lined.has(line))
        .flatMap(({ words }) => words.map(placed)),
    }
  }
  const [old, next] = [sideOf('old'), sideOf('new')]
  const running = wording.changes.filter(({ kind }) => kind === 'running')
  const pattern = ({ text }: Pick<Word, 'text'>) => text.replace(/\d+/gu, '#')
  const placeOf = new Map([...old.tokens, ...next.tokens].map(({ word, box }) => [word, box]))
  /** Programs move words by a hair. This is how far the words of a place moved. */
  const moveOf = (place: Box): Move | undefined => {
    const [rights, belows]: [number[], number[]] = [[], []]
    const add = ([x, y, , h]: Box, from: Box | undefined) => {
      if (!from || !sameSpot([x, y, 0, h], from)) return
      rights.push(x - from[0])
      belows.push(y + h - from[1] - from[3])
    }
    for (const { word, box } of next.tokens)
      if (meets(box, place, 0)) {
        const partner = matched.partners.get(word)
        add(box, partner && placeOf.get(partner))
      }
    for (const { word, box } of next.heads)
      if (meets(box, place, 0))
        add(
          box,
          old.heads.find((head) => head.word.text === word.text && sameSpot(head.box, box))?.box,
        )
    const mean = (all: readonly number[]) => all.reduce((sum, v) => sum + v, 0) / all.length
    return rights.length ? [mean(rights), mean(belows)] : undefined
  }
  const explained = (box: Box) =>
    [old, next].some(({ tokens, heads }, i) => {
      const others = (i ? old : next).heads
      // One entry stands for the changed numbers of all pages.
      const told = running.flatMap((change) => {
        const words = (i ? change.new : change.old)?.text.split(' ') ?? []
        return change.times ? words.flatMap((text) => [text, pattern({ text })]) : words
      })
      return (
        tokens.some((own) => {
          if (!meets(own.box, box, 0)) return false
          if (wording.told.has(own.word)) return true
          const partner = matched.partners.get(own.word)
          const place = partner && placeOf.get(partner)
          return !!partner && !(place && sameSpot(own.box, place))
        }) ||
        heads.some(
          ({ word, box: place }) =>
            meets(place, box, 0) &&
            !others.some((other) => other.word.text === word.text && sameSpot(other.box, place)) &&
            (told.includes(word.text) ||
              told.includes(pattern(word)) ||
              // The number of the page.
              others.some(
                (other) =>
                  other.word.text !== word.text &&
                  pattern(other.word) === pattern(word) &&
                  meets(other.box, place, 2),
              )),
        )
      )
    })
  return { explained, moveOf }
}

/** Compares lines and shapes on pages whose words stand still, and says which pages it left out. */
export async function drawings(
  one: Version,
  two: Version,
  texts: Texts,
  pages: Origin,
  pairs: ReadonlyMap<number, PagePair>,
  lost: Lost,
): Promise<{ figures: FigureChange[]; skipped: number[] }> {
  const figures: FigureChange[] = []
  const skipped: number[] = []
  for (const { page, drawings: has, grid } of two.paper.pages) {
    const from = pages.get(page)
    const before = one.paper.pages[(from?.page ?? 0) - 1]
    const pair = pairs.get(page)
    if (two.pictured.has(page) || (from && one.pictured.has(from.page))) continue
    if (!has && !before?.drawings && !pair?.spots.length) continue
    const missing = lost.new.filter((part) => part.page === page)
    if (missing.some(({ box }) => box[2] * box[3] >= grid[0] * grid[1])) continue
    if (!pair || (!pair.turn && (from?.still ?? 1) < 0.9)) {
      if (!pair || pair.spots.length) skipped.push(page)
      continue
    }
    const wordsOn = ({ lines }: Version, page: number) =>
      (lines.get(page) ?? []).flatMap(({ words }) => words)
    const news = wordsOn(two, page)
    const olds = wordsOn(one, pair.old).map((word) => ({ ...word, box: pair.toNew(word.box) }))
    const known = [
      ...missing.map(({ box }) => box),
      ...two.paper.figures.filter((f) => f.page === page).map(({ box }) => box),
      ...one.paper.figures.filter((f) => f.page === pair.old).map(({ box }) => pair.toNew(box)),
    ]
    const others = known.filter((box) => pair.strongest(box, 'new', 'figure') >= leastUnlike)
    const free = pair.spots.flatMap((spot) => {
      if (spot.bare < leastUnlike && spot.strength < leastOther) return []
      const part = beside(spot.box, known)
      // The second look must not show the edge of a picture that differs.
      const box = part && beside(part, others, around)
      return !box || onEdge(box, grid) ? [] : [{ ...spot, box }]
    })
    const { explained, moveOf } = changedWords(texts, one, two, pair)
    const onWords = (box: Box) => [...news, ...olds].some((word) => meets(word.box, box, 1))
    const drawn = free.filter(({ box }) => !onWords(box))
    // The same words can have another color, or another background.
    const looks = free.filter(
      ({ box, strength }) => strength >= leastOther && onWords(box) && !explained(box),
    )
    const places = [...drawn, ...looks].sort((a, b) => b.strength - a.strength).slice(0, mostPlaces)
    const again = await pair.closer(
      places.map(({ box }) => box),
      // Lines can move by a hair too, such as those of a pattern.
      places.map(({ box }) => moveOf(box) ?? [0, 0]),
    )
    const seen = places.filter((_, i) => (again[i] ?? 0) >= leastUnlike)
    if (!seen.length) continue
    const clear = pair.rough
      ? []
      : seen.filter((spot) => spot.bare >= leastUnlike && drawn.includes(spot))
    const shown = clear.length ? clear : seen
    const changes = shown.map((spot) => changeAt(pair, spot))
    figures.push({
      name: `drawing on page ${page}`,
      old: { page: pair.old, box: [0, 0, ...(before?.grid ?? grid)] },
      new: { page, box: [0, 0, ...grid] },
      ...(clear.length
        ? { verdict: 'edited', ...(clear.length < seen.length ? { reason: more } : {}) }
        : {
            verdict: 'unclear',
            reason: seen.some((spot) => drawn.includes(spot)) ? otherLook : sameWords,
          }),
      changes,
    })
  }
  return { figures, skipped }
}
