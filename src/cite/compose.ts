import type { Area } from '../engine/types.ts'
import type { Piece } from '../view/arrange.ts'
import { fits, type ModelSize } from '../view/model-sizes.ts'
import type { Grid } from './paper.ts'
import { type Turn, turnedBack, upright, uprightSize } from './turn.ts'
import type { CitedRegion, CitedRole } from './types.ts'

/**
 * Sizes of letter boxes in pixels of the picture. A box is about a tenth higher than the font size.
 * Models misread codes and numbers in fonts below 10 pixels, and 16 pixels leave some room.
 */
const least = 11
const wanted = 17.5
/** Without words nothing says how small the details are. The grid of a page is about 110 dpi. */
const unknownScale = 1.5
const mostScale = 8
/** Pixels of the picture between two parts. */
export const gap = 5
/** Pixels of the grid around a part, so that letters do not touch the edge. */
const margin = 3

/** One strip of the page in upright pixels of the grid. */
interface Band {
  readonly y: number
  readonly height: number
  /** The rows of the parts themselves, without a margin. */
  readonly inner: { readonly top: number; readonly bottom: number }
  /** Columns that are shown next to each other. All aligned bands have the same ones. */
  readonly spans: readonly Span[]
  readonly roles: readonly CitedRole[]
}
interface Span {
  readonly from: number
  readonly to: number
}

export interface DrawnPiece extends Piece {
  /** The rectangle to draw, in pixels of a page that is `Composition.across` wide. */
  readonly draw: Area
}

export interface Composition {
  readonly width: number
  readonly height: number
  /** Width of the whole page at the scale of the picture. */
  readonly across: number
  /** `area` counts in upright pixels of the grid. */
  readonly pieces: readonly DrawnPiece[]
  readonly roles: readonly CitedRole[]
  /** Set when even the place alone gets smaller letters than wanted. */
  readonly small: boolean
  /** Set when columns between the label and the value were left out. */
  readonly narrow: boolean
}

export interface Page extends Grid {
  /** Height of the page over its width, before it is rounded to pixels. */
  readonly ratio: number
}

const heightAt = ({ ratio }: Page, across: number) => Math.max(1, Math.ceil(across * ratio - 1e-9))

/**
 * End a band between two lines of text, so that no half letters show at its edge. Boxes of words are
 * a little higher than their letters, so the boxes of close lines overlap.
 */
function trimmed(band: Band, words: readonly Area[]): Band {
  const { inner, spans } = band
  let [top, bottom] = [band.y, band.y + band.height]
  for (const { x, y, width, height } of words) {
    if (!spans.some(({ from, to }) => x < to && x + width > from)) continue
    const most = 0.4 * Math.min(height, inner.bottom - inner.top)
    const [above, below] = [inner.top - y - height, y - inner.bottom]
    if (below > -most && y < bottom) bottom = Math.min(bottom, inner.bottom + below / 2)
    if (above > -most && y + height > top) top = Math.max(top, inner.top - above / 2)
  }
  top = Math.ceil(top - 1e-6)
  return { ...band, y: top, height: Math.max(1, Math.floor(bottom + 1e-6) - top) }
}

/** Bands that nearly touch become one, so that the lines of a table stay whole. */
function joined(bands: readonly Band[]): Band[] {
  const result: Band[] = []
  for (const band of [...bands].sort((a, b) => a.y - b.y)) {
    const last = result.at(-1)
    const same =
      last?.spans.length === band.spans.length &&
      last.spans.every(
        ({ from, to }, i) => from === band.spans[i]?.from && to === band.spans[i]?.to,
      )
    if (last && same && band.y - last.y - last.height <= 2 * margin) {
      const height = Math.max(last.y + last.height, band.y + band.height) - last.y
      const inner = {
        top: Math.min(last.inner.top, band.inner.top),
        bottom: Math.max(last.inner.bottom, band.inner.bottom),
      }
      result[result.length - 1] = { ...last, height, inner, roles: [...last.roles, ...band.roles] }
    } else result.push(band)
  }
  return result
}

function bandOf({ role, y, height }: CitedRegion, spans: readonly Span[], size: Grid): Band {
  const top = Math.max(0, y - margin)
  return {
    y: top,
    height: Math.min(size.height, y + height + margin) - top,
    inner: { top: y, bottom: y + height },
    spans,
    roles: [role],
  }
}

function spanOf(regions: readonly Area[], size: Grid): Span {
  let [from, to] = [Number.POSITIVE_INFINITY, 0]
  for (const { x, width } of regions) {
    from = Math.min(from, x)
    to = Math.max(to, x + width)
  }
  return { from: Math.max(0, from - margin), to: Math.min(size.width, to + margin) }
}

