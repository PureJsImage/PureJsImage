import type { Area } from '../engine/types.ts'
import { paintOrder } from '../pdf-pages/paint-order.ts'
import { type Clip, type Extent, extent, intersect, type Mark } from '../pdf-pages/scan.ts'
import type { DrawnPage } from '../picture.ts'
import { bottomOf, rightOf } from './boxes.ts'
import { quoted } from './choose.ts'
import type { Colors, Word } from './paper.ts'

export const checkWords = 'Check the original page before using these words.'
export interface Obstacle {
  readonly x: number
  readonly y: number
  readonly size: number
  readonly why: string
  readonly glyphNumber?: number | undefined
}
const dot = 'A drawn mark between digits can be a decimal point.'
/** Steps of 255 between a letter and its paper below which a person sees an empty place. */
const seenContrast = 6
/** Multiply and Darken, by their place in the list of blend modes. */
const isDarker = (blend = 0) => blend === 1 || blend === 4
const covered = 'A letter may be covered by a later picture or shape.'
const clear = 'A letter is transparent.'
const crowded = 'There are too many overlapping shapes to check the words.'

/** Read the drawing backwards. Keep the positions of covered letters, never their images. */
export function obstacles(dataset: DrawnPage['dataset'], area: Area) {
  const found: Obstacle[] = []
  // A page can be printed twice, each time with its background first.
  const visible = new Map<number, string>()
  const bands = new Map<number, { readonly box: Extent; readonly clip: Clip | undefined }[]>()
  const band = (y: number) => Math.floor(y / 32)
  // Bound both the number of stored boxes and the work on a dense drawing.
  let entries = 32_768
  let left = 500_000
  // A frame around a cell has a hole for its words. A clip that is no list of lines hides nothing.
  function isInside(clip: Clip | undefined, x: number, y: number) {
    for (let c = clip; c; c = c.parent) {
      const { shape } = c
      if (shape.rectangle) continue
      if (shape.mask || shape.cover) return false
      const { data, length, odd } = shape
      left -= length / 5
      let turns = 0
      // Each line has its upper end, its slope, its lower end and its direction.
      for (let i = 0; left > 0 && i < length; i += 5) {
        const top = data[i + 1] ?? 0
        if (y < top || y >= (data[i + 3] ?? 0)) continue
        if ((data[i] ?? 0) + (y - top) * (data[i + 2] ?? 0) <= x) turns += data[i + 4] ?? 0
      }
      if (!(odd ? turns & 1 : turns)) return false
    }
    return true
  }
  function visit(list: readonly Mark[], parent?: Extent) {
    for (let i = list.length - 1; i >= 0; i--) {
      const m = list[i]
      if (--left < 0 || entries < 0 || found.length >= 512) return
      if (!m) continue
      let box: Extent = m.shape
      if (m.clip) box = intersect(box, extent(m.clip))
      if (parent) box = intersect(box, parent)
      const { top, bottom, right, left: x0 } = box
      const w = right - x0,
        h = bottom - top
      if (w <= 0 || h <= 0 || bottom <= area.y || top >= area.y + area.height) continue
      if (m.group && !m.group.paint && m.group.marks.length) {
        if (m.opacity) visit(m.group.marks, box)
        continue
      }
      const x = (x0 + right) / 2,
        y = (top + bottom) / 2
      if (m.letter !== undefined) {
        const key = Math.round(2 * y) * 10000 + Math.round(2 * x)
        if (m.letter && visible.get(key) === m.letter) continue
        if (!m.opacity) found.push({ x, y, size: 0, why: clear, glyphNumber: m.glyphNumber })
        else if (bands.size) {
          const row = bands.get(band(y))
          if (row)
            for (const { box: patch, clip } of row) {
              if (--left < 0) return
              if (
                Math.min(right, patch.right) - Math.max(x0, patch.left) > w * 0.35 &&
                Math.min(bottom, patch.bottom) - Math.max(top, patch.top) > h * 0.35 &&
                isInside(clip, x, y)
              ) {
                found.push({ x, y, size: 0, why: covered, glyphNumber: m.glyphNumber })
                break
              }
            }
        }
        if (m.opacity && visible.size < 16000) visible.set(key, m.letter)
      } else if (
        m.opacity >= 0.95 &&
        !m.soft &&
        // A highlight that only makes darker leaves the letters.
        !isDarker(m.blend) &&
        (m.picture || m.shape.rectangle)
      ) {
        if (!m.picture && w >= 1 && w <= 24 && h >= 0.6 * w && h <= 1.6 * w && m.color !== 0xffffff)
          found.push({ x, y, size: w, why: dot })
        if (Math.min(w, h) < 1.5) continue
        const end = band(Math.min(bottom, area.y + area.height))
        for (let k = band(Math.max(top, area.y)); k <= end; k++) {
          if (--entries < 0) return
          const row = bands.get(k)
          if (row) row.push({ box, clip: m.clip })
          else bands.set(k, [{ box, clip: m.clip }])
        }
      }
    }
  }
  visit(paintOrder.get(dataset) ?? [])
  if (left < 0 || entries < 0 || found.length >= 512) return [{ x: 0, y: 0, size: 0, why: crowded }]
  return found
}

