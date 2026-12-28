import { throwIfAborted } from '../abort.ts'
import type { Area } from '../engine/types.ts'
import { ImageError, invalidInput, limitExceeded } from '../errors.ts'
import { sourceFor } from '../inspect/source.ts'
import { type OpenOptions, openPdfPages, type PdfPages } from '../pdf-pages/index.ts'
import type { Gray } from '../pdf-pages/marks.ts'
import { shrink } from '../pdf-pages/shrink.ts'
import { type ImageSource, readExactly } from '../source.ts'
import { pageHeight } from '../view/page-grid.ts'
import { bottomOf, middleX, middleY, rightOf } from './boxes.ts'
import type { Strip } from './check-places.ts'
import { outward } from './page.ts'
import { type Grid, unionOf } from './paper.ts'
import { otherFile } from './pdf/only.ts'
import { type Rgb, readRgb } from './pixels.ts'
import { turnedBack, turnPixels, upright, uprightSize } from './turn.ts'

export const across = 750,
  down = 80
const wide = across - 16,
  high = down - 30
const clamp = (x: number, low: number, top: number) => Math.max(low, Math.min(top, x))

/** Work in upright coordinates. Put the line in the middle if the marks still fit. */
function windowOf(strip: Strip) {
  const { bounds, line, marks, size, turn, letters: h } = strip
  const grid = uprightSize(size, turn)
  for (const m of marks)
    if (
      ![m.x, m.y, m.width, m.height].every(Number.isFinite) ||
      m.x < 0 ||
      m.y < 0 ||
      m.width <= 0 ||
      m.height <= 0 ||
      rightOf(m) > grid.width ||
      bottomOf(m) > grid.height
    )
      throw invalidInput('Use the original word boxes inside the page.')
  const scale = Math.min(
    32,
    // On large pages a rounded box can lose most of a pixel.
    18.5 / (h + 0.5),
    (high - 6) / line.height,
    (wide - 20) / bounds.width,
    (high - 16) / bounds.height,
  )
  const width = wide / scale,
    height = high / scale
  const x = clamp(
    middleX(line) - width / 2,
    rightOf(bounds) + 8 / scale - width,
    bounds.x - 8 / scale,
  )
  const y = clamp(
    middleY(line) - height / 2,
    bottomOf(bounds) + 7 / scale - height,
    bounds.y - 7 / scale,
  )
  return {
    strip,
    scale,
    x: clamp(x, Math.min(0, grid.width - width), Math.max(0, grid.width - width)),
    y,
    width,
    height,
  }
}
type Window = ReturnType<typeof windowOf>

function regionOf(view: Window, page: Grid) {
  const { size, turn } = view.strip
  const box = turnedBack(view, size, turn)
  const scale = page.width / size.width
  return outward(
    { x: box.x * scale, y: box.y * scale, width: box.width * scale, height: box.height * scale },
    page,
  )
}

export interface Crop extends Rgb {
  readonly frames: Area[]
}

/** The page can have several type sizes. Sample just this strip at its own size. */
function crop(view: Window, page: Grid, region: Area, rgb: Rgb): Crop {
  const { scale, strip } = view
  const { turn, size, marks } = strip
  const corner = upright(region, page, turn)
  const ratio = page.width / size.width
  const extra = page.height - size.height * ratio
  const left = corner.x + (turn === 90 ? -extra : 0)
  const top = corner.y + (turn === 180 ? -extra : 0)
  const src = turnPixels(rgb, turn)
  // Average the covered pixels. Taking one sample can erase a thin strike.
  const step = ratio / scale
  const startX = view.x * ratio - left,
    startY = view.y * ratio - top
  const { pixels: data } = shrink(
    { ...src, pixels: src.data, alpha: undefined },
    { count: wide, start: startX, step },
    { count: high, start: startY, step },
  )
  // A line at the paper edge needs white space beyond the last pixel.
  const inside = outward(
    { x: -startX / step, y: -startY / step, width: src.width / step, height: src.height / step },
    { width: wide, height: high },
  )
  data.fill(255, 0, 3 * wide * inside.y)
  data.fill(255, 3 * wide * bottomOf(inside))
  for (let y = inside.y; y < bottomOf(inside); y++) {
    const at = y * wide
    data.fill(255, 3 * at, 3 * (at + inside.x))
    data.fill(255, 3 * (at + rightOf(inside)), 3 * (at + wide))
  }
  const frames = marks.map((m) =>
    outward(
      {
        x: (m.x - view.x) * scale - 6,
        y: (m.y - view.y) * scale - 6,
        width: m.width * scale + 12,
        height: m.height * scale + 12,
      },
      { width: wide, height: high },
    ),
  )
  return { width: wide, height: high, data, frames }
}

