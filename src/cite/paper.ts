import { throwIfAborted } from '../abort.ts'
import { ImageError, invalidInput } from '../errors.ts'
import { checkHost } from '../host-globals.ts'
import type { FormatPlatform } from '../inspect/formats.ts'
import { pageWidth } from '../pdf-pages/detail.ts'
import { openPdfPages, type PdfPages } from '../pdf-pages/index.ts'
import { shapeWarnings } from '../pdf-pages/page-reader.ts'
import { clippedWords, paintOrder } from '../pdf-pages/paint-order.ts'
import { pictureNote } from '../pdf-pages/picture-cover.ts'
import { stripDrawings } from '../pdf-pages/program.ts'
import type { TextOfPage } from '../pdf-pages/text.ts'
import { lookAtPicture } from '../pdf-pages/unread.ts'
import type { DrawnPage } from '../picture.ts'
import type { CropOptions } from '../pipeline.ts'
import { File } from '../readers/pdf/file.ts'
import { pageSize, readPages } from '../readers/pdf/pages.ts'
import { type DrawnLines, drawnLines } from './drawn-lines.ts'
import { colorsOf, type Packed, packed } from './packed.ts'
import { cropped, isEmpty, mostPixels, pixelsOf, type Rgb, readRgb } from './pixels.ts'
import type { Rules } from './rules.ts'
import type { CitedPixels, PictureOptions } from './types.ts'
import { type Obstacle, obstacles } from './visibility.ts'

/** A stored word on the grid of the page. Its place is finer than one pixel. */
export interface Word extends CropOptions {
  readonly text: string
  /** Words of one stored line have the same number. */
  readonly line: number
  readonly clipped?: boolean
  /** How sure the reader of a picture is. Stored words have none. */
  readonly confidence?: number
  readonly shapeWarning?: string
}

export interface PageText {
  readonly words: readonly Word[]
  /** Warnings of the text reader about the whole page. */
  readonly notes: readonly string[]
  /** Why the words could not be read, for example a limit. This is not a page without words. */
  readonly unread?: string
  /** Who read the words from the picture of the page. */
  readonly readBy?: string
  /** The picture of the page is empty. */
  readonly blank?: boolean
}

export type PaperOptions = Pick<
  PictureOptions,
  'fonts' | 'limits' | 'signal' | 'words' | 'hiddenWords'
>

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
  readonly rgb: Rgb | Packed
  readonly obstacles?: readonly Obstacle[]
  /** The lines through words, from the list of drawings of each part of the page. */
  readonly lines?: readonly DrawnLines[]
  /** Pixels of this drawing for each pixel of the grid. */
  readonly scale: number
  /** What the drawing warns about. */
  readonly notes: readonly string[]
}

/** A whole page that is not packed. */
export interface Colors extends WholePage {
  readonly rgb: Rgb
}
const isPlain = (whole: WholePage): whole is Colors => !('runs' in whole.rgb)

/** A page is drawn in at most this width. A scan is made smaller for it. */
const mostWhole = 1400
/** A page with more words than that is drawn in parts. */
const mostAtOnce = 3_000
/** Whole pages that stay in memory as they are, with up to 8 MB each. */
const keptPages = 4
/** For more questions about the same file, pages stay packed. That is about 80 pages of text. */
const mostPacked = 24 << 20
/** Word boxes come from a larger drawing, so that a place between two columns stays clear. */
const finer = 4
const mostTextPixels = 6e7
/** A larger grid than that of any scan that opens. */
const mostWidth = 100_000
/** A scan is drawn at three sizes, so its decoded colors stay, with up to this share of the memory. */
const mostKept = 48 << 20
const keptShare = 3 / 8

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
const isLimit = (error: unknown) => error instanceof ImageError && error.code === 'LIMIT_EXCEEDED'

const keyOf = (page: number, { x, y, width, height }: CropOptions) =>
  [page, x, y, width, height].join()

const seenIn = (rgb: Rgb | undefined, platform: FormatPlatform): SeenPixels => ({
  check: rgb && pixelsOf(rgb, platform.sha256),
  empty: !!rgb && isEmpty(rgb),
})

