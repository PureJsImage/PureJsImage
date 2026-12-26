import { throwIfAborted } from '../abort.ts'
import type { Area } from '../engine/types.ts'
import { ImageError, invalidInput, limitExceeded, unsupportedOperation } from '../errors.ts'
import { pdfStart, recognizeInputFormat } from '../input-format.ts'
import type { FileOpener } from '../inspect/formats.ts'
import { inspectionLimits } from '../inspect/limits.ts'
import { pdfCounts, pdfHint } from '../inspect/pdf-hint.ts'
import type { InspectionLimits } from '../inspect/types.ts'
import { resolveLimits } from '../limits.ts'
import {
  normalizeScientificDatasetDescriptor,
  normalizeScientificPlaneReadRequest,
  type ScientificDataset,
} from '../scientific/dataset.ts'
import { oneTileShape } from '../scientific/plane-storage.ts'
import { arrayDocument, type ScientificOpenContext } from '../scientific/reader.ts'
import { searchView } from '../search-view.ts'
import { createImageSource, type ImageInput, readExactly, withSourceSession } from '../source.ts'
import { Turns } from '../turns.ts'
import { pageGrid } from '../view/page-grid.ts'
import { noInk, sameOnEachPage } from './pdf/colors.ts'
import { File } from './pdf/file.ts'
import { bounds, type Figure, type Page, type Picture, pageSize, readPages } from './pdf/pages.ts'
import { compose, decode, masked, plain, withOpacity } from './pdf/pixels.ts'
import { composeReduced, reduceRows } from './pdf/reduced.ts'
import { canReadMask, canReadRows, openRows } from './pdf/rows.ts'
import type { Strip } from './pdf/strips.ts'
import { bad, bound, name } from './pdf/syntax.ts'

