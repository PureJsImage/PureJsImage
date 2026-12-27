import type { AbortOptions } from '../abort.ts'
import { throwIfAborted } from '../abort.ts'
import type { Colors } from '../blocks/results/canvas.ts'
import { nextTurn } from '../engine/turn.ts'
import { ImageError } from '../errors.ts'
import type { FormatPlatform } from '../inspect/formats.ts'
import type { ImageSource } from '../source.ts'
import { byCaption, captions, joinHeads, sameCaptions } from './captions.ts'
import { comparePictures } from './judge.ts'
import { type Line, type PageLines, type Phrase, textOf, type Word } from './lines.ts'
import { type Item, Matcher, type Outcome } from './matcher.ts'
import { openPaper, type Paper } from './paper.ts'
import type { Box } from './places.ts'
import { half, type Planes } from './planes.ts'
import type { Picture } from './read.ts'
import { counted, type Failure, withPictures } from './report.ts'
import type { Scene, Shoot } from './shots.ts'
import {
  type ChangeOptions,
  type DocumentChanges,
  type FigureChange,
  type FigurePlace,
  important,
  type Verdict,
  type WordChange,
} from './types.ts'
import { compareWords, unknownLetter, type Wording } from './wording.ts'

/** A picture on a page. A page without stored words is one picture. */
interface FigureItem extends Item {
  readonly page: number
  readonly box: Box
  /** The compared part. The outer pixels of a figure can show the page around it. */
  readonly inner: Box
  readonly caption: readonly Phrase[]
  readonly detail: number
  readonly paper: Paper
  readonly whole: boolean
}

/**
 * Pages come from fonts and lines without any noise, but two programs place these a part of a pixel
 * apart. In our pairs all real changes are stronger than 7, and what programs do stays below 6.4.
 */
const leastStrength = 6.8

/** Pixels of a compared page for one pixel of the page grid: enough for the small print. */
const pageDetail = 1.7

interface Version {
  readonly paper: Paper
  readonly lines: ReadonlyMap<number, readonly Line[]>
  readonly items: readonly FigureItem[]
  /** Pages that are compared as pictures. Some have words too, which a function read from there. */
  readonly pictured: ReadonlySet<number>
}

function itemOf(paper: Paper, facts: Omit<FigureItem, 'open' | 'paper' | 'inner'>): FigureItem {
  const [x, y, w, h] = facts.box
  const inner: Box = facts.whole || Math.min(w, h) < 40 ? facts.box : [x + 2, y + 2, w - 4, h - 4]
  return {
    ...facts,
    inner,
    paper,
    open: <T>(use: (picture: Picture) => Promise<T>) =>
      use(paper.part(facts.page, inner, facts.detail)),
  }
}

/** The words of each page. A page without them, or with a font that cannot be read, is left out. */
async function wordsOf(paper: Paper, side: string, failed: Failure[], options: ChangeOptions) {
  const lines = new Map<number, readonly Line[]>()
  for (const { page, words, empty } of paper.pages) {
    await nextTurn()
    throwIfAborted(options.signal)
    if (!words && !(empty && options.words)) continue
    try {
      const found = await paper.lines(page)
      const all = found.flatMap((line) => line.words)
      const unread = all.filter(({ text }) => text.includes(unknownLetter)).length
      if (all.length && unread < 0.3 * all.length) lines.set(page, found)
    } catch (error) {
      throwIfAborted(options.signal)
      if (error instanceof ImageError && error.code === 'WORDS_FAILED') throw error
      const message = error instanceof Error ? error.message : 'Its words cannot be read.'
      failed.push({ file: `${side}, page ${page}`, message })
    }
  }
  return lines
}

const picturesOf = ({ pages, readers }: Paper, lines: ReadonlyMap<number, readonly Line[]>) =>
  pages.flatMap(({ page }) => (lines.has(page) && !readers.has(page) ? [] : [page]))

