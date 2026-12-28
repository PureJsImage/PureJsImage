import type { Area } from '../engine/types.ts'
import { escaped } from '../escaped.ts'
import { type Place as Found, small, termsOf } from './find.ts'
import type { Grid } from './paper.ts'

/** Words that are enough to name a place. */
const mostWords = 5
type Place = {
  readonly page: number
  readonly context: Pick<
    Found['context'],
    'label' | 'headings' | 'line' | 'row' | 'around' | 'parts'
  >
}

/** Text of a file or a citation. It cannot end its quotes or change what stands around it. */
export const quoted = (text: string) =>
  escaped(JSON.stringify(text.length > 60 ? `${text.slice(0, 57).trimEnd()}...` : text))

/** The row and the headings of a place in a table. */
export const whereOf = ({ page, context }: Place) =>
  [
    `on page ${page}`,
    ...(context.label ? [`in the row ${quoted(context.label)}`] : []),
    ...(context.headings.length ? [`under ${quoted(context.headings.join(' > '))}`] : []),
  ].join(' ')

/** In running text the words next to a place say most. */
const spotOf = (place: Place) =>
  place.context.line ? `${whereOf(place)} in ${quoted(place.context.line)}` : whereOf(place)

const textsOf = ({ context: { label, row, headings, around, line } }: Place) => [
  around,
  line,
  label,
  ...headings,
  row,
]

/** The few words of a text that say most, among those that stand around no other place. */
function ownWords(text: string, others: ReadonlySet<string>) {
  const words = text.split(/\s+/u).filter((word) => word)
  const values = words.map((word) => {
    const own = termsOf(word).filter((term) => !others.has(term) && !small.has(term))
    // Words say more than numbers, and long ones more than units.
    return Math.max(0, ...own.map((term) => (/^\p{L}{4}/u.test(term) ? 3 : 1)))
  })
  let [best, most, count] = [0, 0, 0]
  for (let from = 0; from < words.length; from++) {
    if (!values[from]) continue
    let sum = 0
    for (let i = from; i < Math.min(words.length, from + mostWords); i++) {
      if (!values[i]) continue
      sum += values[i] ?? 0
      if (sum > most) [best, most, count] = [from, sum, i + 1 - from]
    }
  }
  return words
    .slice(best, best + count)
    .join(' ')
    .replace(/[,;:.]+$/u, '')
}

/** "in the upper part of the page", or how two places in the same part lie to each other. */
function positionOf(place: Area, others: readonly Area[], { width, height }: Grid) {
  const middle = (area: Area) => (area.y + area.height / 2) / height
  const partOf = (area: Area) => Math.min(2, Math.floor(3 * middle(area)))
  const own = partOf(place)
  const name = ['in the upper part', 'in the middle', 'in the lower part'][own]
  const beside = others.filter((other) => partOf(other) === own)
  if (!beside.length) return `${name} of the page`
  const down = place.y + place.height / 2
  const across = (100 * (place.x + place.width / 2)) / width
  return `${Math.round((100 * down) / height)}% down and ${Math.round(across)}% across the page`
}

export interface Choice {
  /** Where each place is, in words that hold for no other one. */
  readonly texts: readonly string[]
  /** Unset when the words around some places are the same, so that `near` cannot tell them apart. */
  readonly byWords: boolean
}

/** Say of the first places what the others do not have. */
export function choiceOf(
  places: readonly Place[],
  shown: number,
  grids: ReadonlyMap<number, Grid>,
): Choice {
  let byWords = true
  const pages = new Set(places.map(({ page }) => page))
  const texts = places.slice(0, shown).map((place) => {
    const others = places.filter((other) => other !== place && other.page === place.page)
    const where = spotOf(place)
    const { label, headings, line } = place.context
    const said = [label, ...headings, line].flatMap(termsOf)
    // The words tell a place apart when each other one lacks some of them.
    const isClear = others.every((other) => {
      const around = new Set(textsOf(other).flatMap(termsOf))
      return said.some((term) => !around.has(term))
    })
    if (isClear) return where
    const terms = new Set(others.flatMap(textsOf).flatMap(termsOf))
    for (const text of textsOf(place)) {
      const own = ownWords(text, terms)
      if (own) return `${where} with ${quoted(own)}`
    }
    byWords = false
    const grid = grids.get(place.page)
    const areas = others.flatMap(({ context }) => context.parts[0] ?? [])
    const [own] = place.context.parts
    return own && grid ? `${where} ${positionOf(own, areas, grid)}` : where
  })
  return { texts: texts.map((text) => shorter(text, pages.size)), byWords }
}

/** The page is said once when all places are on it. */
const shorter = (text: string, pages: number) =>
  pages > 1 ? text : text.replace(/^on page \d+ ?/u, '')
