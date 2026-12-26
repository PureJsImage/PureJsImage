import { around, type Figure, type Line, type Word } from './paper.ts'
import type { Box } from './places.ts'

/** Words that stand together, such as one line of a caption or a cell of a table. */
export interface Phrase {
  readonly words: readonly Word[]
  readonly box: Box
}

/** Where the words of a figure stand. */
const sides = ['below', 'above', 'right', 'left'] as const
type Side = (typeof sides)[number]

/** Farther away, words belong to something else. */
const reach = 70
const mostLines = 4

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

const overlap = (a: number, b: number, c: number, d: number) =>
  Math.min(a + b, c + d) - Math.max(a, c)

/** Distance of a phrase on one side of a figure, or nothing when it stands elsewhere. */
function distance([x, y, w, h]: Box, side: Side, [px, py, pw, ph]: Box) {
  const beside = overlap(y, h, py, ph) > 0.5 * ph
  const over = overlap(x, w, px, pw) > 0.3 * Math.min(w, pw)
  const gap =
    side === 'below'
      ? over && py + ph / 2 > y + h && py - (y + h)
      : side === 'above'
        ? over && py + ph / 2 < y && y - (py + ph)
        : side === 'right'
          ? beside && px + pw / 2 > x + w && px - (x + w)
          : beside && px + pw / 2 < x && x - (px + pw)
  return gap === false || gap > reach ? undefined : Math.max(0, gap)
}

/** The lines on one side of a figure that follow each other closely, the nearest one first. */
function beside(figure: Figure, side: Side, all: readonly Phrase[]) {
  const near = all.flatMap((phrase) => {
    const gap = distance(figure.box, side, phrase.box)
    return gap === undefined ? [] : [{ phrase, gap }]
  })
  if (side === 'left' || side === 'right') {
    near.sort((a, b) => a.phrase.box[1] - b.phrase.box[1])
    return { gap: Math.min(...near.map(({ gap }) => gap)), near: near.slice(0, mostLines) }
  }
  near.sort((a, b) => a.gap - b.gap)
  const block: typeof near = []
  for (const item of near) {
    const last = block.at(-1)
    if (block.length === mostLines) break
    if (last && item.gap - (last.gap + last.phrase.box[3]) > 1.3 * item.phrase.box[3]) break
    block.push(item)
  }
  return { gap: block[0]?.gap ?? Number.POSITIVE_INFINITY, near: block }
}

/** A caption with a number, such as `Figure 2.`, `Abb. 3:`, `P-205 Salt ponds` or `图 4`. */
const numbered =
  /^[\p{Lu}\p{Lo}][\p{L}]*\.?\s?(?:[A-Z]?[-.\d]*\d[a-z]?)(?:[.:)]|$|\s*[\p{Lu}\p{Lo}\p{Pd}|])/u

/** Lines at the top or bottom that stand on most pages in the same place name no figure. */
function repeatedLines(pages: ReadonlyMap<number, readonly Line[]>) {
  const count = new Map<string, number>()
  const keyOf = ({ words, box }: Line) =>
    `${Math.round(box[1] / 4)} ${textOf(words).replace(/\d+/gu, '#')}`
  for (const lines of pages.values())
    for (const key of new Set(lines.map(keyOf))) count.set(key, (count.get(key) ?? 0) + 1)
  return (line: Line) => (count.get(keyOf(line)) ?? 0) > Math.max(1, 0.6 * pages.size)
}

/** A line with more cells than two for each figure above or below it belongs to a table. */
function cellsOutsideTables(lines: readonly Line[], figures: readonly Figure[]) {
  return lines.flatMap((line) => {
    const cells = phrases([line])
    if (cells.length < 3) return cells
    const near = figures.filter(({ box: [, y, , h] }) => {
      const [, top, , high] = line.box
      return top + high > y - reach && top < y + h + reach
    })
    return cells.length > 2 * near.length ? [] : cells
  })
}

/**
 * The words that name each figure. A caption with a number comes first. One catalog has its captions
 * below the pictures and another one on the right, so then the side counts that fits most figures.
 */
