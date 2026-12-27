import { type Carried, carriedFrom, type Joined, type PageSide } from './carried.ts'
import { Surroundings } from './context.ts'
import { type Placed, placed } from './direction.ts'
import type { Paper } from './paper.ts'
import { type Running, type RunningLines, titleWithout } from './running.ts'
import type { Look } from './table.ts'
import { type FoundTable, tablesIn } from './table-kinds.ts'
import { areAlike, type GoesOn, goOn, headingsOf, lacksHeadings, type More } from './table-pages.ts'
import type { Turn } from './turn.ts'

/** Pages before a single page on which the headings of its first table are looked for. */
const mostBack = 20

/** A table with the page, or the two pages, that it was read from. */
export interface Part extends FoundTable {
  readonly look: Look
  readonly joined?: Joined
  readonly goesOn?: GoesOn
}

/** All tables of one direction of a page. */
interface Side {
  readonly scale: number
  readonly place: PageSide
  readonly all: readonly FoundTable[]
}

/** The words of a page by their directions, without the lines that come again on other pages. */
export async function sidesOf(paper: Paper, page: number, running: Running) {
  const grid = await paper.grid(page)
  const text = await paper.text(page)
  const words = placed(text.words, grid)
  const hidden = new Set(words.filter((_, i) => running.words.has(i)))
  const around = new Surroundings(paper, page, grid, words, hidden)
  const sideOf = async (turn: Turn, first: Placed): Promise<Side> => {
    const { look, scale } = await around.look(turn, first)
    const footers = [...hidden]
      .filter((word) => word.turn === turn && 2 * word.y * scale > look.height)
      .map(({ y }) => y * scale)
    const place = {
      page,
      turn,
      look,
      bottom: Math.min(0.95 * look.height, ...footers),
      from: running.from.has(turn),
      to: running.to.has(turn),
    }
    return { scale, place, all: tablesIn(look) }
  }
  return { grid, text, words, turns: Map.groupBy(words, ({ turn }) => turn), sideOf }
}

const endOf = ({ model: { area }, joined }: Part) => area.y + area.height - (joined?.shift ?? 0)

/** The tables of a page, the first one with what it has from the page before. */
export const partsOf = ({ all, place }: Side, more: More | undefined): readonly Part[] => [
  ...(more
    ? [more, ...more.others.map((one) => ({ ...one, look: more.look, joined: more.joined }))]
    : []),
  ...all.filter((one) => !more?.replaced.has(one)).map((one) => ({ ...one, look: place.look })),
]

export const lowestOf = (parts: readonly Part[]) =>
  parts.reduce<Part | undefined>(
    (low, one) => (low && endOf(low) >= endOf(one) ? low : one),
    undefined,
  )

/** What a page leaves for the next one. */
export function carriedOf(
  { place }: Side,
  parts: readonly Part[],
  before: Carried | undefined,
): Carried | undefined {
  const lowest = lowestOf(parts)
  if (lowest?.kind !== 'table') return
  const bottom = place.bottom + (lowest.joined?.shift ?? 0)
  return carriedFrom(
    { ...place, look: lowest.look, bottom },
    lowest.model,
    lowest.goesOn?.headingsOn === undefined ? undefined : before,
  )
}

/** Where the last table of a page begins: here, on a page before, or nowhere without a table. */
function startOf({ all, place }: Side, below: readonly string[]) {
  const down = all
    .filter(({ kind }) => kind === 'table')
    .toSorted((a, b) => a.model.area.y - b.model.area.y)
  const [first, last] = [down[0], down.at(-1)]
  if (!first || !last) return 'nowhere'
  const { title } = last.model
  const isNew = title && titleWithout(title.text) === title.text
  if (last !== first) return isNew || !lacksHeadings(last.model) ? 'here' : 'before'
  // Headings that are printed on each page are there without the first page.
  const isAgain = areAlike(headingsOf(first.model), below)
  return (isNew && !place.from) || isAgain ? 'here' : 'before'
}

/** What the pages before a page leave for it, when they were not read. */
export async function carriedInto(
  paper: Paper,
  running: RunningLines,
  page: number,
): Promise<Carried | undefined> {
  if (!(await running.mayGoOn(page))) return
  const main = async (number: number) => {
    const { turns, sideOf } = await sidesOf(paper, number, await running.on(number))
    const [turn, own] = [...turns].reduce((most, one) =>
      one[1].length > most[1].length ? one : most,
    )
    return own[0] && own.length > 2 ? sideOf(turn, own[0]) : undefined
  }
  const headings = (side: Side | undefined) =>
    side?.all.filter(({ kind }) => kind === 'table').flatMap(({ model }) => headingsOf(model)) ?? []
  const own = await main(page)
  // A page with rows alone has no table without the page before.
  if (!own) return
  let below = headings(own)
  const chain: Side[] = []
  let isCut = true
  for (let number = page - 1; number > 0 && chain.length < mostBack; number--) {
    const text = await paper.text(number)
    const side =
      text.unread === undefined && !text.readBy && text.words.length
        ? await main(number)
        : undefined
    paper.forget(number)
    const start = side ? startOf(side, below) : 'nowhere'
    if (!side || start === 'nowhere') {
      isCut = false
      break
    }
    chain.unshift(side)
    if (start === 'here' || number === 1) {
      isCut = false
      break
    }
    below = headings(side)
  }
  let carried: Carried | undefined
  for (const side of chain) {
    const more = carried && goOn(carried, side.place, side.all)
    carried = carriedOf(side, partsOf(side, more), carried)
  }
  return carried && { ...carried, isCut }
}