/** What to show, from all parts to the place alone. */
function* choices(regions: readonly CitedRegion[], size: Grid) {
  const places = regions.filter(({ role }) => role === 'place')
  const others = regions.filter(({ role }) => role !== 'place')
  const [place] = places
  if (!place) return
  const every = (...roles: readonly CitedRole[]) =>
    others.filter(({ role }) => roles.includes(role))
  const row = every('row', 'label')
  const heads = every('heading')
  const whole = [spanOf(regions, size)]
  if (others.length)
    yield { bands: regions.map((part) => bandOf(part, whole, size)), narrow: false }
  const value = spanOf([...places, ...heads.filter((head) => overlaps(head, place))], size)
  const label = every('label')
  const name = label.length ? spanOf(label, size) : undefined
  // The label and the value next to each other, without the columns between them.
  const near = name && name.to + 24 >= value.from && name.from <= value.to + 24
  const spans = !name
    ? [value]
    : near
      ? [{ from: Math.min(name.from, value.from), to: Math.max(name.to, value.to) }]
      : name.from < value.from
        ? [name, value]
        : [value, name]
  const middle = [...places, ...label].map((part) => bandOf(part, spans, size))
  const free = (part: CitedRegion) => bandOf(part, [spanOf([part], size)], size)
  const narrowed = row.some(
    ({ width }) => width > spans.reduce((all, { from, to }) => all + to - from, 0),
  )
  const headBands = heads.map((part) => bandOf(part, spans, size))
  const titles = every('title')
  if (name) {
    yield {
      bands: [...every('title', 'context').map(free), ...headBands, ...middle],
      narrow: narrowed,
    }
    if (titles.length)
      yield { bands: [...every('context').map(free), ...headBands, ...middle], narrow: narrowed }
  }
  if (heads.length) yield { bands: [...headBands, ...middle], narrow: narrowed }
  if (label.length) yield { bands: middle, narrow: narrowed }
  const own = [spanOf(places, size)]
  yield { bands: places.map((part) => bandOf(part, own, size)), narrow: narrowed }
}
const overlaps = (a: Area, b: Area) => a.x < b.x + b.width && b.x < a.x + a.width

/** Where everything goes at one scale. */
function laidOut(bands: readonly Band[], page: Page, turn: Turn, across: number) {
  const scale = across / page.width
  const drawn = { width: across, height: heightAt(page, across) }
  const pieces: DrawnPiece[] = []
  let width = 0
  let y = 0
  for (const band of bands) {
    let x = 0
    let height = 0
    for (const { from, to } of band.spans) {
      const area = { x: from, y: band.y, width: to - from, height: band.height }
      const flat = turnedBack(area, page, turn)
      const left = Math.min(drawn.width - 1, Math.floor(flat.x * scale))
      const top = Math.min(drawn.height - 1, Math.floor(flat.y * scale))
      const draw = {
        x: left,
        y: top,
        width: Math.max(1, Math.min(drawn.width, Math.ceil((flat.x + flat.width) * scale)) - left),
        height: Math.max(
          1,
          Math.min(drawn.height, Math.ceil((flat.y + flat.height) * scale)) - top,
        ),
      }
      const size = uprightSize(draw, turn)
      pieces.push({ area, draw, at: { x, y, ...size } })
      x += size.width + gap
      height = Math.max(height, size.height)
    }
    width = Math.max(width, x - gap)
    y += height + gap
  }
  return { pieces, width, height: y - gap }
}

/**
 * Choose the parts and the scale. All parts are drawn from the page at one scale, below each other,
 * and the columns stay aligned. What does not fit in readable letters goes in a fixed order: other
 * columns, the title, the context, the headings and the label.
 */
export function compose(
  regions: readonly CitedRegion[],
  page: Page,
  size: ModelSize,
  {
    turn,
    letters,
    words,
    most = Infinity,
  }: {
    readonly turn: Turn
    readonly letters: number | undefined
    /** The words of the page on its grid. */
    readonly words: readonly Area[]
    /** The largest width of the whole page that can be drawn. */
    readonly most?: number
  },
): Composition {
  const flat = uprightSize(page, turn)
  const others = words.map((word) => upright(word, page, turn))
  const parts = regions.map((part) => ({ ...part, ...upright(part, page, turn) }))
  const alone = parts.every(({ role }) => role === 'place')
  const target = Math.min(
    mostScale,
    letters ? Math.max(wanted / letters, alone ? 1 : 0) : unknownScale,
  )
  const readable = letters ? Math.min(target, least / letters) : target / 4
  let last: Composition | undefined
  for (const { bands, narrow } of choices(parts, flat)) {
    const rows = joined(bands).map((band) => trimmed(band, others))
    const at = (across: number) => laidOut(rows, page, turn, across)
    const good = (across: number) => {
      const { width, height } = at(across)
      return fits(width, height, size)
    }
    let low = 0
    let high = Math.max(1, Math.min(most, Math.round(page.width * target)))
    while (low < high) {
      const middle = Math.ceil((low + high) / 2)
      if (good(middle)) low = middle
      else high = middle - 1
    }
    if (!low) continue
    const small = !!letters && low / page.width < readable - 1 / page.width
    last = {
      ...at(low),
      across: low,
      roles: rows.flatMap(({ roles }) => roles),
      small,
      narrow,
    }
    if (low >= most || (!small && low / page.width >= readable - 1 / page.width)) return last
  }
  if (!last) throw new RangeError('No part fits into this picture size.')
  return last
}
