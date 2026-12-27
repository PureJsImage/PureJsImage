import { byCaption, captions, joinHeads, sameCaptions } from './captions.ts'
import { around, type Line, type Phrase, textOf } from './lines.ts'
import type { Item, Outcome } from './matcher.ts'
import type { Origin } from './origin.ts'
import { type Lost, leastUnlike, type PagePair, pageDetail } from './pages.ts'
import type { Paper } from './paper.ts'
import { type Box, meets } from './places.ts'
import { type Product, type Products, splitLines } from './products.ts'
import type { Picture } from './read.ts'
import type { FigureChange, FigurePlace, Verdict } from './types.ts'
import { unknownLetter } from './wording.ts'

/** A picture on a page. A page without stored words is one picture. */
export interface FigureItem extends Item {
  readonly page: number
  readonly box: Box
  /** The compared part. The outer pixels of a figure can show the page around it. */
  readonly inner: Box
  readonly caption: readonly Phrase[]
  readonly detail: number
  readonly paper: Paper
  readonly whole: boolean
  /** The product that it shows, when the file is a catalog. */
  readonly product?: Product
}

export interface Version {
  readonly paper: Paper
  readonly lines: ReadonlyMap<number, readonly Line[]>
  /** Places of all words, also on pages that are compared as pictures. */
  readonly boxes: ReadonlyMap<number, readonly Box[]>
  readonly items: readonly FigureItem[]
  /** Pages that are compared as pictures. Some have words too, which a function read from there. */
  readonly pictured: ReadonlySet<number>
  /** Lines of products, which are compared on their own. */
  readonly own: ReadonlySet<Line>
}

export function itemOf(
  paper: Paper,
  facts: Omit<FigureItem, 'open' | 'glance' | 'paper' | 'inner'>,
): FigureItem {
  const [x, y, w, h] = facts.box
  const inner: Box = facts.whole || Math.min(w, h) < 40 ? facts.box : [x + 2, y + 2, w - 4, h - 4]
  return {
    ...facts,
    inner,
    paper,
    open: <T>(use: (picture: Picture) => Promise<T>) =>
      use(paper.part(facts.page, inner, facts.detail)),
    glance: () => paper.glance(facts.page, inner),
  }
}

/**
 * Pages come from fonts and lines without any noise, but two programs place these a part of a pixel
 * apart. In our pairs all real changes are stronger than 7, and what programs do stays below 6.4.
 */
const leastStrength = 6.8

export function versionOf(
  paper: Paper,
  lines: Map<number, readonly Line[]>,
  boxes: Version['boxes'],
  pictured: ReadonlySet<number>,
  products: readonly Product[] = [],
): Version {
  const own = new Set<Line>(products.flatMap((product) => product.lines))
  if (own.size) for (const [page, all] of lines) lines.set(page, splitLines(all, own))
  const text = new Map(
    [...lines].map(([page, all]) => [page, all.filter((line) => !own.has(line))]),
  )
  const productOf = new Map(products.map((product) => [product.figure, product]))
  const figures = paper.figures.filter(({ page }) => !pictured.has(page))
  const free = figures.filter((figure) => !productOf.has(figure))
  const found = new Map(captions(free, text).map((caption, i) => [free[i], caption]))
  const words = figures.map((figure) => productOf.get(figure)?.lines ?? found.get(figure) ?? [])
  // A logo on every page is one picture. A picture with two captions is two.
  const seen = new Set<string>()
  const items = figures.flatMap((figure, i) => {
    const caption = words[i] ?? []
    const texts = caption.map((phrase) => textOf(phrase.words))
    const key = `${figure.stored} ${texts.join(' ')}`
    if (seen.has(key)) return []
    seen.add(key)
    const { page, box, detail } = figure
    const product = productOf.get(figure)
    const first = (product ? product.name : texts[0]) ?? ''
    const readable = first && !first.includes(unknownLetter)
    // A price is no name, but it helps to find the picture.
    const beside = product && !product.name && texts[0] ? ` (${texts[0].slice(0, 40)})` : ''
    const name = readable ? first.slice(0, 80) : `picture on page ${page}${beside}`
    const facts = { name, page, box, caption, detail, stored: figure.stored, whole: false }
    return [itemOf(paper, product ? { ...facts, product } : facts)]
  })
  for (const [page, all] of text) {
    const names = free.flatMap((figure) => (figure.page === page ? [found.get(figure) ?? []] : []))
    const rest = joinHeads(names.length ? byCaption(all, names) : all)
    lines.set(page, [...rest, ...(lines.get(page) ?? []).filter((line) => own.has(line))])
  }
  for (const { page, grid } of paper.pages.filter((facts) => pictured.has(facts.page)))
    items.push(
      itemOf(paper, {
        name: `page ${page}`,
        page,
        box: [0, 0, ...grid],
        caption: [],
        detail: pageDetail,
        whole: true,
      }),
    )
  return { paper, lines, boxes, items, pictured, own }
}

