import type { AbortOptions } from '../abort.ts'
import { throwIfAborted } from '../abort.ts'
import { nextTurn } from '../engine/turn.ts'
import { checkHost } from '../host-globals.ts'
import { around, type Token } from './lines.ts'
import { type Drift, driftOf, type Move, straightened, strongestMoved } from './moves.ts'
import type { Origin } from './origin.ts'
import type { Look, Paper } from './paper.ts'
import { type Box, meets } from './places.ts'
import type { Planes } from './planes.ts'
import type { Failure } from './report.ts'
import {
  hideWords,
  type Share,
  type Spot,
  shareOf,
  sharpEdges,
  softened,
  spots,
  strongest,
  turned,
  type Unlike,
  unlike,
} from './sight.ts'
import type { Matched } from './wording.ts'

/** Pixels of a compared page for one pixel of the page grid: enough for the small print. */
export const pageDetail = 1.7

/** Weaker differences come from another program that wrote the same page. */
export const leastUnlike = 14

/** How far the words of each place moved, in pixels of the page grid. */
type Moves = readonly (Move | undefined)[]

/** A page of the new file and its page of the old file, as a reader sees them. */
export interface PagePair {
  readonly old: number
  readonly new: number
  /** Quarters that the new page is turned by, clockwise. */
  readonly turn: number
  /** One of the files does not have its own letters, so that some words are drawn with other ones. */
  readonly otherLetters: boolean
  /** Some colors are only close to what a page asks for, so they prove no change. */
  readonly rough: boolean
  /** Places that differ, in pixels of the new page grid. With other letters, the words are left out. */
  readonly spots: readonly Spot[]
  /** The largest difference in the place of a word or a figure, on the page grid of one file. */
  strongest(box: Box, side: 'old' | 'new', what: 'word' | 'figure'): number
  /** How much of a figure on the new page is different. */
  share(box: Box): Share
  /**
   * The differences in these places of the new page when both pages are drawn twice as large. Thin
   * lines and dense patterns depend on where their pixels fall, so that two programs draw the same
   * ones in another way. This is gone in a larger drawing, and a change is not. With a move, the
   * place is also compared with the old page moved by that much, and the smaller difference counts.
   */
  closer(boxes: readonly Box[], moves?: Moves): Promise<number[]>
  /** From the page grid of the old page to that of the new one, and back. */
  toNew(box: Box): Box
  toOld(box: Box): Box
}

/** Two pages with the same stored commands, fonts and pictures. */
const equalPair = (old: number, page: number): PagePair => ({
  old,
  new: page,
  turn: 0,
  otherLetters: false,
  rough: false,
  spots: [],
  strongest: () => 0,
  share: () => ({ clear: 0, edges: 0 }),
  closer: async (boxes) => boxes.map(() => 0),
  toNew: (box) => box,
  toOld: (box) => box,
})

/** Parts that cannot be compared, because one of the files cannot be drawn there. */
export interface Lost {
  readonly old: { readonly page: number; readonly box: Box }[]
  readonly new: { readonly page: number; readonly box: Box }[]
}

/** Says for a page of the old and of the new file if they are stored in the same way. */
export type Equal = (from: number, page: number) => Promise<boolean>

interface Side {
  readonly paper: Paper
  readonly boxes: ReadonlyMap<number, readonly Box[]>
}

/** More places come from one drawing of the area around all of them. */
const mostDrawings = 4
/** One more drawing of a scan takes as long as this many pixels of the page grid. */
const drawingCost = 20_000

const area = ([, , w, h]: Box) => w * h

/**
 * Puts places of a scan into groups for one drawing each. A scan has many pixels and few commands, so
 * a few small drawings are faster than a large one.
 */
function groupsOf(places: readonly Box[]): readonly (readonly Box[])[] {
  let groups = places.map((place) => ({ box: place, places: [place] }))
  for (let count = 0; count !== groups.length; ) {
    count = groups.length
    const joined: typeof groups = []
    for (const one of groups) {
      const near = joined.find(
        ({ box }) => area(around([box, one.box])) < area(box) + area(one.box) + drawingCost,
      )
      if (near) {
        near.box = around([near.box, one.box])
        near.places.push(...one.places)
      } else joined.push(one)
    }
    groups = joined
  }
  const cost = groups.reduce((sum, { box }) => sum + area(box) + drawingCost, 0)
  return cost < area(around(places)) ? groups.map((group) => group.places) : [places]
}

/** Fewer words at their old place say that the text runs in another way. */
const leastStill = 0.2
/** More lines of a page say nothing new about how it is set. */
const mostLines = 1000

/**
 * The share of lines that stand on the same place with the same width. Another program can divide a
 * line into other words, and a number that comes back on a calendar can have another partner.
 */
