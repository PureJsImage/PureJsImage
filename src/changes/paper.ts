import type { AbortOptions } from '../abort.ts'
import { invalidInput } from '../errors.ts'
import type { FormatPlatform } from '../inspect/formats.ts'
import { withInput } from '../inspect/inspect.ts'
import type { Gray } from '../locate/features.ts'
import { type DrawnPage, openPdfPages, type PdfPages } from '../pdf-pages/index.ts'
import { sure } from '../pdf-pages/page-reader.ts'
import type { ImageSource } from '../source.ts'
import { pageGrid } from '../view/page-grid.ts'
import { around, type Line, type Word } from './lines.ts'
import { type Box, meets } from './places.ts'
import { half, type Planes, Shrinker } from './planes.ts'
import type { Picture } from './read.ts'
import type { ChangeOptions } from './types.ts'

/** A picture on a page. */
export interface Figure {
  readonly page: number
  readonly box: Box
  /** Pixels of the stored picture for one pixel of the page grid. */
  readonly detail: number
  /** Figures with the same number show one stored picture. */
  readonly stored: number
}

export interface PageFacts {
  readonly page: number
  /** Size of the grid that all places on this page count in. */
  readonly grid: readonly [number, number]
  /** False for a scan, also when text recognition added words to it. */
  readonly words: boolean
  /** No words are stored that can be used, so a function of the application can read them from the picture. */
  readonly empty: boolean
  /** The page has lines or shapes that are not a stored picture. */
  readonly drawings: boolean
}

/** What a page shows. */
export interface Look {
  readonly planes: Planes
  /** Fonts that the file does not have, so that their letters come from other ones. */
  readonly replaced: readonly string[]
  /** Some commands of the page make no sense, so that all programs pass over them. */
  readonly broken: boolean
  /** Some colors are only close to what the page asks for. */
  readonly rough: boolean
  /** Parts that could not be drawn, in pixels of the page grid. */
  readonly missing: readonly { readonly box: Box; readonly message: string }[]
}

export interface Paper {
  readonly pages: readonly PageFacts[]
  readonly figures: readonly Figure[]
  lines(page: number): Promise<readonly Line[]>
  /** Who read the words of a page from its picture. `lines` fills it. */
  readonly readers: Map<number, string>
  /** A part of a page as a reader sees it. */
  part(page: number, box: Box, detail: number): Picture
  /** The brightness of a part, cut from a drawing of the whole page. */
  glance(page: number, box: Box): Promise<Gray>
  /** The whole page with this many pixels in a row. The last page stays in memory for its parts. */
  look(page: number, width: number): Promise<Look>
  /** The opened file, to compare what two files store for a page. */
  readonly stored: object
  close(): void
}

/** Smaller pictures are lines, bullets and parts of a drawing. */
const least = 16
const mostPixels = 16_000_000
/** Finer pictures are compared at about 450 pixels for each inch of the page. */
const mostDetail = 4
/** Pixels for one pixel of the page grid in the drawing that shows small views of all its pictures. */
const glanceDetail = 1.7
/** A small icon is drawn at least this large. */
const leastSide = 100

/** With such a note a part of the page is missing, so nothing can be said about what changed. */
const incomplete = /^(?:Picture skipped|Damaged data|The contents of this page)/u
const broken = /^Incomplete PDF/u
const rough = /blended in RGB$|^Blend mode replaced|^Graphics setting/u

/** Letters with a form of their own, except raised and lowered digits, fractions and digits in a circle. */
const otherForms = /[^\u00B2\u00B3\u00B9\u00BC-\u00BE\u2070-\u209C\u2150-\u215F\u2460-\u24FF]+/gu
/** Letters without a look. Programs put them between words, or leave them out. */
const unseen = /[\p{Cc}\p{Cf}\s]/gu