/** From pixels of a picture to the page grid. */
export function onPage({ inner, detail, paper, page }: FigureItem, box: Box): Box {
  const [x, y, wide, high] = inner
  const { width, height } = paper.part(page, inner, detail)
  const [sx, sy] = [wide / width, high / height]
  const left = Math.floor(x + box[0] * sx)
  const top = Math.floor(y + box[1] * sy)
  return [
    left,
    top,
    Math.max(1, Math.ceil(x + (box[0] + box[2]) * sx) - left),
    Math.max(1, Math.ceil(y + (box[1] + box[3]) * sy) - top),
  ]
}

export const placeOf = ({ page, box }: FigureItem): FigurePlace => ({ page, box })

/** Smaller figures are icons, and many of them look alike. */
const icon = 64
export const isIcon = ({ whole, box: [, , w, h] }: FigureItem) =>
  !whole && (Math.max(w, h) < icon || Math.min(w, h) < icon / 2)
export const tooSmall = {
  verdict: 'unclear',
  reason: 'This picture is too small to be sure.',
} as const
const unsure = new Set<Verdict>(['edited', 'other', 'mirrored', 'turned'])

const roughColors =
  'The colors of this page can only be drawn roughly, and the two files store them in another way. Look at both pages.'
const smallDifference =
  'A small place looks different. It can be a change or a trace of how the program saved the page.'

/** A new place this far away counts as moved. */
const far = 40

/** Two figures can lie on each other. A copy of the one below or above is no other picture. */
const inOnePlace = (a: FigureItem, b: FigureItem) =>
  a.page === b.page && a.box.every((v, i) => Math.abs(v - (b.box[i] ?? 0)) < 8)

export function changeOf(
  result: Outcome<FigureItem>,
  words: Version['lines'],
  pairs: ReadonlyMap<number, PagePair>,
): FigureChange {
  const { was: twin } = result
  const outcome: Outcome<FigureItem> =
    result.verdict === 'other' && result.old && result.new && twin && inOnePlace(twin, result.old)
      ? { verdict: 'same', old: twin, new: result.new }
      : result
  const { old, new: next, was, like, changes, formats: _formats, scale: _scale, ...found } = outcome
  const place = next ?? old
  const tiny = place && isIcon(place) && unsure.has(outcome.verdict)
  const weak =
    outcome.verdict === 'edited' && changes?.every(({ strength }) => strength < leastStrength)
  const rough = outcome.verdict === 'edited' && !!next && pairs.get(next.page)?.rough
  const moved =
    outcome.verdict === 'same' &&
    old &&
    next &&
    (old.page !== next.page ||
      Math.abs(old.box[0] - next.box[0]) > far ||
      Math.abs(old.box[1] - next.box[1]) > far)
  // A caption can stay when its picture is gone.
  const left = outcome.verdict === 'gone' && old && !old.whole ? captionPage(old, words) : undefined
  return {
    name: place?.name ?? '',
    ...found,
    ...(moved ? { verdict: 'moved' } : {}),
    ...(weak ? { verdict: 'unclear', reason: smallDifference } : {}),
    ...(rough ? { verdict: 'unclear', reason: roughColors } : {}),
    ...(tiny ? tooSmall : {}),
    ...(left
      ? { reason: `Page ${left} still has the words of this picture, but no picture beside them.` }
      : {}),
    ...(old ? { old: placeOf(old) } : {}),
    ...(next ? { new: placeOf(next) } : {}),
    ...(was ? { was: { name: was.name, ...placeOf(was) } } : {}),
    ...(like ? { like: { name: like.name, ...placeOf(like) } } : {}),
    ...(changes && old && next
      ? {
          changes: changes.map((change) => ({
            ...change,
            old: onPage(old, change.old),
            new: onPage(next, change.new),
          })),
        }
      : {}),
  }
}

