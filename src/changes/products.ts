import { blocksOf, mostLines } from './blocks.ts'
import { headingsOf } from './headings.ts'
import { around, type Line, type Phrase, phrases, textOf } from './lines.ts'
import { currency, keyOf, pairNames } from './names.ts'
import type { Figure, Paper } from './paper.ts'

/** A picture with the lines that belong to it, such as a product of a catalog. */
export interface Product {
  readonly page: number
  readonly figure: Figure
  lines: readonly Phrase[]
  /** The line that stays the same from one version to the next, such as a code. */
  name?: string
}
export interface Products {
  readonly old: readonly Product[]
  readonly new: readonly Product[]
  /** The same product in the other file, in both directions. */
  readonly partners: Map<Product, Product>
  /** Pairs without a name, whose pictures or prices differ. They can be two products. */
  readonly doubt: Set<Product>
}

interface Side {
  readonly paper: Paper
  readonly lines: ReadonlyMap<number, readonly Line[]>
}

/** Smaller pictures are icons beside the lines of a product. */
const icon = 64
const area = ([, , w, h]: readonly number[]) => (w ?? 0) * (h ?? 0)

/** Pictures that can show a product: no icon, no background and no logo of all pages. */
function shown({ paper, lines }: Side) {
  const pages = Map.groupBy(paper.figures, ({ stored }) => stored)
  return paper.figures.filter(({ page, box, stored }) => {
    if (!lines.has(page) || Math.min(box[2], box[3]) < icon / 2 || Math.max(box[2], box[3]) < icon)
      return false
    if (area(box) > 0.6 * area([0, 0, ...(paper.pages[page - 1]?.grid ?? [1, 1])])) return false
    const same = (pages.get(stored) ?? []).filter((one) =>
      one.box.every((v, i) => Math.abs(v - (box[i] ?? 0)) < 4),
    )
    return same.length < Math.max(3, 0.6 * paper.pages.length)
  })
}

/** `Figure 3`, `Abb. 12` and `Photo 4` count the pictures of a report. */
const counted = /^([\p{Lu}\p{Lo}]\p{L}*\.?)\s?\d{1,3}(?:[.:)]?\s|[.:)]?$)/u
const mostWords = 40

/** The products of a catalog stand on many of its pages, and there is not much other text on them. */
const [leastPages, leastText] = [0.3, 0.25]
const wordsIn = (lines: readonly { readonly words: readonly unknown[] }[]) =>
  lines.reduce((sum, { words }) => sum + words.length, 0)

/** A catalog has a few pictures at least, and most of them have two or more short lines. */
function isCatalog(items: readonly Product[], figures: number, { lines: pages }: Side) {
  const used = new Set(items.map(({ page }) => page))
  const own = items.reduce((sum, { lines }) => sum + wordsIn(lines), 0)
  const all = [...used].reduce((sum, page) => sum + wordsIn(pages.get(page) ?? []), 0)
  if (used.size < leastPages * pages.size || own < leastText * all) return false
  const short = items.filter(
    ({ lines }) => lines.length <= mostLines && wordsIn(lines) <= mostWords,
  )
  const several = short.filter(({ lines }) => lines.length > 1)
  const heads = short.flatMap(({ lines }) =>
    lines.map(({ words }) =>
      words.some(({ text }) => currency.test(text)) ? undefined : counted.exec(textOf(words))?.[1],
    ),
  )
  let numbered = 0
  for (const [head, { length }] of Map.groupBy(heads, (head) => head))
    if (head && length > 2) numbered += length
  return (
    several.length >= 3 &&
    several.length >= 0.5 * items.length &&
    short.length >= 0.8 * items.length &&
    items.length >= 0.5 * figures &&
    numbered < 0.3 * items.length
  )
}

/** Finds the products of two catalogs and pairs them by name. Nothing for other documents. */
export function findProducts(before: Side, after: Side): Products | undefined {
  const [olds, news] = [before, after].map((side) => {
    const figures = shown(side)
    const items = [...blocksOf(figures, side.lines)].map(
      ([figure, lines]): Product => ({ page: figure.page, figure, lines }),
    )
    return isCatalog(items, figures.length, side) ? items : []
  })
  if (!olds?.length || !news?.length) return
  let { partners, names } = pairNames(olds, news)
  const heads = headingsOf(olds, news, partners)
  if (heads.size) {
    for (const item of [...olds, ...news])
      item.lines = item.lines.filter((line) => !heads.has(line))
    ;({ partners, names } = pairNames(olds, news))
  }
  for (const [item, lines] of names) item.name = textOf(lines.flatMap(({ words }) => words))
  const products = { old: olds, new: news, partners: new Map(partners), doubt: new Set<Product>() }
  release(products, before, after)
  return products
}

/** Text around the products can stand near one of them in one of the files only. */
function release({ old, new: news, partners }: Products, before: Side, after: Side) {
  const others = ({ lines }: Side, items: readonly Product[]) => {
    const own = new Set(items.flatMap((item) => item.lines.map(({ words }) => words[0])))
    return new Set(
      [...lines.values()].flatMap((lines) =>
        phrases(lines).flatMap(({ words }) => (own.has(words[0]) ? [] : [keyOf(words)])),
      ),
    )
  }
  const [oldText, newText] = [others(before, old), others(after, news)]
  for (const [items, text] of [
    [old, newText],
    [news, oldText],
  ] as const)
    for (const item of items) {
      const known = new Set(partners.get(item)?.lines.map(({ words }) => keyOf(words)))
      item.lines = item.lines.filter(({ words }) => {
        const key = keyOf(words)
        return known.has(key) || !text.has(key)
      })
    }
}

/**
 * The lines of a page with each line of a product on its own. In a catalog with two columns, one
 * line of the page has words of two products.
 */
export function splitLines(lines: readonly Line[], own: ReadonlySet<Phrase>): Line[] {
  const byWord = new Map([...own].map((line) => [line.words[0], line]))
  return lines.flatMap((line): Line[] => {
    const parts = phrases([line])
    if (!parts.some(({ words }) => byWord.has(words[0]))) return [line]
    const out: Line[] = []
    let rest: Phrase[] = []
    const close = () => {
      if (rest.length)
        out.push({
          words: rest.flatMap(({ words }) => words),
          box: around(rest.map(({ box }) => box)),
        })
      rest = []
    }
    for (const part of parts) {
      const product = byWord.get(part.words[0])
      if (!product) {
        rest.push(part)
        continue
      }
      close()
      out.push(product)
    }
    close()
    return out
  })
}
