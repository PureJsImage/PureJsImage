import type { AbortOptions } from '../abort.ts'
import { throwIfAborted } from '../abort.ts'
import type { Colors } from '../blocks/results/canvas.ts'
import { nextTurn } from '../engine/turn.ts'
import { ImageError } from '../errors.ts'
import { checkHost } from '../host-globals.ts'
import type { FormatPlatform } from '../inspect/formats.ts'
import type { ImageSource } from '../source.ts'
import { drawings } from './drawings.ts'
import {
  changeOf,
  type FigureItem,
  partnersOf,
  standingFigures,
  type Version,
  versionOf,
} from './figures.ts'
import { drawnBefore, inPlace, prepareFigures } from './inplace.ts'
import { pairByLooks } from './itemlooks.ts'
import { countItems, itemsLine, outcomesOf } from './items.ts'
import { ItemWords } from './itemwords.ts'
import type { Line, PageLines } from './lines.ts'
import { Matcher, type Outcome } from './matcher.ts'
import { withoutWords } from './overwords.ts'
import { Looks, onlyWords } from './pages.ts'
import { openPaper, type Paper } from './paper.ts'
import type { Box } from './places.ts'
import { findProducts } from './products.ts'
import { counted, type Failure, withPictures } from './report.ts'
import type { Scene, Shoot } from './shots.ts'
import { standing } from './standing.ts'
import {
  type ChangeOptions,
  type DocumentChanges,
  type FigureChange,
  type FigurePlace,
  important,
  type WordChange,
} from './types.ts'
import { matchWords, unknownLetter } from './wording.ts'

/** Finds the pages that both files store in the same way, also behind a page that is new or gone. */
async function equalTo(before: Paper, after: Paper) {
  const { equalPages } = await import('../pdf-pages/stored.ts')
  const equal = equalPages(before.stored, after.stored)
  const twins = new Map<number, number>()
  let shift = 0
  for (const { page } of after.pages)
    for (const by of new Set([shift, 0]))
      if (await equal(page + by, page)) {
        twins.set(page, page + by)
        shift = by
        break
      }
  return { equal, twins }
}

/** The words of each page. A page without them, or with a font that cannot be read, is left out. */
async function wordsOf(
  paper: Paper,
  side: string,
  failed: Failure[],
  options: ChangeOptions,
  known = (_page: number): readonly Line[] | undefined => undefined,
) {
  const lines = new Map<number, readonly Line[]>()
  const all = new Map<number, readonly Line[]>()
  const boxes = new Map<number, readonly Box[]>()
  for (const { page, words, empty } of paper.pages) {
    await nextTurn()
    throwIfAborted(options.signal)
    if (!words && !(empty && options.words)) continue
    try {
      const found = known(page) ?? (await paper.lines(page))
      const words = found.flatMap((line) => line.words)
      all.set(page, found)
      // Letters of another font are left out of the drawings. Words of a scan belong to its picture.
      if (!paper.readers.has(page))
        boxes.set(
          page,
          words.map(({ box }) => box),
        )
      const unread = words.filter(({ text }) => text.includes(unknownLetter)).length
      if (words.length && unread < 0.3 * words.length) lines.set(page, found)
    } catch (error) {
      throwIfAborted(options.signal)
      checkHost(error)
      if (error instanceof ImageError && error.code === 'WORDS_FAILED') throw error
      const message = error instanceof Error ? error.message : 'Its words cannot be read.'
      failed.push({ file: `${side}, page ${page}`, message })
    }
  }
  return { lines, all, boxes }
}

/** Pages without words, and pages whose words were read from the picture. */
const picturesOf = ({ pages, readers }: Paper, lines: ReadonlyMap<number, readonly Line[]>) =>
  pages.flatMap(({ page }) => (lines.has(page) && !readers.has(page) ? [] : [page]))

const pageLines = ({ paper, lines, own }: Version): PageLines[] =>
  [...lines].map(([page, words]) => ({
    page,
    height: paper.pages[page - 1]?.grid[1] ?? 1,
    lines: words.filter((line) => !own.has(line)),
  }))