export type { Page as PdfPage, Picture as PdfPicture }
export const pdfReaderDescriptor = {
  id: 'purejsimage/pdf',
  version: '1',
  format: 'PDF',
  extensions: ['pdf'],
  mediaTypes: ['application/pdf'],
  capabilities: { datasets: 'multiple' },
}
export interface PdfReport {
  pageCount: number
  pages: readonly Page[]
  /** Signed permission word of a protected PDF. */
  permissions?: number
  /** The table of objects was damaged. Check page and figure numbers. */
  rebuilt: boolean
  /** Figures that the list in `datasets` leaves out. */
  omittedDatasets: number
}
/** The pixels of a drawn page or of a scan that show a figure. */
function regionOf(fig: Figure, page: Page, grid: Pick<Area, 'width' | 'height'>) {
  const [left, top, right, bottom] = bounds(fig)
  if (left >= right || top >= bottom) return
  const across = grid.width / page.width,
    down = page.scan ? grid.height / page.height : across
  // The same rule as for a drawn page: each pixel that a picture touches by more than 1/16.
  const x = Math.min(grid.width - 1, Math.floor(left * across + 1 / 16)),
    y = Math.min(grid.height - 1, Math.floor(top * down + 1 / 16))
  return {
    x,
    y,
    width: Math.max(1, Math.min(grid.width, Math.ceil(right * across - 1 / 16)) - x),
    height: Math.max(1, Math.min(grid.height, Math.ceil(bottom * down - 1 / 16)) - y),
  }
}
function pictures(figures: readonly Figure[], pages: readonly Page[]) {
  let last: { page: Page; grid: Pick<Area, 'width' | 'height'> } | undefined
  return figures.map((fig) => {
    const page = pages[fig.page - 1] ?? bad()
    if (last?.page !== page) last = { page, grid: page.scan ? pageSize(page) : pageGrid(page) }
    return picture(fig, regionOf(fig, page, last.grid))
  })
}
function picture(fig: Figure, region: Picture['region']): Picture {
  const { page, width, height, bits, encoding, matrix, stencil } = fig
  return {
    page,
    ...(region && { region }),
    width,
    height,
    bits,
    encoding,
    matrix,
    stencil,
    ...(fig.mask ? { mask: fig.mask } : {}),
  }
}
function refuse(page: Page, hint: string): never {
  const { firstDataset: first, count } = page
  const choice = count
    ? `For a figure, set "dataset" to ${first}${count > 1 ? ` through ${first + count - 1}` : ''}.`
    : 'There are no figures on this page.'
  const reason =
    page.text && page.drawings
      ? 'has text and drawings'
      : page.text
        ? 'has text'
        : page.drawings
          ? 'has drawings'
          : 'is not a supported scan'
  throw unsupportedOperation(`Page ${page.page} ${reason}. ${choice} ${hint}`)
}
interface Cache {
  stream?: { owner: ScientificDataset; next: number; rows: Awaited<ReturnType<typeof openRows>> }
  /** The page, or the picture. A thousand figures can show the same picture. */
  owner?: Page | Figure['source']
  resources?: Figure['resources']
  level?: number
  top?: number
  strips?: Strip
  data?: Uint8Array
  /** The opacity of a figure with a mask, for the same pixels as `data`. */
  alpha?: Uint8Array | undefined
}
function dataset(
  cache: Cache,
  file: File,
  limits: Required<InspectionLimits>,
  layers: Figure[],
  page?: Page,
  search = false,
): ScientificDataset {
  const first = layers[0] ?? bad()
  const owner = page ?? first.source
  const mine = () => cache.owner === owner && cache.resources === first.resources
  const direct = !page || (layers.length === 1 && plain(page, first))
  const mask = !page && masked(first)
  const { width, height } = page ? pageSize(page) : first
  const upright = !page || (layers.length === 1 && plain(page, first, true))
  const byRow = upright && canReadRows(file, first)
  const bands =
    first.encoding === 'DCTDecode' &&
    !first.scanIssue &&
    !first.stencil &&
    upright &&
    canReadMask(file, first)
  const forward = bands || first.encoding === 'FlateDecode' || first.mask === 'FlateDecode'
  const rowStorage = oneTileShape(width, 1, forward)
  const storage = byRow
    ? {
        counts: rowStorage.counts,
        // A smaller size is made from all rows at once.
        plane: async (plane: Parameters<typeof rowStorage.plane>[0]) =>
          plane.resolutionLevel ? undefined : rowStorage.plane(plane),
      }
    : undefined
  const color = file.get(first.source.dict.get('ColorSpace'))
  const jpeg =
    direct &&
    (first.encoding === 'DCTDecode' ||
      (first.encoding === 'JPXDecode' &&
        (!color || name(color) === 'DeviceGray' || name(color) === 'DeviceRGB')))
  const axes = [
    { id: 'x', name: 'X', kind: 'space', length: width, coordinates: { type: 'index' } },
    { id: 'y', name: 'Y', kind: 'space', length: height, coordinates: { type: 'index' } },
  ] as const
  const descriptor = normalizeScientificDatasetDescriptor({
    schemaVersion: 1,
    axes,
    sampleType: 'uint8',
    components: [
      { id: 'r', name: 'Red', kind: 'red' },
      { id: 'g', name: 'Green', kind: 'green' },
      { id: 'b', name: 'Blue', kind: 'blue' },
      ...(mask ? [{ id: 'a', name: 'Alpha', kind: 'alpha' } as const] : []),
    ],
    ...(jpeg || page
      ? {
          levels: [1, 2, 4, 8]
            .filter((n) => n === 1 || Math.max(width, height) >= n)
            .map((n, level) => ({
              level,
              axisLengths: axes.map((a) => ({ axisId: a.id, length: Math.ceil(a.length / n) })),
            })),
        }
      : {}),
    capabilities: {
      regionReads: true,
      resolutionLevels: jpeg || !!page,
      planeReads: { kind: 'ordered-axis-pairs', pairs: [['x', 'y']] },
    },
  })

  return {
    descriptor,
    ...(bands
      ? {
          storage: {
            counts: rowStorage.counts,
            plane: async ({ resolutionLevel = 0 }) => ({
              tile: [Math.ceil(width / 2 ** resolutionLevel), 1] as const,
              forward: true,
            }),
          },
        }
      : storage && { storage }),
    async *readPlane(request) {
      const area = normalizeScientificPlaneReadRequest(descriptor, request)
      const { x, y, width: w, height: h, resolutionLevel: level, signal } = area
      throwIfAborted(signal)
      const scale = level === 0 ? 1 : level === 1 ? 2 : level === 2 ? 4 : 8
      const across = Math.ceil(width / scale),
        down = Math.ceil(height / scale)
      const crop = jpeg && !mask && scale === 1 && w * h < (across * down) / 8
      const samples = mask ? 4 : 3
      const { maxPixels, maxWorkingBytes, maxDecodedBytes } = limits
      const max = Math.min(maxPixels, maxWorkingBytes / samples, maxDecodedBytes / samples)
      const byRows = scale === 1 ? storage : undefined
      bound(width * height <= maxPixels && w * h * samples <= maxDecodedBytes)
      const saved = cache.stream
      delete cache.stream
      const resume = byRows && saved?.owner === this && w === across && y >= saved.next
      if (saved && !resume) await saved.rows.close()
      if (byRows) {
        const step = Math.min(128, Math.floor(Math.min(1 << 20, maxWorkingBytes) / (width * 8)))
        bound(step >= 1)
        delete cache.data
        delete cache.alpha
        if (cache.strips) await cache.strips.rows.return()
        delete cache.strips
        const turns = new Turns(signal)
        let rows = resume ? saved.rows : undefined
        try {
          if (!rows) {
            // Later calls continue the rows, and each call can have its own signal.
            rows = await openRows(file.forRead(undefined), first, !!page)
            if (forward) byRows.counts.starts++
          }
          if (forward) byRows.counts.tiles += y - (resume ? saved.next : 0)
          const format = { sampleType: 'uint8', channels: samples, planar: false } as const
          for (let top = y; top < y + h; top += step) {
            throwIfAborted(signal)
            if (turns.due) await turns.next()
            const count = Math.min(step, y + h - top)
            const data = await rows.read(x, top, w, count, signal)
            byRows.counts.tiles += count
            throwIfAborted(signal)
            yield { x, y: top, width: w, height: count, stride: w * samples, format, data }
          }
          throwIfAborted(signal)
          if (forward && w === across && y + h < down && !cache.stream) {
            cache.stream = { owner: this, next: y + h, rows }
            rows = undefined
          }
        } catch (e) {
          throwIfAborted(signal)
          if (e instanceof ImageError) throw e
          bad()
        } finally {
          await rows?.close()
        }
        return
      }
      if (bands) {
        delete cache.data
        delete cache.alpha
        try {
          yield* (await import('./pdf/strips.ts')).readStrips(
            cache,
            file,
            first,
            page,
            scale,
            area,
            samples,
            rowStorage.counts,
            signal,
          )
        } catch (e) {
          throwIfAborted(signal)
          if (e instanceof ImageError) throw e
          bad()
        }
        return
      }
      if (cache.strips) await cache.strips.rows.return()
      delete cache.strips
      bound((crop ? w * h : across * down) <= max)
      const top = cache.top ?? 0
      let data =
        mine() &&
        cache.level === level &&
        y >= top &&
        cache.data &&
        (y + h - top) * across * 3 <= cache.data.length
          ? cache.data
          : undefined
      let offset = (y - top) * across + x,
        stride = across * 3
      if (!data) {
        delete cache.data
        delete cache.alpha
        // Image programs visit adjacent tiles from left to right. Read one
        // strip of JPEG 2000 tiles at a time.
        const strip = crop && x === 0 && w >= 128 && across * h <= Math.min(max, (4 << 20) / 3)
        const region = strip ? { x, y, width: across, height: h } : crop ? area : undefined
        const own = file.forRead(signal)
        try {
          if (mask) {
            const { pixels, alpha } = await withOpacity(own, first, scale)
            data = pixels
            cache.alpha = alpha
          } else
            data =
              direct && (jpeg || scale === 1)
                ? (await decode(own, first, false, scale, region)).pixels
                : scale === 1
                  ? await compose(own, page ?? bad(), layers)
                  : storage && (first.bits > 1 || masked(first))
                    ? await reduceRows(
                        await openRows(own, first, true),
                        first,
                        scale,
                        own.workingBytes,
                        signal,
                      )
                    : await composeReduced(
                        own,
                        page ?? bad(),
                        layers,
                        scale,
                        maxWorkingBytes,
                        search,
                      )
        } catch (e) {
          throwIfAborted(signal)
          if (e instanceof ImageError) throw e
          bad()
        }
        offset = crop ? 0 : y * across + x
        if (crop && !strip) {
          stride = w * 3
        } else {
          cache.top = crop ? y : 0
          cache.owner = owner
          cache.resources = first.resources
          cache.level = level
          cache.data = data
        }
      }
      throwIfAborted(signal)
      const { alpha } = cache
      if (mask && alpha) {
        const part = new Uint8Array(w * h * 4)
        for (let row = 0, to = 0; row < h; row++)
          for (let i = offset + row * across, end = i + w; i < end; i++) {
            part[to++] = data[i * 3] ?? 0
            part[to++] = data[i * 3 + 1] ?? 0
            part[to++] = data[i * 3 + 2] ?? 0
            part[to++] = alpha[i] ?? 0
          }
        const format = { sampleType: 'uint8', channels: 4, planar: false } as const
        yield { x, y, width: w, height: h, stride: w * 4, format, data: part }
        return
      }
      yield {
        x,
        y,
        width: w,
        height: h,
        stride,
        format: { sampleType: 'uint8', channels: 3, planar: false },
        data: data.subarray(offset * 3, offset * 3 + stride * (h - 1) + w * 3),
      }
    },
  }
}