function overlap(a: Word, b: Word) {
  return (
    Math.min(rightOf(a), rightOf(b)) - Math.max(a.x, b.x) > 0.6 * Math.min(a.width, b.width) &&
    Math.min(bottomOf(a), bottomOf(b)) - Math.max(a.y, b.y) > 0.6 * Math.min(a.height, b.height)
  )
}

/** An unchecked page or a possible decimal point is not evidence of a hidden word. */
export function wordVisibility(
  page: Colors | undefined,
  word: Word,
  all: readonly Word[],
  firstGlyph = 0,
) {
  const issue = problem(page, word, all, firstGlyph)
  if (!issue) return
  // A picture can be a stamp or a watermark. If ink remains and there is no
  // replacement at this place, flag the reading for a check.
  const partial =
    firstGlyph &&
    issue === covered &&
    page &&
    !blankInside(page, word) &&
    !all.some((other) => other !== word && overlap(word, other))
  const kind = issue === crowded ? 'page' : issue === dot || partial ? 'unsure' : 'hidden'
  return { kind, reason: `Look at ${quoted(word.text)}. ${issue} ${checkWords}` } as const
}

export function visibilityNote(
  page: Colors | undefined,
  words: readonly Word[],
  all: readonly Word[],
) {
  for (const word of words) {
    const note = wordVisibility(page, word, all)
    if (note) return note.reason
  }
  // A stamp or form can print a correction directly on the old number.
  if (words.length > 1 && words.length <= 24) {
    for (const a of words) {
      if (!/\d/u.test(a.text)) continue
      for (const b of words) {
        if (a.text === b.text || !/\d/u.test(b.text)) continue
        if (overlap(a, b)) return `Two numbers overlap. ${checkWords}`
      }
    }
  }
}

/** The dots of a dotted line are no decimal points. */
const isBeside = (a: Obstacle, b: Obstacle) =>
  a !== b &&
  b.why === dot &&
  Math.abs(a.y - b.y) < 0.5 &&
  Math.abs(a.size - b.size) < 0.5 &&
  Math.abs(a.x - b.x) < 4 * a.size

/** A digit on either side of the dot may be a word on its own. */
function between(word: Word, all: readonly Word[], at: number) {
  const gap = 0.45 * word.height
  if (at < word.x - gap || at > rightOf(word) + gap) return false
  if (at > word.x + 0.2 * word.height && at < rightOf(word) - 0.2 * word.height)
    return /\d\d/u.test(word.text)
  const before = at < word.x + 0.2 * word.height
  if (before ? !/^\d/u.test(word.text) : !/\d$/u.test(word.text)) return false
  const other = all[all.indexOf(word) + (before ? -1 : 1)]
  if (!other || word.line !== other.line) return false
  const a = before ? other : word
  const b = before ? word : other
  return (
    /\d$/u.test(a.text) &&
    /^\d/u.test(b.text) &&
    rightOf(a) <= at &&
    at <= b.x &&
    b.x - rightOf(a) < gap
  )
}

function problem(page: Colors | undefined, word: Word, all: readonly Word[], firstGlyph: number) {
  if (word.clipped) return 'A clip hides part of the word.'
  if (!page || word.confidence !== undefined || !/[\p{N}\p{L}+−%-]/u.test(word.text)) return
  const { scale } = page
  const x = word.x * scale,
    y = word.y * scale,
    w = word.width * scale,
    h = word.height * scale
  if (page.obstacles?.length)
    for (const mark of page.obstacles) {
      if (mark.why === crowded) return crowded
      if (mark.y < y || mark.y > y + h) continue
      // A correction can occupy the same box as the word under the patch.
      if (mark.glyphNumber !== undefined && mark.glyphNumber < firstGlyph) continue
      if (mark.why !== dot) {
        if (mark.x >= x && mark.x <= x + w) return mark.why
        continue
      }
      if (
        mark.size > 0.05 * h &&
        mark.size < 0.27 * h &&
        mark.y > y + 0.5 * h &&
        mark.y < y + 0.91 * h &&
        between(word, all, mark.x / scale) &&
        !page.obstacles.some((other) => isBeside(mark, other))
      )
        return dot
    }
  if (blankInside(page, word)) return 'The word has the same color as its background.'
}

export function blankInside({ scale, rgb }: Colors, word: Word) {
  const x = word.x * scale,
    y = word.y * scale,
    w = word.width * scale,
    h = word.height * scale
  // Ignore surrounding rules. Stop on the first pixel of another color.
  if (w < 3 || h < 5 || w * h > 250_000) return
  const l = Math.floor(x + 0.08 * w),
    r = Math.ceil(x + 0.92 * w)
  const t = Math.floor(y + 0.12 * h),
    b = Math.ceil(y + 0.87 * h)
  const data = rgb.data
  for (let c = 0; c < 3; c++) {
    let least = 255,
      most = 0
    for (let j = t; j < b; j++)
      for (let i = 3 * (j * rgb.width + l) + c, end = i + 3 * (r - l); i < end; i += 3) {
        const tone = data[i] ?? 255
        if (tone < least) least = tone
        if (tone > most) most = tone
        if (most - least >= seenContrast) return
      }
  }
  return true
}
