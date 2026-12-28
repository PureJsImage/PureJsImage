import { combineAbortSignals, throwIfAborted } from '../abort.ts'
import { enableCompression } from '../compression/portable.ts'
import { ImageError, invalidInput, limitExceeded } from '../errors.ts'
import { checkHost } from '../host-globals.ts'
import { inspectionLimits } from '../inspect/limits.ts'
import type { InspectionLimits } from '../inspect/types.ts'
import { resolveLimits } from '../limits.ts'
import { File } from '../readers/pdf/file.ts'
import { Kept } from '../readers/pdf/kept.ts'
import { multiply, visitPages } from '../readers/pdf/pages.ts'
import type { Area } from '../readers/pdf/pixels.ts'
import { type Budget, bad, bound, type Dict, dict } from '../readers/pdf/syntax.ts'
import {
  createImageSource,
  type ImageInput,
  type ImageSource,
  readExactly,
  withSourceSession,
} from '../source.ts'
import { bands } from './bands.ts'
import type { PageFontOptions } from './font.ts'
import { openedBytes } from './opened.ts'
import type { WordOptions } from './page-reader.ts'
import { paintOrder } from './paint-order.ts'
import { Room, tooManySteps } from './path.ts'
import { type Leaf, program } from './program.ts'
import { numeric } from './state.ts'
import { opened } from './stored.ts'

enableCompression()

export type { DrawnPage } from '../picture.ts'

export type PdfPages = Awaited<ReturnType<typeof openPdfPages>>
export type * from './page-reader.ts'

export interface OpenOptions extends PageFontOptions, WordOptions {
  limits?: InspectionLimits
}
export interface DrawOptions {
  width?: number
  height?: number
  scale?: number
  background?: readonly [number, number, number]
  region?: Area
  signal?: AbortSignal
  limits?: InspectionLimits
}

function recover(error: unknown, signal?: AbortSignal, room?: Room, budget?: Budget): never {
  throwIfAborted(signal)
  checkHost(error)
  // Many places charge the budget of the file. Say which limit it was in one place.
  if (room && budget && error instanceof ImageError && error.code === 'LIMIT_EXCEEDED')
    if (Math.min(budget.tokens, budget.bytes, room.lines) < 0) tooManySteps(room.steps, false)
  if (error instanceof ImageError) throw error
  return bad()
}

// Capture the source only for the read. The methods of a closed PDF can live much longer.
function readPdf(source: ImageSource, options: OpenOptions) {
  return withSourceSession(source, () => readExactly(source, 0, source.size, options))
}

/**
 * `kept` is for callers that read and draw a page several times: the memory for decoded pictures
 * between drawings, and the same again for long commands.
 */
