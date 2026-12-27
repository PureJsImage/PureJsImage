import { throwIfAborted } from '../abort.ts'
import { type Rgb, readRgb } from '../cite/pixels.ts'
import { ImageError } from '../errors.ts'
import type { DrawnPage } from '../picture.ts'
import { pageGrid } from '../view/page-grid.ts'
import type { DrawOptions } from './index.ts'
import { pictureNote } from './picture-cover.ts'
import type { TextOfPage } from './text.ts'
import type { Word } from './words.ts'

interface Paper {
  readonly pages: readonly { readonly width: number; readonly height: number }[]
  draw(page: number, options?: DrawOptions): Promise<DrawnPage>
}
export interface Look {
  readonly unread: boolean
  readonly drawn?: DrawnPage
  readonly rgb?: Rgb
}

/** Pixels for each point. Below that, letters of 8 points are too small to see. */
const leastScale = 0.9
/** The height of letters is counted at this scale. A small page is drawn larger in `view`. */
const usualScale = 1.6
/** Ink is darker than the paper around it by this many shades. */
const leastInk = 60
/** The paper around letters is at least that bright. */
const leastPaper = 140
const block = 16

/** Dark pixels on bright paper, without the stored words. The result also says how much is plain paper. */
function inkOf({ data, width, height }: Rgb, lines: readonly (readonly Word[])[], scale: number) {
  const gray = new Uint8Array(width * height)
  for (let i = 0, j = 0; i < gray.length; i++, j += 3)
    gray[i] = (77 * (data[j] ?? 0) + 150 * (data[j + 1] ?? 0) + 29 * (data[j + 2] ?? 0)) >> 8
  const across = Math.ceil(width / block)
  const paper = new Uint8Array(across * Math.ceil(height / block))
  for (let y = 0, i = 0; y < height; y++) {
    const row = Math.floor(y / block) * across
    for (let x = 0; x < width; x++, i++) {
      const at = row + ((x / block) | 0)
      const shade = gray[i] ?? 0
      if (shade > (paper[at] ?? 0)) paper[at] = shade
    }
  }
  let plain = 0
  for (let y = 0, i = 0; y < height; y++) {
    const row = Math.floor(y / block) * across
    for (let x = 0; x < width; x++, i++) {
      const bright = paper[row + ((x / block) | 0)] ?? 0
      const shade = gray[i] ?? 0
      if (bright >= 170 && shade >= bright - 40) plain++
      gray[i] = bright >= leastPaper && shade < bright - leastInk ? 1 : 0
    }
  }
  for (const line of lines)
    for (const [, x, y, w, h] of line) {
      const pad = 0.2 * h
      const left = Math.max(0, Math.floor((x - pad) * scale))
      const right = Math.min(width, Math.ceil((x + w + pad) * scale))
      const bottom = Math.min(height, Math.ceil((y + h + pad) * scale))
      for (let v = Math.max(0, Math.floor((y - pad) * scale)); v < bottom; v++)
        gray.fill(0, v * width + left, v * width + right)
    }
  return { ink: gray, plain: plain / gray.length }
}

