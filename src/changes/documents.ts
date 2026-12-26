import type { AbortOptions } from '../abort.ts'
import { throwIfAborted } from '../abort.ts'
import { nextTurn } from '../engine/turn.ts'
import type { FormatPlatform } from '../inspect/formats.ts'
import type { ImageSource } from '../source.ts'
import { byCaption, captions, type Phrase, sameCaptions } from './captions.ts'
import { comparePictures } from './judge.ts'
import { type Item, Matcher, type Outcome } from './matcher.ts'
import { type Line, openPaper, type PageFacts, type Paper } from './paper.ts'
import type { Box } from './places.ts'
import type { Picture } from './read.ts'
import { counted, type Failure } from './report.ts'
import type { ChangeOptions, DocumentChanges, FigureChange, FigurePlace } from './types.ts'
import { compareWords, type PageLines, type WordChange, type Wording } from './wording.ts'

/** A picture on a page. A page without stored words is one picture. */
interface FigureItem extends Item {
  readonly page: number
  readonly box: Box
  readonly caption: readonly Phrase[]
  readonly detail: number
  readonly paper: Paper
  readonly whole: boolean
}

/** Pixels of a compared page for one pixel of the page grid: enough for the small print. */
const pageDetail = 1.7

interface Version {
  readonly paper: Paper
  readonly lines: ReadonlyMap<number, readonly Line[]>
  readonly items: readonly FigureItem[]
}

const itemOf = (paper: Paper, facts: Omit<FigureItem, 'open' | 'paper'>): FigureItem => ({
  ...facts,
  paper,
  open: <T>(use: (picture: Picture) => Promise<T>) =>
    use(paper.part(facts.page, facts.box, facts.detail)),
})

async function versionOf(paper: Paper, side: string, failed: Failure[], abort: AbortOptions) {
  const lines = new Map<number, readonly Line[]>()
  const pictures: PageFacts[] = []
  for (const facts of paper.pages) {
    await nextTurn()
    throwIfAborted(abort.signal)
    if (!facts.words) {
      pictures.push(facts)
      continue
    }
    try {
      const words = await paper.lines(facts.page)
      if (words.length) lines.set(facts.page, words)
      else pictures.push(facts)
    } catch (error) {
      throwIfAborted(abort.signal)
      const message = error instanceof Error ? error.message : 'Its words cannot be read.'
      failed.push({ file: `${side}, page ${facts.page}`, message })
    }
  }
  const alone = new Set(pictures.map(({ page }) => page))
  const figures = paper.figures.filter(({ page }) => !alone.has(page))
  const words = captions(figures, lines)
  // A logo on every page is one picture. A picture with two captions is two.
  const seen = new Set<string>()
  const items = figures.flatMap((figure, i) => {
    const caption = words[i] ?? []
    const texts = caption.map((phrase) => phrase.words.map((word) => word.text).join(' '))
    const key = `${figure.stored} ${texts.join(' ')}`
    if (seen.has(key)) return []
    seen.add(key)
    const { page, box, detail } = figure
    const name = texts[0]?.slice(0, 80) || `picture on page ${page}`
    return [itemOf(paper, { name, page, box, caption, detail, whole: false })]
  })
  for (const [page, all] of lines) {
    const own = figures.flatMap((figure, i) => (figure.page === page ? [words[i] ?? []] : []))
    if (own.length) lines.set(page, byCaption(all, own))
  }
  for (const { page, grid } of pictures)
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
  return { paper, lines, items }
}

const pageLines = ({ paper, lines }: Version): PageLines[] =>
  [...lines].map(([page, words]) => ({
    page,
    height: paper.pages[page - 1]?.grid[1] ?? 1,
    lines: words,
  }))