/** An open PDF with one grid for each page, which the commands `text --json` and `view` use too. */
export class Paper {
  readonly #bytes: Uint8Array
  readonly #plain: PdfPages
  readonly #shown: PdfPages
  readonly #signal: AbortSignal | undefined
  readonly #text = new Map<number, Promise<PageText>>()
  /** Pages that are mostly a picture, until somebody asks what it has. */
  readonly #pictures = new Map<number, TextOfPage | Promise<boolean>>()
  readonly #grids = new Map<number, Promise<Grid>>()
  readonly #wholes = new Map<number, Promise<WholePage | undefined>>()
  readonly #packed = new Set<number>()
  #packedLeft: number
  /** The colors of the packed page that was read last. Citations come page by page. */
  #colors: { readonly page: number; readonly whole: Colors } | undefined
  /** Lines that were found on whole pages, for each direction of the words. */
  readonly rules = new Map<string, Rules>()
  /** Checks of parts that were drawn before a citation asks for them. */
  readonly #seen = new Map<string, SeenPixels>()
  /** Checks of the same heading or row in different answers. */
  readonly #checks = new Map<string, SeenPixels>()
  #strips: { page: number; drawn: DrawnPage; pieces: Map<string, Rgb>; left: number } | undefined
  readonly #share: boolean
  #scans: Promise<readonly (Grid | undefined)[]> | undefined
  /** Words that can still stay in memory for the next question, and the pages whose words do. */
  #left: number
  readonly #kept = new Set<number>()

  private constructor(
    bytes: Uint8Array,
    plain: PdfPages,
    shown: PdfPages,
    signal: AbortSignal | undefined,
    keep: number,
    share = false,
  ) {
    this.#share = share
    this.#left = keep
    // A single page stays in memory anyway. Packing it would make another copy.
    this.#packedLeft = keep && plain.pages.length > 1 ? mostPacked : 0
    this.#bytes = bytes
    this.#plain = plain
    this.#shown = shown
    this.#signal = signal
  }

  /** `keep` is the number of words that stay for more questions about the same file. Pages do too. */
  static async open(
    bytes: Uint8Array,
    { fonts, limits, signal, words, hiddenWords }: PaperOptions,
    keep = 0,
  ) {
    const shared = { ...(limits ? { limits } : {}), ...(signal ? { signal } : {}) }
    const kept = Math.min(mostKept, (limits?.maxWorkingBytes ?? mostKept / keptShare) * keptShare)
    const plain = await openPdfPages(bytes, { ...shared, words, hiddenWords }, kept)
    // Pixels are compared in letters that are the same on every computer.
    const shown = fonts ? await openPdfPages(bytes, { ...shared, fonts }) : plain
    return new Paper(bytes, plain, shown, signal, keep, !!keep && !fonts && !limits)
  }