async function facts(source: ImageSource, platform: FormatPlatform, abort: AbortOptions) {
  return withInput(
    source,
    { ...abort, limits: { maxMetadataBytes: 128 << 20 } },
    async ({ opened }) => {
      const pdf = opened.kind === 'native' ? opened.pdf : undefined
      if (!pdf) throw invalidInput('This is not a PDF file.')
      const { pages } = pdf.report
      const figures = pdf.pictures.flatMap(({ page, region, width, height }, i): Figure[] => {
        if (!region || region.width < least || region.height < least || pdf.fillsPage(i)) return []
        if (pages[page - 1]?.scan) return []
        return [
          {
            page,
            box: [region.x, region.y, region.width, region.height],
            detail: Math.min(
              mostDetail,
              Math.max(
                leastSide / Math.max(region.width, region.height),
                Math.sqrt((width * height) / (region.width * region.height)),
              ),
            ),
            stored: pdf.firstOf(i) ?? i,
          },
        ]
      })
      return { pages: pages.map((page) => ({ ...page })), figures }
    },
    await platform.formats.discover(),
  )
}

export async function openPaper(
  source: ImageSource,
  platform: FormatPlatform,
  { words: read, hiddenWords, ...abort }: Pick<ChangeOptions, 'signal' | 'words' | 'hiddenWords'>,
): Promise<Paper> {
  const { pages, figures } = await facts(source, platform, abort)
  const paper = await openPdfPages(source, { ...abort, words: read, hiddenWords }, 48 << 20)
  const readers = new Map<number, string>()
  const grids = paper.pages.map((page) => pageGrid(page))
  const gridOf = (page: number) => {
    const grid = grids[page - 1]
    if (!grid) throw invalidInput(`Choose a page from 1 through ${grids.length}.`)
    return grid
  }
  let last: { readonly page: number; readonly width: number; readonly look: Look } | undefined
  const look = async (page: number, width: number): Promise<Look> => {
    if (last?.page === page && last.width === width) return last.look
    const drawn = await paper.draw(page, { width, ...abort })
    const { notes } = drawn
    const by = gridOf(page).width / width
    const seen: Look = {
      planes: await planesOf(drawn, drawn.width, drawn.height, abort),
      replaced: notes
        .map(({ kind }) => kind)
        .filter((kind) => /^Font .* replaced$/u.test(kind))
        .sort(),
      broken: notes.some(({ kind }) => broken.test(kind)),
      rough: notes.some(({ kind }) => rough.test(kind)),
      missing: notes
        .filter(({ kind }) => incomplete.test(kind))
        .map(({ kind, box }) => ({
          box: [box.x * by, box.y * by, box.width * by, box.height * by] as const,
          message: kind,
        })),
    }
    last = { page, width, look: seen }
    return seen
  }
  /** A part of a drawing of the whole page. */
  const cutFrom = async (page: number, box: Box) => {
    const grid = gridOf(page).width
    const { planes, missing } = await look(page, Math.round(grid * glanceDetail))
    const [first] = missing.filter((part) => meets(part.box, box, 0))
    if (first) throw invalidInput(first.message)
    return cut(planes, placeIn(planes, box, planes.width / grid))
  }
  return {
    pages: pages.map(({ page, text, scan, drawings }) => {
      const { width, height } = gridOf(page)
      const empty = !text || (scan && hiddenWords === 'replace')
      return { page, grid: [width, height], words: !scan, empty, drawings }
    }),
    figures,
    async lines(page) {
      const size = { width: gridOf(page).width, ...abort }
      const { lines, confidence, readBy } = await paper.text(page, size)
      if (readBy) readers.set(page, readBy)
      return lines.flatMap((line, row) => {
        const words = line.flatMap(([text, x, y, w, h], i): Word[] => {
          const unsure = (confidence?.[row]?.[i] ?? 1) < sure
          // A soft hyphen in a page shows as a hyphen.
          const plain = text
            .replace(otherForms, (letters) => letters.normalize('NFKC'))
            .replace(/\u00AD/gu, '-')
            .replace(unseen, '')
          return plain ? [{ text: plain, box: [x, y, w, h], ...(unsure && { unsure }) }] : []
        })
        return words.length ? [{ words, box: around(words.map((word) => word.box)) }] : []
      })
    },
    part(page, box, detail) {
      const grid = gridOf(page)
      const part = partOf(paper, page, grid.width, box, detail, abort)
      if (detail > glanceDetail) return part
      // The pictures of a page that need no more pixels come from one drawing of it.
      const width = Math.round(grid.width * glanceDetail)
      const size = { width, height: Math.ceil((grid.height * width) / grid.width) }
      const [, , wide, high] = placeIn(size, box, width / grid.width)
      return {
        ...part,
        width: wide,
        height: high,
        async read(w, h) {
          if (w !== wide || h !== high) return part.read(w, h)
          const planes = await cutFrom(page, box)
          // The last row of a page can be a rounded one.
          return planes.width === w && planes.height === h ? planes : part.read(w, h)
        },
      }
    },
    readers,
    glance: cutFrom,
    look,
    stored: paper,
    close: () => paper.close(),
  }
}

