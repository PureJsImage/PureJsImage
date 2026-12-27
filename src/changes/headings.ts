import type { Phrase } from './lines.ts'
import { keyOf, type Named } from './names.ts'

/** A product with its page. */
export interface OnPage extends Named {
  readonly page: number
}

/** The first line of each page that stands at a product, and that product. */
function topsOf<T extends OnPage>(items: readonly T[]) {
  const tops = new Map<number, { item: T; line: Phrase }>()
  for (const item of items) {
    const [line] = item.lines
    const top = tops.get(item.page)
    if (line && item.lines.length > 1 && (!top || line.box[1] < top.line.box[1]))
      tops.set(item.page, { item, line })
  }
  return tops
}

/** A heading is this much higher than the first lines of the other products. */
const higher = 1.12
const near = (a: number, b: number, by: number) => Math.abs(a - b) <= by

/** Headings that are higher than the first line of every other product on their pages. */
function highLines<T extends OnPage>(items: readonly T[]) {
  const tops = topsOf(items)
  const onPage = Map.groupBy(items, ({ page }) => page)
  const several = [...tops].flatMap(([page, { item, line }]) => {
    const others = (onPage.get(page) ?? []).filter((one) => one !== item)
    return others.length ? [{ line, others }] : []
  })
  const high = several.filter(({ line, others }) =>
    others.every(({ lines: [first] }) => !first || line.box[3] > higher * first.box[3]),
  )
  return high.length > 0.8 * several.length ? high.map(({ line }) => line) : []
}

/**
 * Finds the headings of pages that stand so close above a product that they look like its first line.
 * A heading stays on its page when the products move to other pages.
 */
export function headingsOf<T extends OnPage>(
  olds: readonly T[],
  news: readonly T[],
  partners: ReadonlyMap<T, T>,
): ReadonlySet<Phrase> {
  const [before, after] = [topsOf(olds), topsOf(news)]
  const byText = new Map([...after.values()].map((top) => [keyOf(top.line.words), top]))
  const known: Phrase[] = []
  let moved = 0
  for (const { item, line } of before.values()) {
    const partner = partners.get(item)
    if (!partner) continue
    const key = keyOf(line.words)
    const other = byText.get(key)
    if (partner.lines.some(({ words }) => keyOf(words) === key)) {
      if (partner.page !== item.page) moved++
    } else if (other && other.item !== partner) known.push(line, other.line)
  }
  if (known.length <= 2 * moved) known.length = 0
  if (!known.length) known.push(...highLines(olds), ...highLines(news))
  const isKnown = ({ box }: Phrase) =>
    known.some((one) => near(one.box[3], box[3], 1.5) && near(one.box[1], box[1], 1.5 * box[3]))
  return new Set(
    [...before.values(), ...after.values()].flatMap(({ line }) => (isKnown(line) ? [line] : [])),
  )
}
