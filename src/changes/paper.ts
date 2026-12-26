import type { AbortOptions } from '../abort.ts'
import { invalidInput } from '../errors.ts'
import type { FormatPlatform } from '../inspect/formats.ts'
import { withInput } from '../inspect/inspect.ts'
import { openPdfPages, type PdfPages } from '../pdf-pages/index.ts'
import type { ImageSource } from '../source.ts'
import { pageGrid } from '../view/page-grid.ts'
import type { Box } from './places.ts'
import { type Planes, Shrinker } from './planes.ts'
import type { Picture } from './read.ts'

/** A word with its place on the page. */
export interface Word {
  readonly text: string
  readonly box: Box
}
export interface Line {
  readonly words: readonly Word[]
  readonly box: Box
  /** The first words of the caption that this line belongs to. */
  readonly caption?: string
}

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
  /** False for a scan and for a page without stored words. */
  readonly words: boolean
  /** The page has lines or shapes that are not a stored picture. */
  readonly drawings: boolean
}

export interface Paper {
  readonly pages: readonly PageFacts[]
  readonly figures: readonly Figure[]
  lines(page: number): Promise<readonly Line[]>
  /** A part of a page as a reader sees it. */
  part(page: number, box: Box, detail: number): Picture
  close(): void
}

export function around(boxes: readonly Box[]): Box {
  const left = Math.min(...boxes.map(([x]) => x))
  const top = Math.min(...boxes.map(([, y]) => y))
  const right = Math.max(...boxes.map(([x, , w]) => x + w))
  const bottom = Math.max(...boxes.map(([, y, , h]) => y + h))
  return [left, top, right - left, bottom - top]
}

/** Smaller pictures are lines, bullets and parts of a drawing. */
const least = 16
const mostPixels = 16_000_000

/** With such a note a part of the page is missing, so nothing can be said about what changed. */
const incomplete = /^(?:Picture skipped|Damaged data|Incomplete PDF|The contents of this page)/u

async function facts(source: ImageSource, platform: FormatPlatform, abort: AbortOptions) {
  return withInput(
    source,
    { ...abort },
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
            detail: Math.sqrt((width * height) / (region.width * region.height)),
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
  abort: AbortOptions,
): Promise<Paper> {
  const { pages, figures } = await facts(source, platform, abort)
  const paper = await openPdfPages(source, abort)
  const grids = paper.pages.map((page) => pageGrid(page))
  const gridOf = (page: number) => {
    const grid = grids[page - 1]
    if (!grid) throw invalidInput(`Choose a page from 1 through ${grids.length}.`)
    return grid
  }
  return {
    pages: pages.map(({ page, text, scan, drawings }) => {
      const { width, height } = gridOf(page)
      return { page, grid: [width, height], words: text && !scan, drawings }
    }),
    figures,
    async lines(page) {
      const { lines } = await paper.text(page, { width: gridOf(page).width, ...abort })
      return lines.map((line) => {
        const words = line.map(
          ([text, ...box]): Word => ({
            text: text.normalize('NFKC'),
            box: [box[0], box[1], box[2], box[3]],
          }),
        )
        return { words, box: around(words.map((word) => word.box)) }
      })
    },
    part: (page, box, detail) => partOf(paper, page, gridOf(page).width, box, detail, abort),
    close: () => paper.close(),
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
  const width = Math.round(wide * Math.min(most, Math.max(1, detail)))
  const height = Math.max(1, Math.round((high * width) / wide))
  return {
    width,
    height,
    format: 'PDF',
    frames: 1,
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
      const { dataset, notes } = await paper.draw(page, { width: across, region, ...abort })
      const missing = notes.find(({ kind }) => incomplete.test(kind))
      if (missing) throw invalidInput(missing.kind)
      const shrinker = new Shrinker(
        region.width,
        region.height,
        Math.min(w, region.width),
        Math.min(h, region.height),
      )
      const bands = dataset.readPlane({
        displayAxes: ['x', 'y'],
        fixedIndices: [],
        x: 0,
        y: 0,
        width: region.width,
        height: region.height,
        ...abort,
      })
      for await (const band of bands) {
        const bytes = new Uint8Array(band.data.buffer, band.data.byteOffset, band.data.byteLength)
        for (let row = 0; row < band.height; row++)
          shrinker.add(
            band.y + row,
            bytes.subarray(row * band.stride, row * band.stride + 3 * region.width),
          )
        band.release?.()
      }
      return shrinker.finish()
    },
  }
}
