import { throwIfAborted } from '../abort.ts'
import { ImageError, invalidInput } from '../errors.ts'
import type { FormatPlatform } from '../inspect/formats.ts'
import { pageWidth } from '../pdf-pages/detail.ts'
import { openPdfPages, type PdfPages } from '../pdf-pages/index.ts'
import type { DrawnPage } from '../picture.ts'
import type { CropOptions } from '../pipeline.ts'
import { File } from '../readers/pdf/file.ts'
import { pageSize, readPages } from '../readers/pdf/pages.ts'
import { cropped, isEmpty, mostPixels, pixelsOf, type Rgb, readRgb } from './pixels.ts'
import type { CitedPixels, PictureOptions } from './types.ts'

/** A stored word on the grid of the page. Its place is finer than one pixel. */
export interface Word extends CropOptions {
  readonly text: string
  /** Words of one stored line have the same number. */
  readonly line: number
}

export interface PageText {
  readonly words: readonly Word[]
  /** Warnings of the text reader about the whole page. */
  readonly notes: readonly string[]
  /** Why the words could not be read, for example a limit. This is not a page without words. */
  readonly unread?: string
}

export interface SeenPixels {
  readonly check: CitedPixels | undefined
  /** All pixels have one color, so nothing is to be seen. */
  readonly empty: boolean
}

export interface Grid {
  readonly width: number
  readonly height: number
}

/** A whole page in built-in letters. */
export interface WholePage {
  readonly rgb: Rgb
  /** Pixels of this drawing for each pixel of the grid. */
  readonly scale: number
  /** What the drawing warns about. */
  readonly notes: readonly string[]
}

/** A page is drawn in at most this width. A scan is made smaller for it. */
const mostWhole = 1400
/** A page with more words than that is drawn in parts. */
const mostAtOnce = 12_000
/** Whole pages that stay in memory, with up to 8 MB each. */
const keptPages = 4
/** Word boxes come from a larger drawing, so that a place between two columns stays clear. */
const finer = 4
const mostTextPixels = 6e7
/** A larger grid than that of any scan that opens. */
const mostWidth = 100_000

/** The smallest rectangle around all parts. */
export function unionOf(parts: readonly CropOptions[]): CropOptions | undefined {
  const [first] = parts
  if (!first) return
  let { x, y } = first
  let right = x + first.width
  let bottom = y + first.height
  for (const part of parts) {
    x = Math.min(x, part.x)
    y = Math.min(y, part.y)
    right = Math.max(right, part.x + part.width)
    bottom = Math.max(bottom, part.y + part.height)
  }
  return { x, y, width: right - x, height: bottom - y }
}

/** The warnings of a drawing as text. */
export const textsOf = ({ notes }: DrawnPage) =>
  notes.map(({ kind, count }) => `${count} × ${kind}`)

const isGone = (error: unknown) => error instanceof ImageError

/** An open PDF with one grid for each page, which the commands `text --json` and `view` use too. */
export class Paper {
  readonly #bytes: Uint8Array
  readonly #plain: PdfPages
  readonly #shown: PdfPages
  readonly #signal: AbortSignal | undefined
  readonly #text = new Map<number, Promise<PageText>>()
  readonly #grids = new Map<number, Promise<Grid>>()
  readonly #wholes = new Map<number, Promise<WholePage | undefined>>()
  #scans: Promise<readonly (Grid | undefined)[]> | undefined

  private constructor(
    bytes: Uint8Array,
    plain: PdfPages,
    shown: PdfPages,
    signal: AbortSignal | undefined,
  ) {
    this.#bytes = bytes
    this.#plain = plain
    this.#shown = shown
    this.#signal = signal
  }

  static async open(bytes: Uint8Array, { fonts, limits, signal }: PictureOptions) {
    const shared = { ...(limits ? { limits } : {}), ...(signal ? { signal } : {}) }
    const plain = await openPdfPages(bytes, shared)
    // Pixels are compared in letters that are the same on every computer.
    const shown = fonts ? await openPdfPages(bytes, { ...shared, fonts }) : plain
    return new Paper(bytes, plain, shown, signal)
  }

  get count() {
    return this.#plain.pages.length
  }