export function captions(figures: readonly Figure[], pages: ReadonlyMap<number, readonly Line[]>) {
  const known = new Map<number, Phrase[]>()
  const repeated = pages.size > 2 ? repeatedLines(pages) : () => false
  const all = figures.map((figure) => {
    let words = known.get(figure.page)
    if (!words) {
      const lines = (pages.get(figure.page) ?? []).filter((line) => !repeated(line))
      const here = figures.filter(({ page }) => page === figure.page)
      words = cellsOutsideTables(lines, here)
      known.set(figure.page, words)
    }
    const here = words
    return new Map(sides.map((side) => [side, beside(figure, side, here)]))
  })
  const cost = (side: Side) =>
    all.reduce((sum, found) => sum + Math.min(2 * reach, found.get(side)?.gap ?? 2 * reach), 0)
  const order = [...sides].sort((a, b) => cost(a) - cost(b))
  return all.map((found): readonly Phrase[] => {
    const blocks = order.map((side) =>
      (found.get(side)?.near ?? [])
        .map(({ phrase }) => phrase)
        .sort((a, b) => a.box[1] - b.box[1] || a.box[0] - b.box[0]),
    )
    for (const block of blocks) {
      const start = block.findIndex(({ words }) => numbered.test(textOf(words)))
      if (start >= 0) return block.slice(start)
    }
    return blocks.find((block) => block.length) ?? []
  })
}

const textOf = (words: readonly Word[]) => words.map((word) => word.text).join(' ')

/**
 * Puts the lines of each caption together. In a catalog with two columns, one line of the page has
 * words of two products, and each product can move on its own.
 */
export function byCaption(lines: readonly Line[], captions: readonly (readonly Phrase[])[]) {
  const owners = new Map<Word | undefined, readonly Phrase[]>()
  for (const caption of captions) for (const { words } of caption) owners.set(words[0], caption)
  const done = new Set<Word | undefined>()
  const out: Line[] = []
  const add = ({ words, box }: Phrase, caption: string) => {
    if (done.has(words[0])) return
    done.add(words[0])
    out.push({ words, box, ...(caption ? { caption } : {}) })
  }
  const nameOf = (caption: readonly Phrase[] | undefined) =>
    caption?.[0] ? textOf(caption[0].words) : ''
  for (const line of lines) {
    const parts = phrases([line])
    const found = parts.map(({ words }) => owners.get(words[0]))
    const owned = found.filter((caption) => caption)
    // Several cells of one line belong to a table.
    if (parts.length < 2 || !owned.length || new Set(owned).size < owned.length) {
      add(line, nameOf(found.find((caption) => caption)))
      continue
    }
    for (const [i, part] of parts.entries()) {
      const caption = found[i]
      if (caption) for (const phrase of caption) add(phrase, nameOf(caption))
      else add(part, '')
    }
  }
  return out
}

/** Pairs figures whose captions have the most rare words in common. */
export function sameCaptions<T extends { readonly caption: readonly Phrase[] }>(
  old: readonly T[],
  next: readonly T[],
) {
  const count = new Map<string, number>()
  const tokens = new Map<T, Set<string>>()
  for (const item of [...old, ...next]) {
    // The lines after a caption with a number can belong to the next paragraph.
    const [first] = item.caption
    const lines = first && numbered.test(textOf(first.words)) ? [first] : item.caption
    const words = new Set(
      lines.flatMap(({ words }) => words.map((word) => word.text.toLowerCase())),
    )
    tokens.set(item, words)
    for (const word of words) count.set(word, (count.get(word) ?? 0) + 1)
  }
  const all = old.length + next.length
  const weight = (word: string) => Math.log((2 * all + 2) / (count.get(word) ?? 1))
  const index = new Map<string, T[]>()
  for (const item of old)
    for (const word of tokens.get(item) ?? []) {
      const list = index.get(word)
      if (list) list.push(item)
      else index.set(word, [item])
    }
  const scored: { one: T; other: T; score: number }[] = []
  for (const item of next) {
    const own = tokens.get(item) ?? new Set()
    const shared = new Map<T, number>()
    for (const word of own) {
      const list = index.get(word) ?? []
      // A word of most captions tells nothing.
      if (list.length > Math.max(8, old.length / 3)) continue
      for (const other of list) shared.set(other, (shared.get(other) ?? 0) + weight(word))
    }
    for (const [other, sum] of shared) {
      let total = 0
      for (const word of new Set([...own, ...(tokens.get(other) ?? [])])) total += weight(word)
      const score = sum / total
      if (score > 0.3) scored.push({ one: item, other, score })
    }
  }
  scored.sort((a, b) => b.score - a.score)
  const partners = new Map<T, T>()
  const taken = new Set<T>()
  for (const { one, other } of scored) {
    if (partners.has(one) || taken.has(other)) continue
    partners.set(one, other)
    taken.add(other)
  }
  return partners
}