function linesStanding(olds: readonly Token[], news: readonly Token[]) {
  const linesOf = (tokens: readonly Token[]) =>
    [...new Set(tokens.map(({ line }) => line.box))].slice(0, mostLines)
  const [one, two] = [linesOf(olds), linesOf(news)]
  const standing = two.filter(([x, y, w, h]) =>
    one.some(
      ([u, v, p, q]) =>
        Math.abs(x - u) < 3 &&
        Math.abs(w - p) < 3 &&
        Math.abs(2 * (y - v) + h - q) < Math.min(h, q),
    ),
  )
  return standing.length / Math.max(1, two.length)
}

/** Draws pages of both files and compares them. Each pair is drawn once. */
export class Looks {
  readonly pairs = new Map<number, PagePair>()
  readonly lost: Lost = { old: [], new: [] }
  readonly failed: Failure[] = []
  /** Pages with commands that make no sense. */
  readonly broken = { old: new Set<number>(), new: new Set<number>() }
  readonly #one: Side
  readonly #two: Side
  readonly #equal: Equal
  readonly #abort: AbortOptions
  readonly #tried = new Set<string>()

  constructor(one: Side, two: Side, equal: Equal, abort: AbortOptions) {
    this.#one = one
    this.#two = two
    this.#equal = equal
    this.#abort = abort
  }

