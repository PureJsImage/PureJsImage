import type { Box } from './places.ts'

/** A word with its place on the page. */
export interface Word {
  readonly text: string
  readonly box: Box
  /** The reader of a scan is not sure about it. */
  readonly unsure?: true
}
export interface Line {
  readonly words: readonly Word[]
  readonly box: Box
  /** The first words of the caption that this line belongs to. */
  readonly caption?: string
}

export function around(boxes: readonly Box[]): Box {
  const left = Math.min(...boxes.map(([x]) => x))
  const top = Math.min(...boxes.map(([, y]) => y))
  const right = Math.max(...boxes.map(([x, , w]) => x + w))
  const bottom = Math.max(...boxes.map(([, y, , h]) => y + h))
  return [left, top, right - left, bottom - top]
}

export const textOf = (words: readonly { readonly text: string }[]) =>
  words.map((word) => word.text).join(' ')

/**
 * True for two places of one word. The height of a letter can differ, because one of the files does
 * not have its font, but the line it stands on is the same.
 */
export const sameSpot = ([x, y, , h]: Box, [u, v, , k]: Box) =>
  Math.abs(x - u) < 3 && Math.abs(y + h - v - k) < Math.max(3, 0.2 * h, 0.2 * k)

/** Words that stand together, such as one line of a caption or a cell of a table. */
export interface Phrase {
  readonly words: readonly Word[]
  readonly box: Box
}

/** Splits lines where a gap is wider than a space. */
export function phrases(lines: readonly Line[]): Phrase[] {
  const all: Phrase[] = []
  for (const { words } of lines) {
    let part: Word[] = []
    const close = () => {
      if (part.length) all.push({ words: part, box: around(part.map((word) => word.box)) })
      part = []
    }
    for (const word of words) {
      const last = part.at(-1)
      if (last && word.box[0] - (last.box[0] + last.box[2]) > 1.2 * word.box[3]) close()
      part.push(word)
    }
    close()
  }
  return all
}

/** A word of the text that runs through all pages. */
export interface Token extends Word {
  readonly page: number
  readonly line: Line
  /** Position in the line. */
  readonly at: number
}

export interface PageLines {
  readonly page: number
  readonly height: number
  readonly lines: readonly Line[]
}