/** From pixels of a picture to the page grid. */
function onPage({ box: [x, y, wide, high], detail, paper, page }: FigureItem, box: Box): Box {
  const { width, height } = paper.part(page, [x, y, wide, high], detail)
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

/** A new place this far away counts as moved. */
const far = 40

function changeOf(outcome: Outcome<FigureItem>, words: Version['lines']): FigureChange {
  const { old, new: next, was, changes, formats: _formats, scale: _scale, ...found } = outcome
  const place = next ?? old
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
  const wanted = caption[0]?.words.map((word) => word.text).join(' ')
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

/** Compares lines and shapes on pages whose words stand still, and says which pages it left out. */
async function drawings(
  old: Version,
  next: Version,
  wording: Wording,
  abort: AbortOptions,
): Promise<{ figures: FigureChange[]; skipped: number[] }> {
  const figures: FigureChange[] = []
  const skipped: number[] = []
  for (const { page, drawings: has, grid } of next.paper.pages) {
    const from = wording.origin.get(page)
    const before = old.paper.pages[(from?.page ?? 0) - 1]
    if (!next.lines.has(page) || !(has || before?.drawings)) continue
    await nextTurn()
    throwIfAborted(abort.signal)
    if (!from || !before || from.still < 0.9 || before.grid.join() !== grid.join()) {
      skipped.push(page)
      continue
    }
    const box: Box = [0, 0, ...grid]
    const parts = [old.paper.part(from.page, box, 1), next.paper.part(page, box, 1)] as const
    const [one, two] = [await parts[0].read(...grid), await parts[1].read(...grid)]
    if (one.data.every((v, i) => v === two.data[i])) continue
    const judged = await comparePictures(
      old.paper.part(from.page, box, pageDetail),
      next.paper.part(page, box, pageDetail),
    )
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
    const changes = judged.changes
      .map((change) => ({ ...change, old: onPage(a, change.old), new: onPage(b, change.new) }))
      .filter((change) => !known.some((place) => meets(place, change.new, 4)))
    if (judged.verdict === 'edited' && changes.length)
      figures.push({
        name: `drawing on page ${page}`,
        verdict: 'edited',
        old: placeOf(a),
        new: placeOf(b),
        changes,
      })
    else if (judged.verdict !== 'same' && judged.verdict !== 'edited') skipped.push(page)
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

/** Compares two PDF files: their words, their pictures and the pages without stored words. */
export async function compareDocuments(
  old: ImageSource,
  next: ImageSource,
  platform: FormatPlatform,
  options: ChangeOptions,
): Promise<DocumentChanges> {
  const abort = options.signal ? { signal: options.signal } : {}
  const before = await openPaper(old, platform, abort)
  try {
    const after = await openPaper(next, platform, abort)
    try {
      return await compared(before, after, options, abort)
    } finally {
      after.close()
    }
  } finally {
    before.close()
  }
}

async function compared(
  before: Paper,
  after: Paper,
  options: ChangeOptions,
  abort: AbortOptions,
): Promise<DocumentChanges> {
  const failed: Failure[] = []
  const one = await versionOf(before, 'old', failed, abort)
  const two = await versionOf(after, 'new', failed, abort)
  const wording = compareWords(pageLines(one), pageLines(two))
  const partners = sameCaptions(
    one.items.filter((item) => !item.whole),
    two.items.filter((item) => !item.whole),
  )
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
  const drawn = await drawings(one, two, wording, abort)
  const figures = [...outcomes.map((outcome) => changeOf(outcome, two.lines)), ...drawn.figures]
  const order = ({ new: next, old }: FigureChange) => {
    const place = next ?? old
    return place ? 1e5 * place.page + place.box[1] + (next ? 0 : 0.5) : 0
  }
  figures.sort((a, b) => order(a) - order(b))
  const { counts, summary } = counted(figures, failed.length, 'figure')
  const words = one.lines.size || two.lines.size ? wordsLine(wording.changes, wording.moved) : ''
  const notes: string[] = []
  if (newPages.length)
    notes.push(
      `${listed(newPages.map(({ page }) => page))} of the new file ${newPages.length > 1 ? 'have' : 'has'} no stored words, or a scan. Such a page was compared as a picture.`,
    )
  if (drawn.skipped.length)
    notes.push(
      `${listed(drawn.skipped)} of the new file ${drawn.skipped.length > 1 ? 'have' : 'has'} lines or shapes that were not compared, because the words around them moved.`,
    )
  return {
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
}