function captionPage({ caption }: FigureItem, pages: Version['lines']) {
  const wanted = textOf(caption[0]?.words ?? [])
  if (!wanted) return
  for (const [page, lines] of pages)
    if (
      lines.some(({ words }) =>
        words
          .map((word) => word.text)
          .join(' ')
          .includes(wanted),
      )
    )
      return page
  return
}

/**
 * Pairs the figures of products with the products, others by their captions, and the rest by their
 * place on the page.
 */
export function partnersOf(
  all: readonly FigureItem[],
  others: readonly FigureItem[],
  pages: Origin,
  even: boolean,
  products?: Products,
) {
  const near = (old: FigureItem, next: FigureItem) => {
    if (old.page !== pages.get(next.page)?.page) return 0
    const apart = Math.max(...old.box.map((v, i) => Math.abs(v - (next.box[i] ?? 0))))
    return Math.max(0, 1 - apart / 300)
  }
  const [olds, news] = [all, others].map((items) =>
    items.filter((item) => !item.whole && !item.product),
  )
  if (!olds || !news) return new Map<FigureItem, FigureItem>()
  const partners = sameCaptions(olds, news, near)
  const byProduct = new Map(all.map((item) => [item.product, item]))
  for (const next of others) {
    const old = next.product && byProduct.get(products?.partners.get(next.product))
    if (old) partners.set(next, old)
  }
  const taken = new Set(partners.values())
  for (const next of news) {
    if (partners.has(next)) continue
    const old = olds.find((item) => !taken.has(item) && near(item, next) > 0.98)
    if (!old) continue
    partners.set(next, old)
    taken.add(old)
  }
  if (even)
    for (const next of others) {
      const old = next.whole && all.find((item) => item.whole && item.page === next.page)
      if (old) partners.set(next, old)
    }
  return partners
}

const area = ([, , w, h]: Box) => w * h
const shared = (a: Box, b: Box) =>
  Math.max(0, Math.min(a[0] + a[2], b[0] + b[2]) - Math.max(a[0], b[0])) *
  Math.max(0, Math.min(a[1] + a[3], b[1] + b[3]) - Math.max(a[1], b[1]))

export interface Rest {
  /** Figures on places that look the same in both files, however the files store them. */
  readonly same: FigureChange[]
  /** Old figures that still stand, so that a new copy of one is a new picture. */
  readonly still: ReadonlySet<FigureItem>
  readonly olds: readonly FigureItem[]
  readonly news: readonly FigureItem[]
}

/** True when some words look different, because one of the files is drawn with other letters. */
const differs = (
  boxes: Version['boxes'],
  page: number,
  { strongest }: PagePair,
  side: 'old' | 'new',
) => (boxes.get(page) ?? []).some((box) => strongest(box, side, 'word') >= leastUnlike)

