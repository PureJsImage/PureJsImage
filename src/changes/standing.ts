import { otherSpaces } from './letters.ts'
import { sameSpot, type Token } from './lines.ts'
import { leastUnlike, type PagePair } from './pages.ts'
import type { Box } from './places.ts'
import type { TextPlace, WordChange } from './types.ts'
import type { Matched } from './wording.ts'

/** Another small digit differs at least this much. */
const leastSmall = 5
/** Lower letters are too small to tell one digit from another one. */
const readable = 6
/** In lines this low, another digit changes less than another program does. */
const tiny = 12

const covers = ([x, y, w, h]: Box, other: Box) =>
  Math.min(x + w, other[0] + other[2]) - Math.max(x, other[0]) > 1 &&
  Math.min(y + h, other[1] + other[3]) - Math.max(y, other[1]) > 0.5 * Math.min(h, other[3])
const digits = (text: string) => text.replace(/\D/gu, '')
/** The letters, digits and the signs that change a value. */
const plain = (text: string) =>
  text.replace(/[\p{Pd}\u2212]/gu, '-').replace(/[^\p{L}\p{N}.,+-]/gu, '')

/** Latin letters, and the letters and signs that have the same codes in a symbol font. */
const latin = 'abcdefghiklmnopqrstuwxyzABCDEFGHIKLMNOPQRSTUWXYZ·Ö£´¶»¥òåÞ®¬ÎÏ"$@^~-*'
const symbols = 'αβχδεφγηικλμνοπθρστυωξψζΑΒΧΔΕΦΓΗΙΚΛΜΝΟΠΘΡΣΤΥΩΞΨΖ•√≤×∂≈∞∫∑⇒→←∈∉∀∃≅⊥∼−∗'
const codes = new Map([...symbols].map((symbol, i) => [symbol, [...latin][i] ?? symbol]))

interface Placed {
  readonly token: Token
  readonly box: Box
}
const lettersOf = (words: readonly Placed[]) =>
  [...words.map(({ token }) => token.text).join('')].map((letter) => codes.get(letter) ?? letter)
/** The letters from left to right, as if all letters of a word were equally wide. */
const alongRow = (words: readonly Placed[]) =>
  words
    .flatMap((word) => {
      const letters = lettersOf([word])
      const [x, , w] = word.box
      return letters.map((letter, i) => ({ letter, x: x + (w * (i + 0.5)) / letters.length }))
    })
    .sort((a, b) => a.x - b.x)
    .map(({ letter }) => letter)
const sorted = (words: readonly Placed[]) => lettersOf(words).sort().join('')

/** A changed letter of the usual size differs by more. */
const clear = 45

/**
 * Words that stand on the same place with the same letters in other groups, such as the parts of a
 * formula. Lines around them can look different, or the letters come from another font.
 */
function regrouped(
  olds: readonly Placed[],
  news: readonly Placed[],
  open: (word: Placed) => boolean,
  /** True for a word whose place the same word of another place has now. */
  taken: (word: Placed, group: readonly Placed[]) => boolean,
  weak: (box: Box) => boolean,
): Token[] {
  const left = new Set([...olds, ...news])
  const found: Token[] = []
  for (const first of [...olds, ...news]) {
    if (!open(first) || !left.delete(first)) continue
    const group = [first]
    for (const word of group)
      for (const other of left) {
        if (!covers(word.box, other.box)) continue
        left.delete(other)
        group.push(other)
      }
    // Cells of a table do not overlap. The parts of a formula do, and its letters come back.
    if (group.length < 5 && group.some((word) => taken(word, group))) continue
    const [one, two] = [olds, news].map((all) => group.filter((word) => all.includes(word)))
    if (!one?.length || !two?.length || sorted(one) !== sorted(two)) continue
    // Two digits that changed places are a change. The place of a letter in a long word is a guess.
    const inRow = one.length === 1 && two.length === 1
    const row = (words: readonly Placed[]) => (inRow ? lettersOf(words) : alongRow(words)).join('')
    if (row(one) !== row(two) && (inRow || !group.every(({ box }) => weak(box)))) continue
    if (otherSpaces(one, two)) continue
    found.push(...group.map(({ token }) => token))
  }
  return found
}

/**
 * Finds the words that have no partner in the other file, but stand on a place that looks the same.
 * Programs give a letter another code, put spaces and invisible letters between them, or save words
 * as shapes.
 */
