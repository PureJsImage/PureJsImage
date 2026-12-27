import type { Token } from './lines.ts'
import type { Box } from './places.ts'

interface Placed {
  readonly box: Box
}

interface Letter {
  readonly text: string
  readonly token: Token
  /** The first letter of a word. */
  readonly begins: boolean
}

const hyphen = /[-\u2010]/u
const dash = /\p{Pd}/u
const letter = /\p{L}/u
/** Spaces and line ends mean nothing between these letters. */
const unspaced = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u
/** Programs divide a long address at any place. */
const address = /[/@_]|www\./u
/** The dots between an entry of a table of contents and its page. */
const leaders = /([._·…])\1{2,}/gu

function lettersOf(tokens: readonly Token[]): Letter[] {
  const text = tokens.map((token) => token.text).join('')
  const runs = [...text.matchAll(leaders)]
  const letters: Letter[] = []
  let [at, behind] = [0, false]
  for (const token of tokens)
    for (const [i, own] of [...token.text].entries()) {
      const start = at
      at += own.length
      while (runs[0] && runs[0].index + runs[0][0].length <= start) runs.shift()
      const inside = !!runs[0] && runs[0].index <= start
      if (!inside) letters.push({ text: own, token, begins: !i || behind })
      behind = inside
    }
  return letters
}

/** A hyphen that only divides a word at the end of a line. */
function divides(letters: readonly Letter[], at: number) {
  const [last, own, next] = [letters[at - 1], letters[at], letters[at + 1]]
  return (
    !!last &&
    !!own &&
    !!next &&
    hyphen.test(own.text) &&
    letter.test(last.text) &&
    letter.test(next.text) &&
    last.token === own.token &&
    next.begins &&
    next.token.at === 0
  )
}

/** The gaps in a line of words that a reader sees as spaces, and how wide the line is. */
function gapsIn(words: readonly Placed[]) {
  const [first, ...others] = words.toSorted((a, b) => a.box[0] - b.box[0])
  if (!first) return { gaps: 0, width: 0, height: 0 }
  let [gaps, right, height] = [0, first.box[0] + first.box[2], first.box[3]]
  for (const {
    box: [x, , w, h],
  } of others) {
    if (x - right > 0.12 * Math.min(h, height)) gaps += x - right
    right = Math.max(right, x + w)
    height = Math.min(height, h)
  }
  return { gaps, width: right - first.box[0], height }
}

/**
 * True when a space came or went between the same letters. It makes the line wider. Programs also
 * store one word in parts, with small gaps that change nothing.
 */
export function otherSpaces(one: readonly Placed[], two: readonly Placed[]) {
  const [a, b] = [gapsIn(one), gapsIn(two)]
  const [more, wider] = [a.gaps - b.gaps, a.width - b.width]
  // A space is at least twice as wide. The height of a word says little about the size of its letters.
  if (!more || Math.abs(wider) < Math.max(1.5, 0.1 * Math.min(a.height, b.height))) return false
  // The letters of the line with the gaps can be a little narrower. More than that is no trace.
  return more > 0 === wider > 0 || Math.abs(wider) > 0.1 * Math.max(a.width, b.width)
}

const inLine = (tokens: readonly Token[]) => new Set(tokens.map(({ line }) => line)).size < 2

/**
 * True when two passages have the same letters and signs in the same words. Programs divide words at
 * the end of a line, and some of them store spaces inside of a word.
 */
export function sameText(old: readonly Token[], next: readonly Token[]) {
  const [a, b] = [lettersOf(old), lettersOf(next)]
  let [i, j] = [0, 0]
  // Where the words began on both sides for the last time.
  let [from, to, doubt] = [0, 0, false]
  const close = () => {
    const tokens = (letters: readonly Letter[]) => [...new Set(letters.map(({ token }) => token))]
    if (!doubt) return true
    const [one, two] = [tokens(a.slice(from, i)), tokens(b.slice(to, j))]
    return inLine(one) && inLine(two) && !otherSpaces(one, two)
  }
  while (i < a.length || j < b.length) {
    const [one, two] = [a[i], b[j]]
    const same =
      one && two && (one.text === two.text || (hyphen.test(one.text) && hyphen.test(two.text)))
    if (!same) {
      // The letter behind the hyphen stands inside of a word of the other passage.
      const inWord = (letters: readonly Letter[], at: number, other: Letter | undefined) =>
        !!other && !other.begins && divides(letters, at) && letters[at + 1]?.text === other.text
      if (inWord(a, i, two)) i++
      else if (inWord(b, j, one)) j++
      else return false
      i++
      j++
      continue
    }
    if (one.begins && two.begins) {
      if (!close()) return false
      ;[from, to, doubt] = [i, j, false]
    } else if (one.begins !== two.begins && i && j) {
      const [first, whole] = one.begins ? [one, two] : [two, one]
      const last = one.begins ? a[i - 1] : b[j - 1]
      const free = unspaced.test(first.text) || (!!last && unspaced.test(last.text))
      if (!free) {
        if (first.token.at) doubt = true
        else if (!(last && dash.test(last.text)) && !address.test(whole.token.text)) return false
      }
    }
    i++
    j++
  }
  return close()
}