export async function readPdf(context: ScientificOpenContext, limits: Required<InspectionLimits>) {
  const source = context.primary.source
  if (source.size > limits.maxInputBytes || source.size > 256 << 20)
    throw limitExceeded('Split the PDF into smaller files.')
  const { signal } = context
  throwIfAborted(signal)
  const file = new File(await readExactly(source, 0, source.size, context), signal)
  file.maxPixels = limits.maxPixels
  file.workingBytes = Math.min(file.workingBytes, limits.maxWorkingBytes)
  throwIfAborted(signal)
  try {
    const { pages, figures } = await readPages(file, await file.open())
    const cache: Cache = {}
    const document = await arrayDocument(
      context,
      pdfReaderDescriptor,
      figures.map((fig) => ({
        id: String(fig.index),
        name: `Figure ${fig.index}`,
        dataset: dataset(cache, file, limits, [fig]),
      })),
    )
    const report: PdfReport = {
      pageCount: pages.length,
      pages: pages.map((p) => ({ ...p })),
      rebuilt: file.rebuilt || file.repaired,
      omittedDatasets: 0,
      ...(file.security ? { permissions: file.security.permissions } : {}),
    }
    const hint = (page: number) =>
      pdfHint(pages[page - 1] ?? { page, width: 612, height: 792 }, context.primary.name)
    let repeated: Map<number, number> | undefined
    const pdf = {
      report,
      pictures: pictures(figures, pages),
      /** A figure that is all of its scanned page, or a layer under or over all of it. */
      fillsPage(index: number) {
        const fig = figures[index]
        const page = fig && pages[fig.page - 1]
        if (!fig || !page?.scan) return false
        const [x, y, right, top] = bounds(fig)
        const [a, b, c, d] = fig.matrix
        const seen = Math.max(0, right - x) * Math.max(0, top - y)
        return seen > 0.9 * Math.max(page.width * page.height, Math.abs(a * d - b * c))
      },
      /** The first figure that shows the same picture as this one, when several figures do. */
      firstOf(index: number) {
        if (!repeated) {
          repeated = new Map()
          const first = new Map<unknown, Map<unknown, number>>()
          for (const { source, resources, index } of figures) {
            const all = first.get(source) ?? new Map<unknown, number>()
            first.set(source, all)
            const key = sameOnEachPage(file, source.dict.get('ColorSpace')) ? '' : resources
            const known = all.get(key)
            if (known === undefined) all.set(key, index)
            else repeated.set(index, known).set(known, known)
          }
        }
        return repeated.get(index)
      },
      select(options: { page?: number; dataset?: number }) {
        const { page, dataset: index } = options
        if (index !== undefined) {
          if (page !== undefined) throw invalidInput('Choose either "page" or "dataset".')
          if (!Number.isSafeInteger(index) || !figures[index])
            throw invalidInput(
              `This PDF has ${figures.length === 1 ? '1 figure' : `${figures.length} figures`}. Use an index listed by inspect.`,
            )
          return document.openDataset(String(index))
        }
        const number = page ?? (pages.length === 1 ? 1 : undefined)
        if (number === undefined && !figures.length)
          throw unsupportedOperation(`${pdfCounts(pages.length, 0)} ${hint(1)}`)
        if (number === undefined) {
          const scan = pages.some((p) => p.scan) ? 'a scan with "page" starting at 1 or ' : ''
          const other = pages.find((p) => !p.scan)
          throw new ImageError(
            'CHOOSE_DATASET',
            `${pdfCounts(pages.length, figures.length)} Choose ${scan}a figure with "dataset" starting at 0.${other ? ` ${hint(other.page)}` : ''}`,
          )
        }
        const selected = pages[number - 1]
        if (!Number.isSafeInteger(number) || !selected)
          throw invalidInput(`Set "page" to a number from 1 through ${pages.length}.`)
        if (selected.unsupported === 'complex')
          throw limitExceeded(
            `Page ${number} is too large or has too many drawings. ${hint(number)}`,
          )
        if (selected.unsupported === 'damaged')
          throw invalidInput(`Page ${number} is damaged. ${hint(number)}`)
        if (selected.text || selected.drawings) refuse(selected, hint(number))
        let layers = figures
          .slice(selected.firstDataset, selected.firstDataset + selected.count)
          .filter((f) => {
            const [x, y, r, b] = bounds(f)
            return x < r && y < b
          })
        if (!selected.scan) {
          const issue = layers.find((fig) => fig.scanIssue)?.scanIssue
          if (issue) throw unsupportedOperation(issue)
          refuse(selected, hint(number))
        }
        if (layers.length > 1) {
          const visible = layers.filter(
            (f) => !noInk(file, f.resources, f.source.dict.get('ColorSpace')),
          )
          if (visible.length) layers = visible
        }
        const search = searchView in options
        return Promise.resolve(dataset(search ? {} : cache, file, limits, layers, selected, search))
      },
    }
    throwIfAborted(signal)
    return { kind: 'native' as const, document, pdf }
  } catch (e) {
    throwIfAborted(signal)
    if (e instanceof ImageError) throw e
    bad()
  }
}