/** The pixels of a part in a drawing of the whole page. Two by two pixels have one color. */
function placeIn(size: { width: number; height: number }, [x, y, w, h]: Box, scale: number): Box {
  const start = (v: number, length: number) =>
    2 * Math.floor(Math.min(length - 1, Math.max(0, v * scale)) / 2)
  const [left, top] = [start(x, size.width), start(y, size.height)]
  const right = Math.max(left + 1, Math.min(size.width, Math.ceil((x + w) * scale)))
  const bottom = Math.max(top + 1, Math.min(size.height, Math.ceil((y + h) * scale)))
  return [left, top, right - left, bottom - top]
}

function cut({ width, data, blue, red }: Planes, [x, y, w, h]: Box): Planes {
  const plane = (
    from: Uint8Array,
    row: number,
    left: number,
    top: number,
    w: number,
    h: number,
  ) => {
    const part = new Uint8Array(w * h)
    for (let v = 0; v < h; v++) {
      const at = (top + v) * row + left
      part.set(from.subarray(at, at + w), v * w)
    }
    return part
  }
  const small = [half(width), x / 2, y / 2, half(w), half(h)] as const
  return {
    width: w,
    height: h,
    data: plane(data, width, x, y, w, h),
    blue: plane(blue, ...small),
    red: plane(red, ...small),
  }
}

function partOf(
  paper: PdfPages,
  page: number,
  grid: number,
  [x, y, wide, high]: Box,
  detail: number,
  abort: AbortOptions,
): Picture {
  const most = Math.sqrt(mostPixels / (wide * high))
  const width = Math.max(1, Math.round(wide * Math.min(most, detail)))
  const height = Math.max(1, Math.round((high * width) / wide))
  return {
    width,
    height,
    format: 'PDF',
    frames: 1,
    drawn: true,
    async read(w, h): Promise<Planes> {
      // Draw the page at least at this size, so that the part has a whole number of pixels.
      const across = Math.ceil((grid * Math.min(w, width)) / wide)
      const scale = across / grid
      const total = paper.pages[page - 1]
      const down = total ? Math.ceil(total.height * (across / total.width) - 1e-9) : 0
      const left = Math.floor(x * scale)
      const top = Math.floor(y * scale)
      const region = {
        x: left,
        y: top,
        width: Math.min(across, Math.ceil((x + wide) * scale)) - left,
        height: Math.min(down, Math.ceil((y + high) * scale)) - top,
      }
      const drawn = await paper.draw(page, { width: across, region, ...abort })
      const missing = drawn.notes.find(({ kind }) => incomplete.test(kind))
      if (missing) throw invalidInput(missing.kind)
      return planesOf(drawn, Math.min(w, region.width), Math.min(h, region.height), abort)
    },
  }
}

async function planesOf(
  { dataset, width, height }: DrawnPage,
  w: number,
  h: number,
  abort: AbortOptions,
) {
  const shrinker = new Shrinker(width, height, w, h)
  const bands = dataset.readPlane({
    displayAxes: ['x', 'y'],
    fixedIndices: [],
    x: 0,
    y: 0,
    width,
    height,
    ...abort,
  })
  for await (const band of bands) {
    const bytes = new Uint8Array(band.data.buffer, band.data.byteOffset, band.data.byteLength)
    for (let row = 0; row < band.height; row++)
      shrinker.add(band.y + row, bytes.subarray(row * band.stride, row * band.stride + 3 * width))
    band.release?.()
  }
  return shrinker.finish()
}