function versionOf(
  paper: Paper,
  lines: Map<number, readonly Line[]>,
  pictured: ReadonlySet<number>,
): Version {
  const figures = paper.figures.filter(({ page }) => !pictured.has(page))
  const words = captions(figures, lines)
  // A logo on every page is one picture. A picture with two captions is two.
  const seen = new Set<string>()
  const items = figures.flatMap((figure, i) => {
    const caption = words[i] ?? []
    const texts = caption.map((phrase) => textOf(phrase.words))
    const key = `${figure.stored} ${texts.join(' ')}`
    if (seen.has(key)) return []
    seen.add(key)
    const { page, box, detail } = figure
    const [first = ''] = texts
    const name =
      first && !first.includes(unknownLetter) ? first.slice(0, 80) : `picture on page ${page}`
    return [itemOf(paper, { name, page, box, caption, detail, whole: false })]
  })
  for (const [page, all] of lines) {
    const own = figures.flatMap((figure, i) => (figure.page === page ? [words[i] ?? []] : []))
    lines.set(page, joinHeads(own.length ? byCaption(all, own) : all))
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
  return { paper, lines, items, pictured }
}

const pageLines = ({ paper, lines }: Version): PageLines[] =>
  [...lines].map(([page, words]) => ({
    page,
    height: paper.pages[page - 1]?.grid[1] ?? 1,
    lines: words,
  }))

/** From pixels of a picture to the page grid. */
function onPage({ inner, detail, paper, page }: FigureItem, box: Box): Box {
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

const placeOf = ({ page, box }: FigureItem): FigurePlace => ({ page, box })

/** Smaller figures are icons, and many of them look alike. */
const icon = 64
const unsure = new Set<Verdict>(['edited', 'other', 'mirrored', 'turned'])

const smallDifference =
  'A small place looks different. It can be a change or a trace of how the program saved the page.'

/** A new place this far away counts as moved. */
const far = 40

/** Two figures can lie on each other. A copy of the one below or above is no other picture. */
const inOnePlace = (a: FigureItem, b: FigureItem) =>
  a.page === b.page && a.box.every((v, i) => Math.abs(v - (b.box[i] ?? 0)) < 8)

function changeOf(result: Outcome<FigureItem>, words: Version['lines']): FigureChange {
  const { was: twin } = result
  const outcome: Outcome<FigureItem> =
    result.verdict === 'other' && result.old && result.new && twin && inOnePlace(twin, result.old)
      ? { verdict: 'same', old: twin, new: result.new }
      : result
  const { old, new: next, was, changes, formats: _formats, scale: _scale, ...found } = outcome
  const place = next ?? old
  const [, , wide = 0, high = 0] = place?.box ?? []
  const tiny =
    place &&
    !place.whole &&
    (Math.max(wide, high) < icon || Math.min(wide, high) < icon / 2) &&
    unsure.has(outcome.verdict)
  const weak =
    outcome.verdict === 'edited' && changes?.every(({ strength }) => strength < leastStrength)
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
    ...(tiny ? { verdict: 'unclear', reason: 'This picture is too small to be sure.' } : {}),
    ...(left
      ? { reason: `Page ${left} still has the words of this picture, but no picture beside them.` }
      : {}),
    ...(old ? { old: placeOf(old) } : {}),
    ...(next ? { new: placeOf(next) } : {}),
    ...(was ? { was: { name: was.name, ...placeOf(was) } } : {}),
    ...(changes && old && next
      ? {
          changes: changes.map((change) => ({
            ...change,
            old: onPage(was ?? old, change.old),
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

const meets = (a: Box, b: Box, room: number) =>
  a[0] < b[0] + b[2] + room &&
  b[0] < a[0] + a[2] + room &&
  a[1] < b[1] + b[3] + room &&
  b[1] < a[1] + a[3] + room

/** Places of the words and the figures of a page. */
const boxesOn = ({ lines, paper }: Version, page: number) => [
  ...(lines.get(page) ?? []).flatMap(({ words }) => words.map((word) => word.box)),
  ...paper.figures.filter((figure) => figure.page === page).map((figure) => figure.box),
]

const otherLook =
  'Most words are at the same place, but parts of the page look different. Look at both pages.'
/** Fewer blocks of a page can differ because a program wrote its lines anew. */
const leastBlocks = 4
const sameWords =
  'The words are the same, but they or their background look different. Look at both pages.'

const wordsOn = ({ lines }: Version, page: number) =>
  (lines.get(page) ?? []).flatMap(({ words }) => words)

/** True when each word at this place has the same word at the same place of the other page. */
function standStill(words: readonly Word[], others: readonly Word[], box: Box) {
  const here = words.filter((word) => meets(word.box, box, 4))
  const same = ({ text, box }: Word) =>
    others.some((other) => other.text === text && box.every((v, i) => near(v, other.box[i])))
  return here.length > 0 && !textOf(here).includes(unknownLetter) && here.every(same)
}
const near = (v: number, other = 0) => Math.abs(v - other) < 2

/** Mean brightness and colors of a place on a page. A line that moved by half a pixel keeps them. */
function meansOf({ width, data, blue, red }: Planes, [x, y, w, h]: Box) {
  const sums = [0, 0, 0]
  for (let v = y; v < y + h; v++)
    for (let u = x; u < x + w; u++) {
      const small = (v >> 1) * half(width) + (u >> 1)
      sums[0] = (sums[0] ?? 0) + (data[v * width + u] ?? 0)
      sums[1] = (sums[1] ?? 0) + (blue[small] ?? 0)
      sums[2] = (sums[2] ?? 0) + (red[small] ?? 0)
    }
  return sums.map((sum) => sum / (w * h))
}
const apart = (one: Planes, a: Box, two: Planes, b: Box) => {
  const other = meansOf(two, b)
  return Math.max(...meansOf(one, a).map((v, i) => Math.abs(v - (other[i] ?? 0))))
}
/** Levels of 255 that the mean of a place has to change by. An underline changes it by more. */
const leastShade = 6

const block = 8
/** Levels that the mean of a block has to change by. Letters that moved a little change it by less. */
const leastTone = 24

/** Blocks away from the words and figures whose mean brightness or color is another one. */
function besides(one: Planes, two: Planes, known: readonly Box[]) {
  const [across, down] = [Math.floor(one.width / block), Math.floor(one.height / block)]
  const hidden = new Uint8Array(across * down)
  for (const [x, y, w, h] of known)
    for (let v = Math.floor(y / block); v < Math.min(down, (y + h) / block); v++)
      for (let u = Math.floor(x / block); u < Math.min(across, (x + w) / block); u++)
        hidden[v * across + u] = 1
  let count = 0
  for (let i = 0; i < hidden.length; i++) {
    const place: Box = [(i % across) * block, Math.floor(i / across) * block, block, block]
    if (!hidden[i] && apart(one, place, two, place) >= leastTone) count++
  }
  return count
}

/** Both pages at the size of their grid, and how they differ. Nothing when all pixels are equal. */
async function judgePages(
  parts: (detail: number) => readonly [Picture, Picture],
  grid: readonly [number, number],
) {
  const [first, second] = parts(1)
  const [one, two] = [await first.read(...grid), await second.read(...grid)]
  if (one.data.every((v, i) => v === two.data[i])) return
  return { one, two, judged: await comparePictures(...parts(pageDetail)) }
}

/** Compares lines and shapes on pages whose words stand still, and says which pages it left out. */
async function drawings(
  old: Version,
  next: Version,
  wording: Wording,
  failed: Failure[],
  abort: AbortOptions,
): Promise<{ figures: FigureChange[]; skipped: number[] }> {
  const figures: FigureChange[] = []
  const skipped: number[] = []
  for (const { page, drawings: has, grid } of next.paper.pages) {
    const from = wording.origin.get(page)
    const before = old.paper.pages[(from?.page ?? 0) - 1]
    if (next.pictured.has(page) || (from && old.pictured.has(from.page))) continue
    if (!has && !before?.drawings) continue
    await nextTurn()
    throwIfAborted(abort.signal)
    if (!from || !before || from.still < 0.9 || before.grid.join() !== grid.join()) {
      skipped.push(page)
      continue
    }
    const box: Box = [0, 0, ...grid]
    const whole = (detail: number) =>
      [old.paper.part(from.page, box, detail), next.paper.part(page, box, detail)] as const
    let views: Awaited<ReturnType<typeof judgePages>>
    try {
      views = await judgePages(whole, grid)
    } catch (error) {
      throwIfAborted(abort.signal)
      const message = error instanceof Error ? error.message : 'Check the page.'
      failed.push({ file: `new, lines and shapes on page ${page}`, message })
      continue
    }
    if (!views) continue
    const { one, two, judged } = views
    const item = (version: Version, number: number) =>
      itemOf(version.paper, {
        name: `page ${number}`,
        page: number,
        box,
        caption: [],
        detail: pageDetail,
        whole: true,
      })
    const [a, b] = [item(old, from.page), item(next, page)]
    // The words and the figures have their own comparison.
    const known = [...boxesOn(old, from.page), ...boxesOn(next, page)]
    const all = judged.changes.map((change) => ({
      ...change,
      old: onPage(a, change.old),
      new: onPage(b, change.new),
    }))
    const clear = all.filter((change) => !known.some((place) => meets(place, change.new, 4)))
    const strong = clear.some(({ strength }) => strength >= leastStrength)
    const [olds, news] = [wordsOn(old, from.page), wordsOn(next, page)]
    // The same words can have another color, or another background.
    const looks = all.filter(
      (change) =>
        !strong &&
        change.strength >= leastStrength &&
        apart(one, change.old, two, change.new) > leastShade &&
        standStill(news, olds, change.new) &&
        standStill(olds, news, change.old) &&
        !next.paper.figures.some((f) => f.page === page && meets(f.box, change.new, 4)),
    )
    const changes = looks.length ? looks : clear
    const places = { name: `drawing on page ${page}`, old: placeOf(a), new: placeOf(b) }
    if (judged.verdict === 'edited' && strong)
      figures.push({ ...places, verdict: 'edited', changes })
    else if (judged.verdict === 'edited' && changes.length) {
      const reason = looks.length ? sameWords : smallDifference
      figures.push({ ...places, verdict: 'unclear', reason, changes })
    } else if (judged.verdict !== 'same') {
      // The frame of a table follows a row that is new or gone.
      const follows = wording.changes.some(
        ({ kind, old, new: place }) =>
          (kind === 'new' && place?.page === page) || (kind === 'gone' && old?.page === from.page),
      )
      const painted = news.some(
        ({ box }) => apart(one, box, two, box) >= leastTone && standStill(news, olds, box),
      )
      if (!follows && (painted || besides(one, two, known) >= leastBlocks))
        figures.push({ ...places, verdict: 'unclear', reason: otherLook })
      // All places of an edited page belong to words and figures that have their own entry.
      else if (judged.verdict !== 'edited') skipped.push(page)
    }
  }
  return { figures, skipped }
}

function wordsLine(words: readonly WordChange[], moved: number) {
  const names = {
    value: 'value',
    words: 'wording',
    new: 'new part',
    gone: 'part gone',
    running: 'running line',
  }
  const parts = Object.entries(names).flatMap(([kind, name]) => {
    const count = words.filter((change) => change.kind === kind).length
    if (!count) return []
    return [`${count} ${count > 1 ? (kind === 'gone' ? 'parts gone' : `${name}s`) : name}`]
  })
  if (moved) parts.push(`${moved} moved`)
  return parts.length ? `Words: ${parts.join(', ')}` : 'Words: no change'
}

const listed = (pages: readonly number[]) =>
  `${pages.length > 1 ? 'Pages' : 'Page'} ${pages.slice(0, 12).join(', ')}${pages.length > 12 ? ` and ${pages.length - 12} more` : ''}`

/** Says which words came from a picture, because then a change can be a mistake of the reader. */
function readNotes(before: Paper, after: Paper) {
  const [by] = [...before.readers.values(), ...after.readers.values()]
  if (!by) return []
  const pages = [['old', before] as const, ['new', after] as const].flatMap(
    ([side, { readers }]) =>
      readers.size ? [`${listed([...readers.keys()]).toLowerCase()} of the ${side} file`] : [],
  )
  return [
    `${by} read the words of ${pages.join(' and ')} from the picture, and it can miss or misread some. Compare each change of the words with the picture. "unsure" marks a place with a word that it is not sure about. These pages were compared as pictures too.`,
  ]
}

/** Compares two PDF files: their words, their pictures and the pages without stored words. */
export async function compareDocuments(
  old: ImageSource,
  next: ImageSource,
  platform: FormatPlatform,
  options: ChangeOptions,
): Promise<DocumentChanges> {
  const abort = options.signal ? { signal: options.signal } : {}
  const reading = { ...abort, words: options.words, hiddenWords: options.hiddenWords }
  const before = await openPaper(old, platform, reading)
  try {
    const after = await openPaper(next, platform, reading)
    try {
      return await compared(before, after, platform, options, abort)
    } finally {
      after.close()
    }
  } finally {
    before.close()
  }
}

/** Pairs the figures by their captions, and the others by their place on the page. */
function partnersOf(one: Version, two: Version, { origin }: Wording) {
  const figures = ({ items }: Version) => items.filter((item) => !item.whole)
  const near = (old: FigureItem, next: FigureItem) => {
    if (old.page !== (origin.get(next.page)?.page ?? next.page)) return 0
    const apart = Math.max(...old.box.map((v, i) => Math.abs(v - (next.box[i] ?? 0))))
    return Math.max(0, 1 - apart / 300)
  }
  const [olds, news] = [figures(one), figures(two)]
  const partners = sameCaptions(olds, news, near)
  const taken = new Set(partners.values())
  for (const next of news) {
    if (partners.has(next)) continue
    const old = olds.find((item) => !taken.has(item) && near(item, next) > 0.98)
    if (!old) continue
    partners.set(next, old)
    taken.add(old)
  }
  return partners
}

async function compared(
  before: Paper,
  after: Paper,
  platform: FormatPlatform,
  options: ChangeOptions,
  abort: AbortOptions,
): Promise<DocumentChanges> {
  const failed: Failure[] = []
  const oldLines = await wordsOf(before, 'old', failed, options)
  const newLines = await wordsOf(after, 'new', failed, options)
  // A page with words in one file and a scan in the other one is compared as a picture.
  if (before.pages.length === after.pages.length)
    for (const { page } of after.pages)
      if (oldLines.has(page) !== newLines.has(page)) {
        oldLines.delete(page)
        newLines.delete(page)
      }
  let [oldPictures, newPictures] = [picturesOf(before, oldLines), picturesOf(after, newLines)]
  if (before.pages.length === after.pages.length)
    oldPictures = newPictures = [...oldPictures, ...newPictures]
  const one = versionOf(before, oldLines, new Set(oldPictures))
  const two = versionOf(after, newLines, new Set(newPictures))
  const wording = compareWords(pageLines(one), pageLines(two))
  const partners = partnersOf(one, two, wording)
  const pages = (version: Version) => version.items.filter((item) => item.whole)
  const [oldPages, newPages] = [pages(one), pages(two)]
  if (oldPages.length === newPages.length)
    for (const [i, page] of newPages.entries()) {
      const other = oldPages[i]
      if (other) partners.set(page, other)
    }
  const matcher = new Matcher<FigureItem>(options)
  const outcomes = await matcher.run(one.items, two.items, partners)
  for (const { item, message } of matcher.failed)
    failed.push({ file: `${two.items.includes(item) ? 'new' : 'old'}, ${item.name}`, message })
  const drawn = await drawings(one, two, wording, failed, abort)
  const figures = [...outcomes.map((outcome) => changeOf(outcome, two.lines)), ...drawn.figures]
  const order = ({ new: next, old }: FigureChange) => {
    const place = next ?? old
    return place ? 1e5 * place.page + place.box[1] + (next ? 0 : 0.5) : 0
  }
  figures.sort((a, b) => order(a) - order(b))
  const { counts, summary } = counted(figures, failed.length, 'figure')
  const words = one.lines.size || two.lines.size ? wordsLine(wording.changes, wording.moved) : ''
  const notes: string[] = []
  const onlySeen = newPages.filter(({ page }) => !two.lines.has(page))
  if (onlySeen.length) {
    const more = onlySeen.some(({ page }) => after.pages[page - 1]?.empty) && !options.words
    notes.push(
      `${listed(onlySeen.map(({ page }) => page))} of the new file ${onlySeen.length > 1 ? 'have' : 'has'} no stored words, or a scan. Such a page was compared as a picture.${more ? ' Set "words" to compare its words too.' : ''}`,
    )
  }
  notes.push(...readNotes(before, after))
  if (wording.unread.length)
    notes.push(
      `${listed(wording.unread)} of the new file: some letters cannot be read, because a font does not say what they are. Words with these letters were not compared.`,
    )
  if (drawn.skipped.length)
    notes.push(
      `${listed(drawn.skipped)} of the new file ${drawn.skipped.length > 1 ? 'have' : 'has'} lines or shapes that were not compared, because the words around them moved or are drawn in another way.`,
    )
  const report: DocumentChanges = {
    kind: 'documents',
    summary: [figures.length || failed.length ? summary : '', words].filter(Boolean).join('. '),
    counts,
    pages: { old: before.pages.length, new: after.pages.length },
    words: wording.changes,
    moved: wording.moved,
    figures,
    failed,
    notes,
  }
  const scenes = () => [
    ...important.flatMap((verdict) =>
      figures
        .filter((figure) => figure.verdict === verdict)
        .map((figure) => sceneOf(figure, one, two)),
    ),
    ...wording.changes.map((change) => wordScene(change, one, two)),
  ]
  return withPictures(report, scenes, platform, options)
}

/** Shows places of one page, with some of what is around them. */
const shootPage =
  ({ paper }: Version, page: number, box: Box, least: number): Shoot =>
  async (boxes, room) => {
    const { shootPicture, smaller, wider } = await import('./shots.ts')
    const [width, height] = paper.pages[page - 1]?.grid ?? [1, 1]
    const shown: Colors[] = []
    for (const place of boxes) {
      const part = place ? wider(place, width, height, least) : box
      const detail = Math.min(3, room.width / part[2], room.height / part[3])
      const [colors] = await shootPicture(paper.part(page, part, detail), [undefined], room)
      if (colors) shown.push(smaller(colors, room))
    }
    return shown
  }

const sceneOf = (
  { name, verdict, old, new: next, changes = [] }: FigureChange,
  one: Version,
  two: Version,
): Scene => ({
  name,
  what: verdict,
  ...(old ? { old: shootPage(one, old.page, old.box, 30) } : {}),
  ...(next ? { new: shootPage(two, next.page, next.box, 30) } : {}),
  places: changes,
})

/** Shows a changed word with its line. */
function wordScene({ kind, old, new: next }: WordChange, one: Version, two: Version): Scene {
  const place = (version: Version, { page, box }: FigurePlace) => {
    const [width, height] = version.paper.pages[page - 1]?.grid ?? [1, 1]
    const [x, y, w, h] = box
    const left = Math.max(0, x - 120)
    const top = Math.max(0, y - 30)
    const part: Box = [
      left,
      top,
      Math.min(width, x + w + 120) - left,
      Math.min(height, y + h + 30) - top,
    ]
    return shootPage(version, page, part, 0)
  }
  return {
    name: `page ${(next ?? old)?.page ?? 0} ${(next ?? old)?.text.slice(0, 24) ?? ''}`,
    what: kind,
    ...(old ? { old: place(one, old) } : {}),
    ...(next ? { new: place(two, next) } : {}),
    places: [],
  }
}