function wordsLine(words: readonly WordChange[], moved: number) {
  const names = {
    value: 'value',
    words: 'wording',
    new: 'new part',
    gone: 'part gone',
    running: 'running line',
    cell: 'value in another cell',
  }
  const parts = Object.entries(names).flatMap(([kind, name]) => {
    const count = words.filter((change) => change.kind === kind).length
    if (!count) return []
    const several = { gone: 'parts gone', cell: 'values in another cell' }[kind] ?? `${name}s`
    return [`${count} ${count > 1 ? several : name}`]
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

async function compared(
  before: Paper,
  after: Paper,
  platform: FormatPlatform,
  options: ChangeOptions,
  abort: AbortOptions,
): Promise<DocumentChanges> {
  const failed: Failure[] = []
  const olds = await wordsOf(before, 'old', failed, options)
  const { equal, twins } = await equalTo(before, after)
  for (const [page, twin] of twins) {
    const by = before.readers.get(twin)
    if (by) after.readers.set(page, by)
  }
  const news = await wordsOf(after, 'new', failed, options, (page) =>
    olds.all.get(twins.get(page) ?? 0),
  )
  const looks = new Looks(
    { paper: before, boxes: olds.boxes },
    { paper: after, boxes: news.boxes },
    equal,
    abort,
  )
  // A page with words in one file and a scan in the other one is compared as a picture.
  const even = before.pages.length === after.pages.length
  if (even)
    for (const { page } of after.pages) {
      if (olds.lines.has(page) === news.lines.has(page)) continue
      const pair = await looks.compare(page, page)
      // A scan has no words that can be compared.
      const stored = olds.all.has(page) && news.all.has(page)
      if (
        stored &&
        pair &&
        onlyWords(pair, olds.boxes.get(page) ?? [], news.boxes.get(page) ?? [])
      ) {
        for (const { lines, all } of [olds, news]) lines.set(page, all.get(page) ?? [])
      } else for (const { lines } of [olds, news]) lines.delete(page)
    }
  let [oldPictures, newPictures] = [picturesOf(before, olds.lines), picturesOf(after, news.lines)]
  if (even) oldPictures = newPictures = [...oldPictures, ...newPictures]
  const products = findProducts(
    { paper: before, lines: olds.lines },
    { paper: after, lines: news.lines },
  )
  const [one, two] = [
    versionOf(before, olds.lines, olds.boxes, new Set(oldPictures), products?.old),
    versionOf(after, news.lines, news.boxes, new Set(newPictures), products?.new),
  ]
  const matcher = new Matcher<FigureItem>(options)
  if (products) await pairByLooks(products, one.items, two.items, matcher)
  const itemWords = products && new ItemWords(products)
  const rest = matchWords(pageLines(one), pageLines(two), itemWords?.votes)
  const matched = itemWords?.joined(rest) ?? rest
  const pages = new Map(matched.pages)
  if (even) {
    // Pages without common words belong together by their number.
    const taken = new Set([...pages.values()].map(({ page }) => page))
    // Two pages of a catalog without common words show different products.
    const others = new Set([...(products?.old ?? []), ...(products?.new ?? [])].map((p) => p.page))
    for (const { page } of after.pages)
      if (!pages.has(page) && !taken.has(page))
        pages.set(page, { page, still: others.has(page) ? 0 : 1 })
  }
  await looks.compareAll(
    matched,
    pages,
    (page) => two.pictured.has(page),
    (pair) => prepareFigures(pair, one.items, two.items, matcher),
  )
  const { pairs, lost } = looks
  failed.push(...looks.failed)
  const wording = matched.changes(standing(matched, pairs))
  const stood = await standingFigures(one, two, pairs, lost, products)
  const placed = await inPlace(stood.olds, stood.news, pairs, matcher, [one, two], products)
  const partners = partnersOf(placed.olds, placed.news, pages, even, products)
  // Small views of all pictures on a page come from one drawing of it.
  const sorted = (items: readonly FigureItem[]) => items.toSorted((a, b) => a.page - b.page)
  const all = sorted([...placed.olds, ...stood.still])
  const outcomes: Outcome<FigureItem>[] = []
  const compared = await matcher.run(all, sorted(placed.news), partners, stood.still)
  for (const outcome of products ? outcomesOf(compared, products) : compared)
    outcomes.push(
      await drawnBefore(withoutWords(outcome, one, two), [before, after], pairs, matcher),
    )
  for (const { item, message } of matcher.failed)
    failed.push({ file: `${item.paper === after ? 'new' : 'old'}, ${item.name}`, message })
  const drawn = await drawings(one, two, { matched, wording }, pages, pairs, lost)
  const figures = [
    ...stood.same,
    ...placed.figures,
    ...outcomes.map((outcome) => changeOf(outcome, two.lines, pairs)),
    ...drawn.figures,
  ]
  const order = ({ new: next, old }: FigureChange) => {
    const place = next ?? old
    return place ? 1e5 * place.page + place.box[1] + (next ? 0 : 0.5) : 0
  }
  figures.sort((a, b) => order(a) - order(b))
  const { counts, summary } = counted(figures, failed.length, 'figure')
  const items =
    products &&
    itemWords &&
    countItems(products, figures, wording.changes, itemWords.owners, [one, two])
  const words = one.lines.size || two.lines.size ? wordsLine(wording.changes, wording.moved) : ''
  const notes: string[] = []
  if (!even) {
    const [old, own] = [before.pages.length, after.pages.length]
    notes.push(`The new file has ${own} page${own > 1 ? 's' : ''}, and the old one has ${old}.`)
  }
  const pictures = after.pages.filter(({ page }) => two.pictured.has(page) && !two.lines.has(page))
  if (pictures.length) {
    const more = pictures.some(({ empty }) => empty) && !options.words
    notes.push(
      `${listed(pictures.map(({ page }) => page))} of the new file ${pictures.length > 1 ? 'have' : 'has'} no stored words, or a scan. Such a page was compared as a picture.${more ? ' Set "words" to compare its words too.' : ''}`,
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
  for (const side of ['old', 'new'] as const) {
    const pages = [...looks.broken[side]].sort((a, b) => a - b)
    if (pages.length)
      notes.push(
        `${listed(pages)} of the ${side} file ${pages.length > 1 ? 'have' : 'has'} commands that make no sense. They were passed over, as PDF programs do.`,
      )
  }
  const report: DocumentChanges = {
    kind: 'documents',
    summary: [items && itemsLine(items), figures.length || failed.length ? summary : '', words]
      .filter(Boolean)
      .join('. '),
    counts,
    ...(items ? { items } : {}),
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
    ...wording.changes.map((change) => wordScene(change, one, two, !!products)),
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
function wordScene(
  { kind, old, new: next, near }: WordChange,
  one: Version,
  two: Version,
  hasItems: boolean,
): Scene {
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
  const { page = 0, text = '' } = next ?? old ?? {}
  const item = hasItems && near
  return {
    name: item && text.startsWith(item) ? item : `${item || `page ${page}`} ${text.slice(0, 24)}`,
    what: kind,
    ...(old ? { old: place(one, old) } : {}),
    ...(next ? { new: place(two, next) } : {}),
    places: [],
  }
}