export function common(a: Box, b: Box): Box | undefined {
  const [left, top] = [Math.max(a[0], b[0]), Math.max(a[1], b[1])]
  const [right, bottom] = [Math.min(a[0] + a[2], b[0] + b[2]), Math.min(a[1] + a[3], b[1] + b[3])]
  return right > left && bottom > top ? [left, top, right - left, bottom - top] : undefined
}

/** Lines and patterns that two programs draw in another way fill a smaller part of a figure. */
const clearShare = 0.2

const otherWords = {
  verdict: 'unclear',
  reason:
    'The page looks the same except for its words. They cannot be compared, because one of the files does not store them as readable text.',
} as const

/** The figures of a page that look the same in both files. */
export async function alikeOn(
  pair: PagePair,
  olds: readonly FigureItem[],
  news: readonly FigureItem[],
) {
  const alike = new Set<FigureItem>()
  const parts = new Map<FigureItem, { box: Box; core: Box }[]>()
  for (const item of [...olds, ...news]) {
    const place = olds.includes(item) ? pair.toNew(item.inner) : item.inner
    // Another picture needs no second look.
    if (pair.share(place).clear >= clearShare) continue
    alike.add(item)
    if (pair.strongest(place, 'new', 'figure') < leastUnlike) continue
    const own = pair.spots
      .toSorted((a, b) => b.strength - a.strength)
      .flatMap((spot) => {
        const box = common(spot.box, place)
        return box ? [{ box, core: common(spot.core, place) ?? box }] : []
      })
    parts.set(item, own)
  }
  const look = async (some: (parts: { box: Box; core: Box }[]) => Box[]) => {
    const all = [...parts].flatMap(([item, own]) => some(own).map((box) => ({ item, box })))
    const again = await pair.closer(all.map(({ box }) => box))
    for (const [i, { item }] of all.entries()) {
      if ((again[i] ?? 0) < leastUnlike) continue
      alike.delete(item)
      parts.delete(item)
    }
  }
  // A changed picture mostly shows it at the strongest place. Then the rest needs no drawing.
  await look((own) => own.slice(0, 1).map(({ core }) => core))
  // One drawing shows all of them, also when a program stores a map as a thousand tiles.
  await look((own) => own.map(({ box }) => box))
  return alike
}

interface Standing {
  readonly name: string
  /** Its place on the old page, and on the new one. */
  readonly old: Box
  readonly box: Box
}

/** Tells a picture once, also when one file stores it in parts or has another one behind it. */
function onePerPlace(olds: readonly Standing[], news: readonly Standing[]): Standing[] {
  const left = new Set(olds)
  const told: Standing[] = []
  const alone: Standing[] = []
  for (const next of news) {
    const old = [...left].find(({ box }) =>
      box.every((v, i) => Math.abs(v - (next.box[i] ?? 0)) < 3),
    )
    if (old) left.delete(old)
    ;(old ? told : alone).push(next)
  }
  for (const one of [...alone, ...left].sort((a, b) => area(b.box) - area(a.box)))
    if (!told.some((other) => meets(other.box, one.box, 0))) told.push(one)
  return told
}

/**
 * Splits the figures by what the pages show. One program stores a picture in strips or as shapes, and
 * another one as a single picture, so the stored pictures say little when both pages look the same.
 */