  /** Points of the page. */
  points(page: number) {
    const size = this.#plain.pages[page - 1]
    if (!size) throw invalidInput(`Choose a PDF page from 1 through ${this.count}.`)
    return size
  }

  /** The words of a page, on the grid of that page. */
  text(page: number): Promise<PageText> {
    const known = this.#text.get(page)
    if (known) return known
    const made = this.#readText(page).catch((error: unknown) => {
      throwIfAborted(this.#signal)
      if (!(error instanceof ImageError)) throw error
      const limit = error.code === 'LIMIT_EXCEEDED'
      return {
        words: [],
        notes: [],
        unread: limit ? 'A limit stopped it. Set "limits" to higher values.' : error.message,
      }
    })
    this.#text.set(page, made)
    return made
  }

  async #readText(page: number): Promise<PageText> {
    const points = this.points(page)
    const width = Math.max(
      1,
      Math.min(
        finer * pageWidth(this.#plain, page),
        Math.floor(Math.sqrt((mostTextPixels * points.width) / points.height)),
      ),
    )
    const { lines, notes } = await this.#plain.text(page, { width })
    const hidden = !lines.length || notes.some((note) => note.includes('Invisible text'))
    if (!this.#grids.has(page)) this.#grids.set(page, this.#findGrid(page, hidden))
    const scale = (await this.grid(page)).width / width
    const words: Word[] = []
    for (const [line, row] of lines.entries())
      for (const [text, x, y, w, h] of row)
        words.push({
          text,
          x: x * scale,
          y: y * scale,
          width: w * scale,
          height: h * scale,
          line,
        })
    return { words, notes }
  }

  /** The words can say that a page is no scan, which saves a look at all of its figures. */
  async #findGrid(page: number, canBeScan: boolean): Promise<Grid> {
    const scan = canBeScan ? (await this.#findScans())[page - 1] : undefined
    if (scan) return scan
    const { width: w, height: h } = this.points(page)
    const width = pageWidth(this.#plain, page)
    return { width, height: Math.ceil((h * width) / w - 1e-9) }
  }

  #findScans() {
    this.#scans ??= (async () => {
      try {
        const file = new File(this.#bytes, this.#signal)
        const { pages } = await readPages(file, await file.open())
        return pages.map((page) => {
          const width = page.scan ? pageSize(page).width : 0
          const height = Math.ceil((page.height * width) / page.width - 1e-9)
          return width ? { width, height } : undefined
        })
      } catch (error) {
        throwIfAborted(this.#signal)
        // The figures of a file can be damaged while its pages still open.
        if (isGone(error)) return []
        throw error
      }
    })()
    return this.#scans
  }

  /**
   * Count in the grid of an older citation, which can have another width. False when the page has
   * another shape.
   */
  countIn(page: number, { width, height }: Grid): boolean {
    const points = this.points(page)
    if (width > mostWidth || Math.abs((points.height * width) / points.width - height) > 1)
      return false
    this.#grids.set(page, Promise.resolve({ width, height }))
    this.#text.delete(page)
    this.#wholes.delete(page)
    return true
  }

  /** The grid that citations of this page count in: a scan has its own pixels. */
  async grid(page: number): Promise<Grid> {
    if (!this.#grids.has(page)) await this.text(page)
    const known = this.#grids.get(page)
    if (known) return known
    // The words of this page do not open. Its drawing still can.
    const made = this.#findGrid(page, true)
    this.#grids.set(page, made)
    return made
  }

  /** Free the words of a page that is not needed any more. */
  forget(page: number) {
    this.#text.delete(page)
  }

  /** All of a page in built-in letters, drawn once. Nothing when it cannot be drawn. */
  whole(page: number): Promise<WholePage | undefined> {
    const known = this.#wholes.get(page)
    if (known) return known
    // Places come in the order of the pages, so the oldest page is not needed again soon.
    const [oldest] = this.#wholes.keys()
    if (oldest !== undefined && this.#wholes.size >= keptPages) this.#wholes.delete(oldest)
    const made = this.#drawWhole(page)
    this.#wholes.set(page, made)
    return made
  }

  async #drawWhole(page: number): Promise<WholePage | undefined> {
    const { width: full } = await this.grid(page)
    const width = Math.min(full, mostWhole)
    const points = this.points(page)
    const height = Math.max(1, Math.ceil((points.height * width) / points.width - 1e-9))
    const { words } = await this.text(page)
    // The letters of a very dense page do not fit into memory at once. They do in two or four parts.
    for (const count of words.length > mostAtOnce ? [2, 4] : [1, 2, 4]) {
      const drawn = await this.#drawStrips(page, { width, height }, count)
      if (drawn) return { ...drawn, scale: width / full }
    }
    return
  }

  /** The whole page from some drawings below each other. */
  async #drawStrips(page: number, { width, height }: Grid, count: number) {
    const data = new Uint8Array(3 * width * height)
    const notes: string[] = []
    for (let i = 0; i < count; i++) {
      const y = Math.floor((i * height) / count)
      const strip = { x: 0, y, width, height: Math.floor(((i + 1) * height) / count) - y }
      if (!strip.height) continue
      const drawn = await this.#tryDraw(page, width, strip)
      if (!drawn) return
      const rgb = await readRgb(drawn, { ...strip, y: 0 }, this.#signal)
      if (count === 1) return { rgb, notes: textsOf(drawn) }
      data.set(rgb.data, 3 * width * y)
      notes.push(...textsOf(drawn))
    }
    return { rgb: { data, width, height }, notes }
  }

  /** A part of the page at some width of the whole page. */
  async draw(page: number, width: number, region: CropOptions, exact = false): Promise<DrawnPage> {
    return (exact ? this.#plain : this.#shown).draw(page, { width, region })
  }

  /**
   * A check of the pixels of each part on the grid, in built-in letters. Nothing for a part that is
   * too large or cannot be drawn.
   */
  async pixels(
    page: number,
    parts: readonly CropOptions[],
    platform: FormatPlatform,
  ): Promise<readonly SeenPixels[]> {
    const { width } = await this.grid(page)
    const signal = this.#signal
    const seen = (rgb: Rgb | undefined): SeenPixels => ({
      check: rgb && pixelsOf(rgb, platform.sha256),
      empty: !!rgb && isEmpty(rgb),
    })
    const whole = await this.#wholes.get(page)
    if (whole?.scale === 1)
      return parts.map((part) =>
        seen(part.width * part.height > mostPixels ? undefined : cropped(whole.rgb, part)),
      )
    const around = unionOf(parts)
    // One drawing serves all parts, unless they lie far apart on a large scan.
    const together = around && around.width * around.height <= mostPixels
    const shared = together ? await this.#tryDraw(page, width, around) : undefined
    const result: SeenPixels[] = []
    for (const part of parts) {
      if (part.width * part.height > mostPixels || (together && !shared)) {
        result.push({ check: undefined, empty: false })
        continue
      }
      const drawn = shared ?? (await this.#tryDraw(page, width, part))
      const { x, y } = shared && around ? around : part
      const own = { x: part.x - x, y: part.y - y, width: part.width, height: part.height }
      result.push(seen(drawn && (await readRgb(drawn, own, signal))))
    }
    return result
  }

  async #tryDraw(page: number, width: number, region: CropOptions) {
    try {
      return await this.draw(page, width, region, true)
    } catch (error) {
      throwIfAborted(this.#signal)
      if (isGone(error)) return
      throw error
    }
  }

  /** What the text reader warns about, for one part only. */
  async textWarnings(page: number, region: CropOptions): Promise<readonly string[]> {
    const { width } = await this.grid(page)
    try {
      return (await this.#plain.text(page, { width, region })).notes
    } catch (error) {
      throwIfAborted(this.#signal)
      if (!isGone(error)) throw error
      return []
    }
  }

  /** What the drawing warns about, for one part only. */
  async drawingWarnings(page: number, region: CropOptions): Promise<readonly string[]> {
    const { width } = await this.grid(page)
    try {
      return textsOf(await this.draw(page, width, region))
    } catch (error) {
      throwIfAborted(this.#signal)
      if (!(error instanceof ImageError)) throw error
      return [error.message]
    }
  }

  close() {
    this.#plain.close()
    this.#shown.close()
  }
}
