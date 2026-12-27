import { type FigureItem, onPage, type Version } from './figures.ts'
import { doubtfulPlace } from './judge.ts'
import type { Word } from './lines.ts'
import type { Outcome } from './matcher.ts'
import { leastUnlike, type PagePair } from './pages.ts'
import { type Box, meets } from './places.ts'

/** The edges of letters reach this far out of the box of a word. */
const rim = 2
/** A change is one of the words when they cover this much of it. */
const mostlyWords = 0.6

/** Words on a page that stand on a part of a picture. */
const wordsOn = ({ lines }: Version, page: number, box: Box): readonly Word[] =>
  (lines.get(page) ?? []).flatMap((line) =>
    meets(line.box, box, rim) ? line.words.filter((word) => meets(word.box, box, rim)) : [],
  )

/** A word that moved by a pixel changes the pixels around its letters. */
const isSame = (word: Word) => (other: Word) =>
  other.text === word.text && other.box.every((v, i) => Math.abs(v - (word.box[i] ?? 0)) < 1)

/** Words that stand on this part of a picture in one of the files only, as boxes of the new page. */
function otherWords(olds: readonly Word[], news: readonly Word[]): Box[] {
  const others = [
    ...olds.filter((word) => !news.some(isSame(word))),
    ...news.filter((word) => !olds.some(isSame(word))),
  ]
  return others.map(({ box: [x, y, w, h] }) => [x - rim, y - rim, w + 2 * rim, h + 2 * rim])
}

/** The share of a place that some boxes cover. */
function covered([x, y, w, h]: Box, boxes: readonly Box[]) {
  let hits = 0
  for (let v = y; v < y + h; v++)
    for (let u = x; u < x + w; u++) if (boxes.some((box) => meets(box, [u, v, 1, 1], 0))) hits++
  return hits / Math.max(1, Math.ceil(w) * Math.ceil(h))
}

/**
 * Leaves out what words on top of a picture change in it. In a narrow catalog the line of one product
 * can reach over the picture of the next one. All words are compared on their own.
 */
export function withoutWords(
  outcome: Outcome<FigureItem>,
  one: Version,
  two: Version,
): Outcome<FigureItem> {
  const { verdict, old, new: next, was: _was, changes, reason, ...found } = outcome
  const isOpen = verdict === 'edited' || (verdict === 'unclear' && reason === doubtfulPlace)
  if (!isOpen || !old || !next || !changes?.length) return outcome
  const left = changes.filter((change) => {
    const [before, after] = [onPage(old, change.old), onPage(next, change.new)]
    const [right, below] = [after[0] - before[0], after[1] - before[1]]
    const olds = wordsOn(one, old.page, before).map(({ text, box: [x, y, w, h] }): Word => {
      return { text, box: [x + right, y + below, w, h] }
    })
    return covered(after, otherWords(olds, wordsOn(two, next.page, after))) < mostlyWords
  })
  if (left.length === changes.length) return outcome
  if (left.length) return { ...outcome, changes: left }
  return { ...found, verdict: 'same', old, new: next }
}

/** The size of the parts that are looked at beside the words. */
const step = 4

/** True when a part of a picture on the same place of both pages differs only where words changed. */
export function onlyByWords(pair: PagePair, place: Box, one: Version, two: Version) {
  const [x, y, w, h] = place
  const olds = wordsOn(one, pair.old, pair.toOld(place)).map((word) => ({
    ...word,
    box: pair.toNew(word.box),
  }))
  const words = otherWords(olds, wordsOn(two, pair.new, place))
  if (!words.length) return false
  for (let v = y; v < y + h; v += step)
    for (let u = x; u < x + w; u += step) {
      const part: Box = [u, v, Math.min(step, x + w - u), Math.min(step, y + h - v)]
      if (words.some((box) => meets(box, part, 1))) continue
      if (pair.strongest(part, 'new', 'figure') >= leastUnlike) return false
    }
  return true
}