export async function standingFigures(
  one: Version,
  two: Version,
  pairs: ReadonlyMap<number, PagePair>,
  lost: Lost,
  products?: Products,
): Promise<Rest> {
  const same: FigureChange[] = []
  const still = new Set<FigureItem>()
  const found = new Set<FigureItem>()
  const drawn = (items: readonly FigureItem[], side: 'old' | 'new') =>
    items.filter(({ page, box }) =>
      lost[side].every((part) => part.page !== page || !meets(part.box, box, 0)),
    )
  const [before, after] = [drawn(one.items, 'old'), drawn(two.items, 'new')]
  for (const pair of pairs.values()) {
    const olds = before.filter(({ page }) => page === pair.old)
    const news = after.filter(({ page }) => page === pair.new)
    const alike = await alikeOn(pair, olds, news)
    // Two products can have equal pictures. The place says nothing when another one stands there now.
    for (const item of [...alike]) {
      if (!item.product) continue
      const partner = products?.partners.get(item.product)
      const [others, box] = olds.includes(item) ? [news, pair.toNew(item.box)] : [olds, item.box]
      const stays = others.some(
        (one) =>
          partner &&
          one.product === partner &&
          (others === news ? one.box : pair.toNew(one.box)).every(
            (v, i) => Math.abs(v - (box[i] ?? 0)) < 8,
          ),
      )
      if (!stays) alike.delete(item)
    }
    const placed = {
      old: olds
        .filter((item) => alike.has(item))
        .map(({ name, box }) => ({ name, old: box, box: pair.toNew(box) })),
      new: news
        .filter((item) => alike.has(item))
        .map(({ name, box }) => ({ name, old: pair.toOld(box), box })),
    }
    for (const item of olds) if (alike.has(item)) still.add(item)
    for (const item of news) if (alike.has(item)) found.add(item)
    const whole = news.some((item) => item.whole)
    const read = one.lines.has(pair.old) && two.lines.has(pair.new)
    const unread =
      whole &&
      !read &&
      (differs(two.boxes, pair.new, pair, 'new') || differs(one.boxes, pair.old, pair, 'old'))
    for (const { name, old, box } of onePerPlace(placed.old, placed.new))
      same.push({
        name,
        ...(unread ? otherWords : { verdict: 'same' }),
        old: { page: pair.old, box: old },
        new: { page: pair.new, box },
      })
  }
  const olds = before.filter((item) => !still.has(item))
  const news = after.filter((item) => !found.has(item))
  return { same, still, ...joinedParts(olds, news, pairs) }
}

/** More pictures of one page that touch each other are the tiles of one. */
const mostTiles = 8

/**
 * Joins the parts of a picture that one of the files stores in another number of parts, and the tiles
 * of a map.
 */
function joinedParts(
  olds: readonly FigureItem[],
  news: readonly FigureItem[],
  pairs: ReadonlyMap<number, PagePair>,
) {
  const [left, right] = [new Set(olds), new Set(news)]
  for (const pair of pairs.values()) {
    if (pair.turn) continue
    const own = news.filter(({ page }) => page === pair.new)
    const tiles =
      Math.max(own.length, olds.filter(({ page }) => page === pair.old).length) > mostTiles
    for (const next of own) {
      if (!right.has(next)) continue
      let box = next.box
      let parts: FigureItem[] = [next]
      // A larger place can meet more parts.
      for (let count = 0; parts.length > count; ) {
        count = parts.length
        const inside = (item: FigureItem) =>
          shared(item.box, box) > 0.5 * Math.min(area(item.box), area(box)) ||
          (tiles && meets(item.box, box, 2))
        parts = [
          ...[...left].filter((item) => item.page === pair.old && inside(item)),
          ...[...right].filter((item) => item.page === pair.new && inside(item)),
        ]
        box = around(parts.map((part) => part.box))
      }
      const [before, after] = [olds, news].map((all) => parts.filter((part) => all.includes(part)))
      if (!before?.length || !after?.length || (before.length === 1 && after.length === 1)) continue
      for (const part of parts) {
        left.delete(part)
        right.delete(part)
      }
      const [largest = next] = parts.toSorted((a, b) => area(b.box) - area(a.box))
      const { detail } = largest
      const facts = { name: next.name, box, caption: next.caption, detail, whole: false }
      left.add(itemOf(before[0]?.paper ?? next.paper, { ...facts, page: pair.old }))
      right.add(itemOf(next.paper, { ...facts, page: pair.new }))
    }
  }
  return { olds: [...left], news: [...right] }
}