/** For the `readers` of the functions in `purejsimage/tools`. */
export const pdfReader = Object.freeze({
  descriptor: pdfReaderDescriptor,
  recognizes: (header: Uint8Array) =>
    recognizeInputFormat(header)?.name === 'PDF' || pdfStart(header) > 0,
  async openFile(context, state) {
    const opened = await readPdf(context, state.limits)
    if (opened.pdf.report.rebuilt)
      state.note = 'The reader rebuilt damaged PDF tables. Check the page and figure numbers.'
    return opened
  },
} satisfies FileOpener)

export type PdfSelection = Awaited<ReturnType<typeof readPdf>>['pdf']
/** Read from bytes, a Blob, or an ImageSource. Page numbers start at one. */
export async function openPdf(input: ImageInput, limits?: InspectionLimits) {
  const resolved = inspectionLimits(limits)
  const source = await createImageSource(input, resolveLimits())
  const opened = await withSourceSession(source, () => {
    if (limits?.maxMetadataBytes !== undefined && source.size > resolved.maxMetadataBytes)
      throw limitExceeded(
        'The PDF reader needs the entire file. Raise maxMetadataBytes or split the PDF.',
      )
    return readPdf({ primary: { id: 'primary', source } }, resolved)
  })
  return opened.pdf
}