interface Piece {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

/** Pieces of ink that can be letters, or words whose letters touch. */
function lettersOf(ink: Uint8Array, width: number, height: number) {
  const found: Piece[] = []
  const open = new Int32Array(ink.length)
  for (let from = 0; from < ink.length; from++) {
    if (!ink[from]) continue
    let [left, right, top, bottom, count] = [width, 0, height, 0, 1]
    open[0] = from
    ink[from] = 0
    while (count) {
      const at = open[--count] ?? 0
      const u = at % width
      const v = (at - u) / width
      if (u < left) left = u
      if (u > right) right = u
      if (v < top) top = v
      if (v > bottom) bottom = v
      for (let b = Math.max(0, v - 1); b <= Math.min(height - 1, v + 1); b++)
        for (let a = Math.max(0, u - 1); a <= Math.min(width - 1, u + 1); a++)
          if (ink[b * width + a]) {
            ink[b * width + a] = 0
            open[count++] = b * width + a
          }
    }
    const [w, h] = [right - left + 1, bottom - top + 1]
    if (h >= 4 && h <= 30 && w >= 2 && w <= 14 * h)
      found.push({ x: left, y: top, width: w, height: h })
  }
  return found
}

/** Letters stand in rows: the next one is about as high, on the same line and close. */
function rowsOf(letters: readonly Piece[]) {
  const bands = new Map<number, Piece[]>()
  const middle = ({ y, height }: Piece) => y + height / 2
  const bandOf = (piece: Piece) => Math.floor(middle(piece) / 8)
  for (const piece of letters.toSorted((a, b) => a.x - b.x)) {
    const band = bands.get(bandOf(piece))
    if (band) band.push(piece)
    else bands.set(bandOf(piece), [piece])
  }
  const next = new Map<Piece, Piece>()
  const follows = new Set<Piece>()
  for (const piece of letters) {
    const end = piece.x + piece.width
    let best: Piece | undefined
    for (let k = bandOf(piece) - 1; k <= bandOf(piece) + 1; k++) {
      const band = bands.get(k) ?? []
      let [low, high] = [0, band.length]
      while (low < high) {
        const at = (low + high) >> 1
        if ((band[at]?.x ?? 0) < end - 1) low = at + 1
        else high = at
      }
      for (let i = low; i < band.length; i++) {
        const one = band[i]
        if (!one || one.x - end > 36 || (best && one.x >= best.x)) break
        const tall = Math.max(one.height, piece.height)
        if (
          one !== piece &&
          one.x - end <= 1.2 * tall &&
          Math.abs(middle(one) - middle(piece)) <= 0.35 * tall &&
          tall <= 2 * Math.min(one.height, piece.height)
        )
          best = one
      }
    }
    if (best) {
      next.set(piece, best)
      follows.add(best)
    }
  }
  let rows = 0
  let area = 0
  const counted = new Set<Piece>()
  for (const first of letters) {
    if (follows.has(first) || !next.has(first)) continue
    let count = 0
    let own = 0
    let last = first
    for (let one: Piece | undefined = first; one && !counted.has(one); one = next.get(one)) {
      counted.add(one)
      count++
      own += one.width * one.height
      last = one
    }
    if (count < 5 && last.x + last.width - first.x < 5 * first.height) continue
    rows++
    area += own
  }
  return { rows, area }
}

/** Whether a drawn page has rows of letters that are not among the stored words. */
function hasMoreWords(rgb: Rgb, lines: readonly (readonly Word[])[], scale: number) {
  const { ink, plain } = inkOf(rgb, lines, scale)
  const { rows, area } = rowsOf(lettersOf(ink, rgb.width, rgb.height))
  const size = rgb.width * rgb.height
  let stored = 0
  for (const line of lines)
    for (const [, , , w, h] of line) stored += (w * h * scale * scale) / size
  // The box of a stored word has twice the height of its small letters.
  if (2 * (area / size) < stored) return false
  // A photo has a ruler or a label. A scan is plain paper, or it has much text.
  return plain >= 0.85 ? rows >= 2 && area >= 0.002 * size : rows >= 15 && area >= 0.05 * size
}

/**
 * Whether a page is a scan with an addition, such as the stamp of a court: a picture covers most of it
 * and has words that are not stored. Every reader of a page asks this here. The answer is undefined
 * when the page does not need a look. A page that cannot be drawn counts as `unread`, because nobody
 * knows what its picture says.
 */
export async function lookAtPicture(
  paper: Paper,
  page: number,
  { lines, notes, width }: TextOfPage,
  signal: AbortSignal | undefined,
): Promise<Look | undefined> {
  const points = paper.pages[page - 1]
  if (!points || !notes.includes(pictureNote)) return
  const wide = Math.min(pageGrid(points).width, Math.ceil(usualScale * points.width))
  if (wide < leastScale * points.width) return { unread: true }
  try {
    const drawn = await paper.draw(page, { width: wide, ...(signal && { signal }) })
    const rgb = await readRgb(
      drawn,
      { x: 0, y: 0, width: drawn.width, height: drawn.height },
      signal,
    )
    return { unread: hasMoreWords(rgb, lines, wide / width), drawn, rgb }
  } catch (error) {
    throwIfAborted(signal)
    if (!(error instanceof ImageError)) throw error
    return { unread: true }
  }
}