  /** A PDF that a caller has open. It stays open. */
  static over(bytes: Uint8Array, pages: PdfPages, signal: AbortSignal | undefined) {
    return new Paper(bytes, pages, pages, signal, 0)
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
      checkHost(error)
      if (!(error instanceof ImageError) || error.code === 'WORDS_FAILED') throw error
      const limit = error.code === 'LIMIT_EXCEEDED'
      return {
        words: [],
        notes: [],
        unread: limit ? 'A limit stopped it. Set "limits" to higher values.' : error.message,
      }
    })
    this.#text.set(page, made)
    const keep = ({ words: { length } }: PageText) => {
      if (this.#kept.has(page) || length > this.#left) return
      this.#left -= length
      this.#kept.add(page)
    }
    if (this.#left) made.then(keep, () => {})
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
    const text = await this.#plain.text(page, { width })
    const { lines, readBy, confidence, blank } = text
    const notes = text.notes.filter((note) => note !== pictureNote)
    if (notes.length < text.notes.length && !this.#pictures.has(page))
      this.#pictures.set(page, text)
    const hidden = !lines.length || readBy || notes.some((note) => note.includes('Invisible text'))
    if (!this.#grids.has(page)) this.#grids.set(page, this.#findGrid(page, !!hidden))
    const scale = (await this.grid(page)).width / width
    const words: Word[] = []
    for (const [line, row] of lines.entries())
      for (const [i, entry] of row.entries()) {
        const [text, x, y, w, h] = entry
        const warning = readBy && shapeWarnings.get(entry)
        const sure = confidence?.[line]?.[i]
        words.push({
          text,
          x: x * scale,
          y: y * scale,
          width: w * scale,
          height: h * scale,
          line,
          ...(clippedWords.has(entry) && { clipped: true }),
          ...(warning && { shapeWarning: warning }),
          ...(typeof sure === 'number' ? { confidence: sure } : {}),
        })
      }
    return { words, notes, ...(readBy ? { readBy } : {}), ...(blank ? { blank } : {}) }
  }

  /**
   * The pages whose pictures have words that nobody read, such as a scan with the stamp of a court.
   * Without them nobody can say that something is not in the file. Ask after `text`.
   */
  async unreadPictures(pages: readonly number[]): Promise<readonly number[]> {
    const found: number[] = []
    for (const page of pages) {
      let known = this.#pictures.get(page)
      if (!known) continue
      if (!(known instanceof Promise)) {
        known = lookAtPicture(this.#plain, page, known, this.#signal).then((look) => !!look?.unread)
        this.#pictures.set(page, known)
      }
      if (await known) found.push(page)
    }
    return found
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
    this.#packed.delete(page)
    this.#colors = undefined
    this.rules.clear()
    this.#seen.clear()
    this.#checks.clear()
    this.#strips = undefined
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
    if (!this.#kept.has(page)) this.#text.delete(page)
  }

  /** All of a page in built-in letters, drawn once. Nothing when it cannot be drawn. */
  whole(page: number): Promise<WholePage | undefined> {
    const known = this.#wholes.get(page)
    if (known) return known
    // Places come in the order of the pages, so the oldest page is not needed again soon.
    const [oldest, ...others] = [...this.#wholes.keys()].filter((one) => !this.#packed.has(one))
    if (oldest !== undefined && others.length + 1 >= keptPages) this.#wholes.delete(oldest)
    const made = this.#drawWhole(page).then((whole) => this.#pack(page, whole))
    this.#wholes.set(page, made)
    return made
  }

  /** The colors of the whole page. */
  async colors(page: number): Promise<Colors | undefined> {
    const whole = await this.whole(page)
    if (!whole || isPlain(whole)) return whole
    if (this.#colors?.page !== page)
      this.#colors = { page, whole: { ...whole, rgb: colorsOf(whole.rgb) } }
    return this.#colors.whole
  }

  #pack(page: number, whole: WholePage | undefined) {
    const rgb = this.#packedLeft && whole ? packed(colorsOf(whole.rgb)) : undefined
    if (!whole || !rgb) return whole
    const bytes =
      rgb.runs.length +
      96 *
        (whole.lines ?? []).reduce(
          (sum, { through, unknown }) => sum + through.size + (unknown?.size ?? 0),
          whole.obstacles?.length ?? 0,
        )
    if (bytes > this.#packedLeft) return whole
    this.#packedLeft -= bytes
    this.#packed.add(page)
    return { ...whole, rgb }
  }

  async #drawWhole(page: number): Promise<WholePage | undefined> {
    const { width: full } = await this.grid(page)
    const width = Math.min(full, mostWhole)
    const points = this.points(page)
    const height = Math.max(1, Math.ceil((points.height * width) / points.width - 1e-9))
    const { words } = await this.text(page)
    // The letters of a very dense page do not fit into memory at once. They do in two or four parts.
    const isDense = words.length > mostAtOnce
    const middle = isDense ? height >> 1 : height
    const halves = isDense ? 1 : 2
    const top = await this.#drawRows(page, width, 0, middle, halves)
    const rest = top && (await this.#drawRows(page, width, middle, height, halves))
    if (!rest) return
    const parts = [...top, ...rest]
    const [first] = parts
    let data = first?.data
    if (!data || parts.length > 1) {
      data = new Uint8Array(3 * width * height)
      let at = 0
      for (const part of parts) {
        data.set(part.data, at)
        at += part.data.length
      }
    }
    return {
      rgb: { data, width, height },
      obstacles: parts.flatMap((part) => part.obstacles),
      lines: parts.map((part) => part.lines),
      notes: parts.flatMap(({ notes }) => notes),
      scale: width / full,
    }
  }

  /**
   * Some rows of the whole page. Only a part that needs too much memory is cut in half, up to
   * `halves` times. Nothing when a part cannot be drawn.
   */
  async #drawRows(
    page: number,
    width: number,
    from: number,
    to: number,
    halves: number,
  ): Promise<
    | readonly {
        data: Uint8Array
        notes: readonly string[]
        obstacles: Obstacle[]
        lines: DrawnLines
      }[]
    | undefined
  > {
    const region = { x: 0, y: from, width, height: to - from }
    if (!region.height) return []
    try {
      const drawn = await this.draw(page, width, region, true)
      const rgb = await readRgb(drawn, { ...region, y: 0 }, this.#signal)
      const scale = width / (await this.grid(page)).width
      const { words } = await this.text(page)
      const marks = paintOrder.get(drawn.dataset) ?? []
      if (this.#share && !from && halves === 2 && stripDrawings.has(marks)) {
        this.#strips = { page, drawn, pieces: new Map(), left: 256 << 10 }
      }
      const lines = drawnLines(marks, words, { rgb, scale }, from)
      const hidden = obstacles(drawn.dataset, region)
      return [{ data: rgb.data, notes: textsOf(drawn), obstacles: hidden, lines }]
    } catch (error) {
      throwIfAborted(this.#signal)
      if (!isGone(error)) throw error
      // Damage and what is not supported stay in a smaller part.
      if (!halves || !isLimit(error)) return
    }
    const middle = (from + to) >> 1
    const top = await this.#drawRows(page, width, from, middle, halves - 1)
    const rest = top && (await this.#drawRows(page, width, middle, to, halves - 1))
    return rest && [...top, ...rest]
  }

  /** A part of the page at some width of the whole page. */
  async draw(page: number, width: number, region: CropOptions, exact = false): Promise<DrawnPage> {
    return (exact ? this.#plain : this.#shown).draw(page, { width, region })
  }

  /**
   * Keep the drawing commands of one simple page. At a different width check again that
   * every strip can use them. Only paint the strips, keeping up to 256 KiB for shared headings.
   */
  async strips(page: number, width: number, areas: readonly CropOptions[]) {
    if (this.#strips?.page !== page || width > mostWhole) return
    if (this.#strips.drawn.width !== width) {
      const points = this.points(page)
      if ((width * width * points.height) / points.width > 2_000_000) return
      this.#strips = undefined
      try {
        const drawn = await this.#plain.draw(page, { width })
        const marks = paintOrder.get(drawn.dataset)
        if (!marks || !stripDrawings.has(marks)) return
        this.#strips = { page, drawn, pieces: new Map(), left: 256 << 10 }
      } catch (error) {
        throwIfAborted(this.#signal)
        if (!isGone(error)) throw error
        return
      }
    }
    const saved = this.#strips
    const parts: Rgb[] = []
    for (const area of areas) {
      throwIfAborted(this.#signal)
      const key = keyOf(page, area)
      let part = saved.pieces.get(key)
      if (!part) {
        part = await readRgb(saved.drawn, area, this.#signal)
        const cost = part.data.length + 256
        if (cost <= saved.left) {
          saved.left -= cost
          saved.pieces.set(key, part)
        }
      }
      parts.push(part)
    }
    return parts
  }

  /**
   * Draw the parts of several citations of a page at once. `pixels` knows them then. If they cannot
   * be drawn together, each citation draws its own parts.
   */
  async prepare(page: number, parts: readonly CropOptions[], platform: FormatPlatform) {
    if ((await this.#wholes.get(page))?.scale === 1) return
    const usual = parts.filter(({ width, height }) => width * height <= mostPixels)
    const around = unionOf(usual)
    if (!around) return
    const { width } = await this.grid(page)
    try {
      const drawn = await this.draw(page, width, around, true)
      for (const part of usual) {
        const own = { ...part, x: part.x - around.x, y: part.y - around.y }
        const rgb = await readRgb(drawn, own, this.#signal)
        this.#seen.set(keyOf(page, part), seenIn(rgb, platform))
      }
    } catch (error) {
      throwIfAborted(this.#signal)
      if (!isGone(error)) throw error
    }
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
    const whole = this.#wholes.has(page) ? await this.colors(page) : undefined
    if (whole?.scale === 1)
      return parts.map((part) => {
        if (part.width * part.height > mostPixels) return seenIn(undefined, platform)
        const key = this.#share && keyOf(page, part)
        const old = key && this.#checks.get(key)
        if (old) return { empty: old.empty, check: old.check && { ...old.check } }
        const made = seenIn(cropped(whole.rgb, part), platform)
        if (key && this.#checks.size < 128) this.#checks.set(key, made)
        return made
      })
    const known = parts.flatMap((part) =>
      part.width * part.height > mostPixels
        ? seenIn(undefined, platform)
        : (this.#seen.get(keyOf(page, part)) ?? []),
    )
    if (known.length === parts.length) return known
    const around = unionOf(parts)
    // One drawing serves all parts, unless they lie far apart on a large scan.
    const together = around && around.width * around.height <= mostPixels
    const shared = together ? await this.#tryDraw(page, width, around) : undefined
    const result: SeenPixels[] = []
    for (const part of parts) {
      if (part.width * part.height > mostPixels || (together && !shared)) {
        result.push(seenIn(undefined, platform))
        continue
      }
      const drawn = shared ?? (await this.#tryDraw(page, width, part))
      const { x, y } = shared && around ? around : part
      const own = { x: part.x - x, y: part.y - y, width: part.width, height: part.height }
      result.push(seenIn(drawn && (await readRgb(drawn, own, signal)), platform))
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
    this.#strips = undefined
    this.#plain.close()
    this.#shown.close()
  }
}