export function standing(
  { tokens, partners, free, sure, calm, left, sideways, heads }: Matched,
  pairs: ReadonlyMap<number, PagePair>,
): Set<Token | WordChange> {
  const found = new Set<Token | WordChange>()
  const byPage = {
    old: Map.groupBy(tokens.old, ({ page }) => page),
    new: Map.groupBy(tokens.new, ({ page }) => page),
  }
  const alone = { old: new Set(free.old), new: new Set(free.new) }
  const looksSame = (pair: PagePair, box: Box, side: 'old' | 'new') =>
    pair.strongest(box, side, 'word') < leastUnlike
  for (const pair of pairs.values()) {
    const changed = pair.spots.length > 0
    // On a page that one file stores on its side, no line has its old height.
    const away = (token: Token) => changed && !pair.turn && left.has(token)
    // The other file has such a title above the text, where it does not count as text.
    for (const token of pair.turn ? sideways : [])
      if (token.page === (alone.old.has(token) ? pair.old : pair.new)) found.add(token)
    const olds = (byPage.old.get(pair.old) ?? []).map((token) => ({
      token,
      box: pair.toNew(token.box),
    }))
    const news = (byPage.new.get(pair.new) ?? []).map((token) => ({ token, box: token.box }))
    for (const [side, own, others] of [
      ['old', olds, news],
      ['new', news, olds],
    ] as const) {
      for (const { token, box } of own) {
        if (!alone[side].has(token) || !looksSame(pair, token.box, side)) continue
        // When rows or lines move, an equal value can stand on the place of a lost one.
        if ((changed && sure.has(token)) || away(token)) continue
        const here = others.filter((word) => covers(word.box, box))
        // In a list of equal rows, the next row can stand where a lost one was.
        const moved =
          changed &&
          !calm[side](token) &&
          here.some((word) => {
            const partner = partners.get(word.token)
            if (!partner || word.token.text !== token.text) return false
            const page = side === 'old' ? pair.old : pair.new
            return (
              partner.page !== page ||
              !sameSpot(side === 'old' ? pair.toNew(partner.box) : partner.box, word.box)
            )
          })
        const text = here.map((word) => word.token.text).join('')
        // "2" and "2" of a formula are one word "22" in another program.
        const parts = here.length > 1 && /^\d+$/u.test(token.text) && digits(text) === token.text
        // A small raised digit is part of a larger word.
        const small =
          Math.min(token.box[3], token.box[2] * 2) < readable ||
          (digits(token.text) !== '' &&
            digits(text).length === digits(token.text).length &&
            plain(text) !== plain(token.text) &&
            (token.box[3] < tiny || pair.strongest(token.box, side, 'word') >= leastSmall))
        // "42" looks the same at the end of "-42", but the longer word does not.
        const other = side === 'old' ? 'new' : 'old'
        const longer = here.some(
          (word) =>
            alone[other].has(word.token) &&
            plain(word.token.text) !== plain(token.text) &&
            !looksSame(pair, word.token.box, other),
        )
        if (
          moved ||
          longer ||
          (small && !parts && here.length && plain(text) !== plain(token.text))
        )
          continue
        found.add(token)
      }
    }
    const open = ({ token }: Placed) =>
      (alone.old.has(token) || alone.new.has(token)) &&
      !found.has(token) &&
      !(changed && sure.has(token))
    const ofOld = new Set(olds)
    const taken = (word: Placed, group: readonly Placed[]) => {
      if (!changed) return false
      if (away(word.token)) return true
      const side = ofOld.has(word) ? 'old' : 'new'
      const partner = !calm[side](word.token) && partners.get(word.token)
      return !!partner && !group.some((word) => word.token === partner)
    }
    const weak = (box: Box) => pair.otherLetters || pair.strongest(box, 'new', 'word') < clear
    for (const token of regrouped(olds, news, open, taken, weak)) found.add(token)
  }
  const pairOf = (page: number, side: 'old' | 'new') =>
    side === 'new' ? pairs.get(page) : [...pairs.values()].find((pair) => pair.old === page)
  const still = (place: TextPlace | undefined, side: 'old' | 'new') => {
    if (!place) return true
    const pair = pairOf(place.page, side)
    return !!pair && looksSame(pair, place.box, side)
  }
  for (const head of heads) if (still(head.old, 'old') && still(head.new, 'new')) found.add(head)
  return found
}
