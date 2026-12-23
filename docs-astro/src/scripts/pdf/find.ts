// Finds a phrase in the words of a page.
type Word = readonly [text: string, x: number, y: number, width: number, height: number]
export type Lines = readonly (readonly Word[])[]
export interface Box {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}
export interface Match {
  /** One box for each line that the phrase covers. */
  readonly boxes: readonly Box[]
  /** The words around the match, for a list. */
  readonly before: string
  readonly found: string
  readonly after: string
}

/** Capital letters, accents, ligatures and curly quotes do not matter in a search. */
export const plain = (text: string) =>
  text
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .normalize('NFC')
    .toLowerCase()
    .replace(/[‘’ʼ]/gu, "'")
    .replace(/[“”]/gu, '"')
    .replace(/[‐‑‒–—−]/gu, '-')

const phrase = (words: readonly { readonly word: Word }[]) =>
  words.map(({ word }) => word[0]).join(' ')

export function findPhrase(lines: Lines, query: string, most: number): Match[] {
  const wanted = plain(query).split(/\s+/u).filter(Boolean).join(' ')
  if (!wanted) return []
  const words = lines.flatMap((line, i) => line.map((word) => ({ word, line: i })))
  const found = new Map<number, number>()
  // A word that is split at the end of a line can match with its hyphen and without it.
  for (const join of wanted.includes('-') ? [' ', '', '-'] : [' ', '']) {
    const starts: number[] = []
    let text = ''
    for (const [i, { word, line }] of words.entries()) {
      starts.push(text.length)
      const next = words[i + 1]
      const split =
        join !== ' ' &&
        next &&
        next.line !== line &&
        /\p{L}[-‐‑]$/u.test(word[0]) &&
        /^\p{Ll}/u.test(next.word[0])
      text += split ? plain(word[0]).slice(0, -1) + join : `${plain(word[0])} `
    }
    let word = 0
    for (let at = text.indexOf(wanted); at >= 0; at = text.indexOf(wanted, at + wanted.length)) {
      while ((starts[word + 1] ?? Infinity) <= at) word++
      let last = word
      while ((starts[last + 1] ?? Infinity) < at + wanted.length) last++
      found.set(word, Math.max(last, found.get(word) ?? 0))
    }
  }
  return [...found]
    .sort(([a], [b]) => a - b)
    .slice(0, most)
    .map(([first, last]) => {
      const boxes = new Map<number, Box>()
      for (const { word, line } of words.slice(first, last + 1)) {
        const [, x, y, width, height] = word
        const old = boxes.get(line) ?? { x, y, width, height }
        const left = Math.min(x, old.x)
        const top = Math.min(y, old.y)
        boxes.set(line, {
          x: left,
          y: top,
          width: Math.max(x + width, old.x + old.width) - left,
          height: Math.max(y + height, old.y + old.height) - top,
        })
      }
      return {
        boxes: [...boxes.values()],
        before: phrase(words.slice(Math.max(0, first - 5), first)),
        found: phrase(words.slice(first, last + 1)),
        after: phrase(words.slice(last + 1, last + 6)),
      }
    })
}