export async function openPdfPages(input: ImageInput, options: OpenOptions = {}, kept = 0) {
  const limits = inspectionLimits(options.limits)
  const source = await createImageSource(
    input,
    resolveLimits({ maxInputBytes: limits.maxInputBytes }),
    options,
  )
  const pages: { page: number; width: number; height: number; rotation: number }[] = []
  const leaves: Leaf[] = []
  let file: File | undefined, root: Dict | undefined
  try {
    if (
      source.size >
      Math.min(256 << 20, limits.maxInputBytes, options.limits?.maxMetadataBytes ?? Infinity)
    )
      throw limitExceeded('Split the PDF or raise the PDF input byte limit.')
    file = new File(await readPdf(source, options), options.signal)
    const pdf = file
    if (kept) pdf.kept = { pictures: new Kept(kept), commands: new Kept(kept) }
    root = await pdf.open()
    await visitPages(pdf, root, async (node, attrs, matrix, w, h, rotation) => {
      throwIfAborted(options.signal)
      const unit = numeric(pdf.get(node.get('UserUnit')) ?? 1)
      bound(unit > 0 && unit <= 75000)
      pages.push({ page: pages.length + 1, width: w * unit, height: h * unit, rotation })
      leaves.push({
        node,
        res: dict(attrs.get('Resources') ?? new Map()),
        matrix: multiply([unit, 0, 0, unit, 0, 0], matrix),
        size: [w * unit, h * unit],
      })
    })
  } catch (e) {
    recover(e, options.signal)
  }
  function viewport(number: number, draw: DrawOptions) {
    if (!file || !root) throw invalidInput('Open the PDF again before reading another page.')
    const page = pages[number - 1],
      leaf = leaves[number - 1]
    if (!Number.isSafeInteger(number) || !page || !leaf)
      throw invalidInput(`Choose a PDF page from 1 through ${pages.length}.`)
    const signal = combineAbortSignals(options.signal, draw.signal)
    throwIfAborted(signal)
    const { width: w, height: h, background = [255, 255, 255] } = draw
    if (
      [w, h, draw.scale].filter((x) => x !== undefined).length > 1 ||
      [w, h].some((x) => x !== undefined && (!Number.isSafeInteger(x) || x <= 0))
    )
      throw invalidInput('Choose one positive width, height or scale. Use whole pixels.')
    const scale =
      w !== undefined ? w / page.width : h !== undefined ? h / page.height : (draw.scale ?? 1)
    if (!Number.isFinite(scale) || scale <= 0) throw invalidInput('Choose a positive PDF scale.')
    const width = w ?? Math.ceil(page.width * scale - 1e-9),
      height = h ?? Math.ceil(page.height * scale - 1e-9)
    const max = inspectionLimits({ ...options.limits, ...draw.limits })
    const region = draw.region ?? { x: 0, y: 0, width, height }
    if (
      ![region.x, region.y, region.width, region.height].every(Number.isSafeInteger) ||
      region.x < 0 ||
      region.y < 0 ||
      region.width < 1 ||
      region.height < 1 ||
      region.x + region.width > width ||
      region.y + region.height > height
    )
      throw invalidInput('Choose a region in whole pixels inside the drawn PDF page.')
    if (
      width > 1e7 ||
      height > 1e7 ||
      region.width > 100000 ||
      region.height > 100000 ||
      region.width * region.height > Math.min(max.maxPixels, max.maxDecodedBytes / 3)
    )
      throw limitExceeded('Use a smaller PDF scale or draw a smaller region.')
    if (
      !Array.isArray(background) ||
      background.length !== 3 ||
      background.some((x) => !Number.isInteger(x) || x < 0 || x > 255)
    )
      throw invalidInput('Give the background as three RGB bytes.')
    // The default is lower than that of the inspector. A small server can draw most pages.
    const memory = draw.limits?.maxWorkingBytes ?? options.limits?.maxWorkingBytes
    const room = new Room(max.maxPageSteps, memory)
    const matrix = multiply([scale, 0, 0, scale, 0, 0], leaf.matrix)
    const size = [leaf.size[0] * scale, leaf.size[1] * scale] as const
    return {
      file: file.forRead(signal),
      root,
      leaf: { ...leaf, matrix, size },
      region: { ...region },
      room,
      settings: { ...options, ...(signal && { signal }) },
      signal,
      background,
    }
  }
  const paper = {
    pages: pages.map((p) => ({ ...p })),
    close() {
      file = undefined
      root = undefined
      leaves.length = 0
      // Release supplied fonts, the word reader and its cache of page text.
      options = {}
      reader = paper
      openedBytes.delete(answer)
    },
    async text(number: number, options: Omit<DrawOptions, 'background'> = {}) {
      const view = viewport(number, options)
      const { readText } = await import('./text.ts')
      try {
        return await readText(view, (more) => paper.draw(number, { ...options, ...more }))
      } catch (e) {
        return recover(e, view.signal, view.room, view.file.budget)
      }
    },
    async draw(number: number, draw: DrawOptions = {}) {
      const { file, root, leaf, region, room, settings, signal, background } = viewport(
        number,
        draw,
      )
      try {
        const { marks, notes } = await program(file, root, leaf, region, room, settings)
        throwIfAborted(signal)
        const color = (background[0] << 16) | (background[1] << 8) | background[2]
        const dataset = await bands(marks, { ...region }, color, room, signal)
        paintOrder.set(dataset, marks)
        return {
          width: region.width,
          height: region.height,
          dataset,
          notes,
        }
      } catch (e) {
        return recover(e, signal, room, file.budget)
      }
    },
  }
  let reader =
    options.words || options.hiddenWords
      ? (await import('./picture-words.ts')).withWords(paper, options)
      : paper
  const answer: typeof paper =
    reader === paper ? paper : { ...paper, text: (page, draw) => reader.text(page, draw) }
  opened.set(answer, () => file && root && { file, root, leaves })
  if (file) openedBytes.set(answer, file.bytes)
  return answer
}

export type { Doubt } from './doubts.ts'
export type { TextFailure, TextOptions, TextPage, TextResult } from './read-many.ts'
export type TextInputs = Iterable<globalThis.File | import('../inspect/types.ts').NamedInput>

/** Read browser files in order. Each answer holds one page or one error. */
export async function* readText(
  files: TextInputs,
  options: import('./read-many.ts').TextOptions = {},
) {
  const { readMany, browserFiles } = await import('./read-many.ts')
  yield* readMany(browserFiles(files), options, {
    short: Array.isArray(files) && files.length === 1,
  })
}