  /** Compares a page of the new file with one of the old file. */
  async compare(from: number, page: number): Promise<PagePair | undefined> {
    const [one, two] = [this.#one, this.#two]
    const [before, after] = [one.paper.pages[from - 1], two.paper.pages[page - 1]]
    const pair = this.pairs.get(page)
    if (!before || !after || pair?.old === from || this.#tried.has(`${from} ${page}`)) return pair
    this.#tried.add(`${from} ${page}`)
    await nextTurn()
    throwIfAborted(this.#abort.signal)
    if (await this.#equal(from, page)) {
      const equal = equalPair(from, page)
      this.pairs.set(page, equal)
      return equal
    }
    const look = async (side: 'old' | 'new', width: number) => {
      const [{ paper }, number] = side === 'old' ? [one, from] : [two, page]
      const fail = (message: string) =>
        this.failed.push({ file: `${side}, page ${number}`, message })
      try {
        const found = await paper.look(number, width)
        const [first] = found.missing
        if (first) fail(first.message)
        if (found.broken) this.broken[side].add(number)
        return found
      } catch (error) {
        throwIfAborted(this.#abort.signal)
        checkHost(error)
        fail(error instanceof Error ? error.message : 'Check the page.')
        this.lost.old.push({ page: from, box: [0, 0, ...before.grid] })
        this.lost.new.push({ page, box: [0, 0, ...after.grid] })
        return
      }
    }
    const part: Part = async (side, box) => {
      const [{ paper }, number] = side === 'old' ? [one, from] : [two, page]
      const picture = paper.part(number, box, 2 * pageDetail)
      try {
        return await picture.read(picture.width, picture.height)
      } catch (error) {
        throwIfAborted(this.#abort.signal)
        checkHost(error)
        return
      }
    }
    const isScan = !before.words && !after.words
    const found = await lookAt([from, before.grid], [page, after.grid], look, part, isScan, () => [
      one.boxes.get(from) ?? [],
      two.boxes.get(page) ?? [],
    ])
    if (!found) return
    const { toNew, toOld } = found.pair
    for (const [box, side] of found.missing) {
      this.lost.new.push({ page, box: side === 'old' ? toNew(box) : box })
      this.lost.old.push({ page: from, box: side === 'old' ? box : toOld(box) })
    }
    this.pairs.set(page, found.pair)
    return found.pair
  }

  /**
   * Compares the pages that belong together, where the words alone cannot tell that they are equal.
   * `then` can use the drawings of both pages again before the next ones take their place.
   */
  async compareAll(
    { free, heads, tokens }: Matched,
    pages: Origin,
    isPicture: (page: number) => boolean,
    then: (pair: PagePair) => Promise<void>,
  ) {
    const seen = ({ paper }: Side, side: 'old' | 'new') =>
      new Set([
        ...paper.figures.map(({ page }) => page),
        ...paper.pages.filter((page) => page.drawings).map(({ page }) => page),
        ...free[side].map(({ page }) => page),
        ...heads.flatMap((head) => head[side]?.page ?? []),
      ])
    const [olds, news] = [seen(this.#one, 'old'), seen(this.#two, 'new')]
    for (const { page, grid } of this.#two.paper.pages) {
      const { page: from, still } = pages.get(page) ?? { page: 0, still: 0 }
      const before = this.#one.paper.pages[from - 1]
      if (!before || !(olds.has(from) || news.has(page) || isPicture(page))) continue
      const upright = before.grid[0] < before.grid[1] === grid[0] < grid[1]
      if (upright && still < leastStill && !isPicture(page)) {
        const on = (all: readonly Token[], page: number) => all.filter((one) => one.page === page)
        if (linesStanding(on(tokens.old, from), on(tokens.new, page)) < leastStill) continue
      }
      const pair = await this.compare(from, page)
      if (pair) await then(pair)
    }
  }
}

type Grid = readonly [number, number]
type Part = (side: 'old' | 'new', box: Box) => Promise<Planes | undefined>

/** Draws a page of each file once and compares them. Nothing when they have another size. */
async function lookAt(
  [from, one]: readonly [number, Grid],
  [page, two]: readonly [number, Grid],
  look: (side: 'old' | 'new', width: number) => Promise<Look | undefined>,
  part: Part,
  isScan: boolean,
  words: () => readonly [readonly Box[], readonly Box[]],
) {
  const fits = (w: number, h: number) => Math.abs(w - two[0]) < 2 && Math.abs(h - two[1]) < 3
  const turns = fits(...one) ? [0] : fits(one[1], one[0]) ? [1, 3] : []
  if (!turns.length) return
  const width = Math.round(two[0] * pageDetail)
  const after = await look('new', width)
  if (!after) return
  const { planes } = after
  // The old page gets the same scale, also when it stands upright and the new one does not.
  const own = turns[0] ? Math.round((planes.width * one[0]) / one[1]) : width
  const before = await look('old', own)
  if (!before) return
  const { width: w, height: h } = planes
  const views = turns.map((turn) => {
    const { planes: own } = before
    const view = !turn && own.height === h ? own : turned(own, turn, w, h)
    const found = unlike(view, planes)
    return { turn, view, found, sum: found.blocks.reduce((sum, v) => sum + v, 0) }
  })
  const [best] = views.sort((a, b) => a.sum - b.sum)
  if (!best) return
  const { turn } = best
  const drift = best.found.blocks.some((v) => v >= leastUnlike)
    ? driftOf(best.view, planes)
    : undefined
  const view = drift ? straightened(best.view, drift) : best.view
  const found = drift ? unlike(view, planes) : best.found
  const scale = w / two[0]
  const { toNew } = turnedBy(turn, two)
  const otherLetters = before.replaced.join() !== after.replaced.join()
  const [olds, news] = otherLetters ? words() : [[], []]
  const covered = [...olds.map(toNew), ...news]
  const quiet = otherLetters ? { ...found, blocks: found.blocks.slice() } : found
  const places = covered.map(([x, y, w, h]): Box => [x * scale, y * scale, w * scale, h * scale])
  if (otherLetters) hideWords(quiet, view, planes, places, scale)
  const other = spots(quiet, view, planes, leastUnlike).map((spot) => {
    const placed = ([x, y, w, h]: Box): Box => [x / scale, y / scale, w / scale, h / scale]
    return { ...spot, box: placed(spot.box), core: placed(spot.core) }
  })
  const pair = pairOf({
    pages: [from, page],
    grid: two,
    turn,
    scale,
    found,
    quiet,
    sharp: other.length ? sharpEdges(view, planes, found) : new Uint8Array(),
    spots: other,
    covered,
    otherLetters,
    rough: before.rough || after.rough,
    drift,
    part,
    isScan,
  })
  const missing = [
    ...before.missing.map(({ box }) => [box, 'old'] as const),
    ...after.missing.map(({ box }) => [box, 'new'] as const),
  ]
  return { pair, missing }
}

/** From the page grid of the old page to that of the new one, and back. */
function turnedBy(turn: number, [wide, high]: Grid) {
  const toNew = ([x, y, w, h]: Box): Box =>
    turn === 1 ? [wide - y - h, x, h, w] : turn === 3 ? [y, high - x - w, h, w] : [x, y, w, h]
  const toOld = ([x, y, w, h]: Box): Box =>
    turn === 1 ? [y, wide - x - w, h, w] : turn === 3 ? [high - y - h, x, h, w] : [x, y, w, h]
  return { toNew, toOld }
}

interface Seen {
  readonly pages: readonly [number, number]
  /** Size of the new page. */
  readonly grid: Grid
  readonly turn: number
  /** Pixels of the drawing for one pixel of the page grid. */
  readonly scale: number
  readonly found: Unlike
  /** The same without the words that are drawn with other letters. */
  readonly quiet: Unlike
  readonly sharp: Uint8Array
  readonly spots: readonly Spot[]
  /** Places of these words. */
  readonly covered: readonly Box[]
  readonly otherLetters: boolean
  readonly rough: boolean
  /** In pixels of the drawing. */
  readonly drift: Drift | undefined
  readonly part: Part
  readonly isScan: boolean
}

const steps = [-1, 0, 1]
/** Turns a part of a page. The edge of the part can lie on another pixel then. */
function fitted(view: Planes, turn: number, planes: Planes): Planes {
  const { width, height } = planes
  const tries = steps.flatMap((right) =>
    steps.map((below) => {
      const own = turned(view, turn, width, height, [right, below])
      const differs = unlike(own, planes, 2).blocks.reduce((sum, block) => sum + block, 0)
      return { own, differs }
    }),
  )
  return tries.reduce((best, one) => (one.differs < best.differs ? one : best)).own
}

/** Answers questions about two pages. It lives on, so it must not hold the drawings. */
function pairOf(seen: Seen): PagePair {
  const {
    grid,
    turn,
    scale,
    found,
    quiet,
    sharp,
    spots,
    covered,
    otherLetters,
    drift,
    part,
    isScan,
  } = seen
  const [wide, high] = grid
  const { toNew, toOld } = turnedBy(turn, grid)
  const drawn = ([x, y, w, h]: Box, room: number): Box => [
    (x - room) * scale,
    (y - room) * scale,
    (w + 2 * room) * scale,
    (h + 2 * room) * scale,
  ]
  const drawAgain = async (box: Box, parts: readonly Box[], moves: Moves) => {
    await nextTurn()
    const [view, planes] = [await part('old', toOld(box)), await part('new', box)]
    if (!view || !planes) return parts.map(() => 255)
    const { width, height } = planes
    const same = !turn && view.width === width && view.height === height
    const own = same ? view : fitted(view, turn, planes)
    const other = unlike(softened(own), softened(planes), 2)
    const scale = width / box[2]
    const place = ([x, y, w, h]: Box): Box => [
      (x - box[0]) * scale,
      (y - box[1]) * scale,
      w * scale,
      h * scale,
    ]
    hideWords(other, own, planes, covered.map(place), scale)
    return parts.map((part, i) => {
      const [differs, move] = [strongest(other, place(part)), moves[i]]
      if (!move || differs < leastUnlike) return differs
      const [right, below] = move
      const moved = strongestMoved(own, planes, place(part), [right * scale, below * scale])
      return Math.min(differs, moved)
    })
  }
  const lookAgain = async (places: readonly Box[], moves: Moves) => {
    const results = places.map(() => 255)
    const many = places.length > mostDrawings
    for (const group of !many ? [] : isScan ? groupsOf(places) : [places]) {
      const at = group.map((place) => places.indexOf(place))
      const found = await drawAgain(
        around(group),
        group,
        at.map((i) => moves[i]),
      )
      for (const [k, i] of at.entries()) results[i] = found[k] ?? 0
    }
    const left = places.filter((_, i) => (results[i] ?? 0) >= leastUnlike)
    // Parts of a turned page do not all lie on the same pixels.
    if (left.length <= mostDrawings)
      for (const [i, place] of places.entries())
        if (left.includes(place)) results[i] = (await drawAgain(place, [place], [moves[i]]))[0] ?? 0
    return results
  }
  const drifted = ([x, y, w, h]: Box): Move | undefined =>
    drift && [drift.right((x + w / 2) * scale) / scale, drift.below((y + h / 2) * scale) / scale]
  const known = new Map<string, number>()
  return {
    old: seen.pages[0],
    new: seen.pages[1],
    turn,
    otherLetters,
    rough: seen.rough,
    spots,
    strongest: (box, side, what) =>
      strongest(what === 'word' ? found : quiet, drawn(side === 'old' ? toNew(box) : box, 1)),
    share: (box) => shareOf(quiet, sharp, drawn(box, 0), leastUnlike),
    async closer(boxes, moves = []) {
      // The old and the new picture on one place ask for the same.
      const fresh = [...new Map(boxes.map((box) => [box.join(), box])).values()].filter(
        (box) => !known.has(box.join()),
      )
      const near = fresh.map(([x, y, w, h]): Box => {
        const [left, top] = [Math.max(0, Math.floor(x) - 6), Math.max(0, Math.floor(y) - 6)]
        const [right, bottom] = [Math.ceil(x + w) + 6, Math.ceil(y + h) + 6]
        return [left, top, Math.min(wide, right) - left, Math.min(high, bottom) - top]
      })
      const results = await lookAgain(
        near,
        fresh.map((box) => drifted(box) ?? moves[boxes.indexOf(box)]),
      )
      for (const [i, box] of fresh.entries()) known.set(box.join(), results[i] ?? 0)
      return boxes.map((box) => known.get(box.join()) ?? 0)
    },
    toNew,
    toOld,
  }
}

/** True when the pages differ at most in their words. */
export const onlyWords = ({ toNew, spots }: PagePair, olds: readonly Box[], news: readonly Box[]) =>
  spots.every(({ box }) => [...olds.map(toNew), ...news].some((word) => meets(word, box, 2)))