function fromGray(gray: Gray, region: Area): Rgb {
  const { x, y, width, height } = region
  const data = new Uint8Array(3 * width * height)
  for (let row = 0, i = 0; row < height; row++)
    for (let j = 0, at = (row + y) * gray.width + x; j < width; j++, i += 3)
      data[i] = data[i + 1] = data[i + 2] = Number(gray.data[at + j])
  return { width, height, data }
}

async function drawPage(pdf: PdfPages, number: number, views: Window[], signal?: AbortSignal) {
  const points = pdf.pages[number - 1]
  if (!points) throw invalidInput('Choose a page inside this file.')
  if (
    views.some(({ strip: { size } }) => Math.abs(pageHeight(points, size.width) - size.height) > 1)
  )
    throw invalidInput('The page size changed. Read the same file again.')
  const wanted = Math.max(...views.map((v) => v.scale * v.strip.size.width))
  // A very large cell beside small print must not cause a page-sized allocation.
  const width = Math.ceil(Math.min(wanted, ...views.map((v) => v.strip.size.width * v.scale * 6)))
  const page = { width, height: pageHeight(points, width) }
  const region = unionOf(views.map((v) => regionOf(v, page)))
  if (!region) throw invalidInput('Choose a place on the page.')
  const drawn = await pdf.draw(number, { width, region, ...(signal && { signal }) })
  return {
    page,
    notes: drawn.notes.map((n) => n.kind),
    read: (box: Area) =>
      readRgb(drawn, { ...box, x: box.x - region.x, y: box.y - region.y }, signal),
  }
}

export type Pictures = typeof import('../pdf-pages/text-picture.ts').grayPages

/** One display list per page. Only the strips are read as pixels, even on a very wide page. */
export async function cropsOf(strips: Strip[], options: OpenOptions, picturesOf?: Pictures) {
  const { signal } = options
  const crops = new Map<Strip, Crop>()
  const notes = new Set<string>()
  const warn = (name: string, e: unknown) => {
    throwIfAborted(signal)
    if (notes.size < 6)
      notes.add(
        name +
          ' ' +
          (e instanceof ImageError ? e.message : 'Could not draw the crop. Check the original.'),
      )
  }
  for (const [file, parts] of Map.groupBy(strips, (s) => s.file)) {
    let source: ImageSource
    let isPdf: boolean
    try {
      source = await sourceFor(await file.open(), signal)
      const head = await readExactly(source, 0, Math.min(1024, source.size), options)
      isPdf = String.fromCharCode(...head).includes('%PDF-')
    } catch (e) {
      warn(file.name, e)
      continue
    }
    if (!isPdf && !picturesOf) throw otherFile()
    let pdf: PdfPages | undefined
    try {
      if (isPdf)
        pdf = await openPdfPages(source, {
          ...(signal && { signal }),
          ...(options.fonts && { fonts: options.fonts }),
          ...(options.limits && { limits: options.limits }),
        })
      const pictures = pdf ? undefined : await picturesOf?.(source, options)
      for (const [number, lines] of Map.groupBy(parts, (s) => s.page)) {
        throwIfAborted(signal)
        const name = `${file.name} p. ${number}`
        try {
          const views = lines.map(windowOf)
          const drawing = pdf && (await drawPage(pdf, number, views, signal))
          const gray = await pictures?.gray(number)
          const page = drawing?.page ?? gray
          if (
            gray &&
            views.some(
              ({ strip: { size } }) => size.width !== gray.width || size.height !== gray.height,
            )
          )
            throw invalidInput('The picture size changed. Read the same file again.')
          if (!page) throw invalidInput('Choose a readable page.')
          // A replaced font keeps the words, so it does not matter here.
          for (const note of drawing?.notes ?? [])
            if (notes.size < 6 && !note.includes(' drawn with ')) notes.add(`${name} ${note}.`)
          for (const view of views) {
            const region = regionOf(view, page)
            if (region.width * region.height > 2e6) throw limitExceeded('Choose a smaller region.')
            const rgb = gray ? fromGray(gray, region) : await drawing?.read(region)
            if (rgb) crops.set(view.strip, crop(view, page, region, rgb))
          }
        } catch (e) {
          warn(name, e)
        }
      }
    } catch (e) {
      warn(file.name, e)
    } finally {
      pdf?.close()
    }
  }
  return { crops, notes: [...notes] }
}
