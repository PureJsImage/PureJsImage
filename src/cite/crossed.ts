import type { Area } from '../engine/types.ts'
import { bottomOf, middleX, middleY, rightOf } from './boxes.ts'
import { quoted } from './choose.ts'
import { marks } from './number-marks.ts'
import { grayOf } from './packed.ts'
import type { Colors, Word } from './paper.ts'
import { type Rules, rulesOf } from './rules.ts'
import type { Turn } from './turn.ts'
import type { CitedRegion } from './types.ts'
import { checkWords } from './visibility.ts'

const warning = 'A line runs through it, so it can be crossed out.'
export const strikeNote = (notes: readonly string[]) =>
  notes.find((note) => note.endsWith(warning) || note.endsWith(checkWords))

/** Widen only the picture. Keep the saved box and the comparison on the original words. */
export function showNearby(parts: readonly CitedRegion[], words: readonly Word[], turn: Turn) {
  const [place, ...rest] = parts
  if (!place) return parts
  let x = place.x,
    y = place.y,
    r = rightOf(place),
    b = bottomOf(place)
  for (const word of words) {
    const h = turn % 180 ? word.width : word.height
    const dx = Math.max(word.x - rightOf(place), place.x - rightOf(word))
    const dy = Math.max(word.y - bottomOf(place), place.y - bottomOf(word))
    if (Math.max(dx, dy) > 3 * h || Math.min(dx, dy) > 0 || !/\d/u.test(word.text)) continue
    x = Math.min(x, word.x)
    y = Math.min(y, word.y)
    r = Math.max(r, rightOf(word))
    b = Math.max(b, bottomOf(word))
  }
  return [{ ...place, x, y, width: r - x, height: b - y }, ...rest]
}

/** Look for ink that continues across the gaps between letters and past both ends.
 * Work in the word's own coordinates. A pen can pass above or below the box at either end. */
function through({ rgb, scale }: Colors, word: Word, sideways: boolean) {
  const w = (sideways ? word.height : word.width) * scale
  const h = (sideways ? word.width : word.height) * scale
  const cx = middleX(word) * scale,
    cy = middleY(word) * scale
  const { width, height, data } = rgb
  const shade = (u: number, v: number) => {
    const x = Math.floor(cx + (sideways ? v : u)),
      y = Math.floor(cy + (sideways ? u : v))
    if (x < 0 || y < 0 || x >= width || y >= height) return 255
    const k = 3 * (y * width + x)
    return Math.min(data[k] ?? 255, data[k + 1] ?? 255, data[k + 2] ?? 255)
  }
  // Sample the paper around the middle, away from underlines and borders.
  const counts = new Uint8Array(16)
  let ground = 15
  for (let i = -4; i <= 4; i++)
    for (let j = -2; j <= 2; j++) {
      const tone = shade((i * w) / 9, j * h * 0.19) >> 4
      counts[tone] = (counts[tone] ?? 0) + 1
      if ((counts[tone] ?? 0) > (counts[ground] ?? 0)) ground = tone
    }
  // On a short, crossed word the letters and stroke can cover most samples.
  if (
    ground < 5 &&
    (counts[15] ?? 0) >= 15 &&
    shade(0, -0.55 * h) >= 240 &&
    shade(0, 0.55 * h) >= 240
  )
    ground = 15
  if (ground < 5 || (counts[ground] ?? 0) < 15) return false
  // When the sampling error approaches a pen width, blurred letters can
  // join across every gap. Require a strong stroke clear of both ends.
  const step = Math.max(1, h / 24)
  const blurred = step > 0.12 * h
  const ink = (u: number, v: number) => shade(u, v) < ground * 16 - (blurred ? 140 : 40)
  const reach = w / 2 + h * (blurred ? 0.32 : w < h ? 0.16 : 0.08)
  const high = Math.min(reach * 1.8, Math.max(2.5 * h, reach + 0.25 * h), 5 * h)
  const n = Math.min(96, Math.ceil(2 * reach))
  const near = (u: number, v: number) =>
    ink(u, v) || (!blurred && (ink(u, v - step * 0.72) || ink(u, v + step * 0.72)))
  for (let a = -high; a <= high; a += step) {
    if (!ink(-reach, a)) continue
    const end = Math.min(high, 1.8 * h - a)
    for (let b = Math.max(-high, -1.8 * h - a); b <= end; b += step) {
      // For a steep slash the middle of the stroke can lie between two lines of text.
      if (
        (a + b > 0.32 * h || a + b < -0.44 * h) &&
        (Math.abs(a - b) < 1.6 * h || Math.abs(a + b) > Math.abs(a - b) * 0.72)
      )
        continue
      if (!ink(reach, b) || Math.abs(b - a) > 2.3 * reach) continue
      let clear = 0,
        miss = 0
      for (let i = 1; i < n; i++) {
        const u = reach * ((2 * i) / n - 1),
          v = a + ((b - a) * i) / n
        if (!near(u, v) && ++miss > n * 0.04) break
        if (!ink(u, v - 0.23 * h) && !ink(u, v + 0.23 * h)) clear++
      }
      if (miss <= n * 0.04 && clear >= n * 0.18) return true
    }
  }
  // A steep slash can leave the word at the top and bottom before it reaches the sides.
  if (!blurred && w >= 0.7 * h && w < 2 * h) {
    const end = 0.68 * h
    for (let a = -0.65 * h; a <= 0.65 * h; a += step) {
      if (!ink(a, -end)) continue
      for (let b = -0.65 * h; b <= 0.65 * h; b += step) {
        if (Math.abs(a + b) > 0.35 * h || Math.abs(a - b) < 0.5 * h || !ink(b, end)) continue
        let i = 1
        for (; i < 24; i++) if (!ink(a + ((b - a) * i) / 24, end * (i / 12 - 1))) break
        if (i === 24) return true
      }
    }
  }
  if (blurred || w < 1.1 * h) return false
  // A level line may stop at the edges of the type.
  for (let v = -0.19 * h; v <= 0.16 * h; v += step) {
    let i = 0
    for (; i < n; i++) if (!ink((w - 0.08 * h) * ((i + 0.5) / n - 0.5), v)) break
    if (i === n && (ink(-reach, v) || ink(reach, v))) return true
  }
  // Each bit tracks a row a pen can reach from the previous column.
  const rows = Math.ceil((0.52 * h) / step)
  let prev = 0,
    clear = 0
  for (let i = 0; i <= n; i++) {
    let mask = 0
    for (let j = 0; j <= rows; j++)
      if (ink(reach * ((2 * i) / n - 1), h * ((0.52 * j) / rows - 0.28))) mask |= 1 << j
    prev = i === 0 ? mask : mask & (prev | (prev << 1) | (prev >>> 1))
    if (!prev) return false
    if ((mask & 1) === 0 && (mask & (1 << rows)) === 0) clear++
  }
  return clear >= n * 0.18
}

/** Places along a word where a line through it is looked at. */
const samples = 16

/**
 * The line of a browser or a word processor is a shape of its own, exactly as long as the word. In the
 * picture it looks like the bar of a 4.
 */
function isStruck({ rgb, scale, thin = [] }: Colors, word: Word, sideways: boolean) {
  const { width, data } = rgb
  const shade = (x: number, y: number) => {
    const k = 3 * (Math.floor(y) * width + Math.floor(x))
    return Math.min(data[k] ?? 255, data[k + 1] ?? 255, data[k + 2] ?? 255)
  }
  const h = (sideways ? word.width : word.height) * scale
  const middle = (sideways ? middleX(word) : middleY(word)) * scale
  const from = (sideways ? word.y : word.x) * scale
  const to = (sideways ? bottomOf(word) : rightOf(word)) * scale
  return thin.some((line) => {
    const [start, end] = sideways ? [line.y, bottomOf(line)] : [line.x, rightOf(line)]
    const at = sideways ? middleX(line) : middleY(line)
    if (start > from + 0.12 * h || end < to - 0.12 * h) return false
    if (Math.abs(at - middle) > 0.25 * h || (sideways ? line.width : line.height) > 0.25 * h)
      return false
    // Something can lie over the line, or it is the edge of a cell or a strip of a background. Letters
    // go on above and below it, and it is as dark as they are where nothing else is to be seen.
    const near = Math.max(2, 0.12 * h)
    let [clear, above, below] = [0, 0, 0]
    let [darkest, plain] = [255, 0]
    for (let i = 0; i < samples; i++) {
      const u = from + 1 + ((to - from - 2) * (i + 0.5)) / samples
      const tone = (v: number) => (sideways ? shade(v, u) : shade(u, v))
      const own = Math.min(tone(at), tone(at - 0.5), tone(at + 0.5))
      if (own > 200) return false
      const [up, down] = [tone(at - 0.2 * h), tone(at + 0.2 * h)]
      if (tone(at - near) < 200) above++
      if (tone(at + near) < 200) below++
      if (Math.max(up, down) > own + 40) clear++
      else plain = Math.max(plain, own)
      darkest = Math.min(darkest, own)
    }
    if (!above || !below || plain > darkest + 40) return false
    return clear > 1
  })
}

/** Reuse the border lines found while reading the page. A region can be the first request. */
const cancelled = new WeakMap<Colors, Area[]>()

function diagonals(page: Colors, rules: Rules | undefined) {
  const known = cancelled.get(page)
  if (known) return known
  const { rgb, scale } = page
  const { width, height, data } = rgb
  const areas: Area[] = []
  cancelled.set(page, areas)
  // Check for a dark stroke between opposite corners. Midway along it the
  // paper must be lighter on both sides, even when the table has a fill.
  function check(x: number, y: number, w: number, h: number) {
    const length = Math.max(w, h)
    const shade = (x: number, y: number) => {
      if (x < 0 || y < 0 || x >= width || y >= height) return 255
      const k = 3 * (Math.floor(y) * width + Math.floor(x))
      return Math.min(data[k] ?? 255, data[k + 1] ?? 255, data[k + 2] ?? 255)
    }
    for (const sign of [-1, 1]) {
      let missed = 0
      for (let i = 1; i < 64; i++) {
        const u = x + (w * i) / 64,
          v = y + (h * (sign === 1 ? i : 64 - i)) / 64
        const dx = h > w ? 1 : 0,
          dy = h > w ? 0 : 1
        const line = Math.min(shade(u, v), shade(u - dx, v - dy), shade(u + dx, v + dy))
        const off = length * 0.012
        if (
          Math.min(shade(u - dx * off, v - dy * off), shade(u + dx * off, v + dy * off)) - line <
            45 &&
          ++missed > 12
        )
          break
      }
      if (missed <= 12) {
        areas.push({ x, y, width: w, height: h })
        return
      }
    }
  }
  const { across, down } = rules ?? rulesOf(grayOf(rgb), [], scale < 1 ? 24 : 5)
  // A plot can span the page. A table has its own corners to check below.
  if (across.length < 2 || down.length < 2) check(0, 0, width, height)
  // The top and left borders give the two spans. Bound the pairs on dense diagrams.
  let tries = 0
  for (const row of across) {
    if (row.to - row.from < width * 0.14) continue
    for (const column of down) {
      if (++tries > 30000 || areas.length >= 64) return areas
      const bottom = column.to
      if (
        bottom - row.at < height * 0.04 ||
        Math.abs(row.at - column.from) > height * 0.01 ||
        Math.abs(row.from - column.at) > width * 0.01
      )
        continue
      check(row.from, row.at, row.to - row.from, bottom - row.at)
    }
  }
  return areas
}

const contains = (box: Area, x: number, y: number) =>
  x >= box.x && x <= rightOf(box) && y >= box.y && y <= bottomOf(box)

/** Say which word has a line through it. `rules` are the straight lines of the page, when they are known. */
export function crossing(
  page: Colors | undefined,
  words: readonly Word[],
  turn: Turn = 0,
  rules?: Rules,
) {
  if (!page) return
  const areas = diagonals(page, rules)
  const { scale } = page
  for (const word of words) {
    if (!/[\p{L}\p{N}]/u.test(word.text)) continue
    const side = turn % 180 !== 0 || (word.text.length >= 3 && word.height > 1.3 * word.width)
    const mark = marks.get(word)
    const x = middleX(word) * scale,
      y = middleY(word) * scale
    if (
      mark === 'has a line through it' ||
      mark === 'has a cross through it' ||
      page.strikes.some(
        (box) =>
          contains(box, x, y) &&
          (side ? box.width : box.height) <= 2 * (side ? word.width : word.height) * scale,
      ) ||
      areas.some((box) => contains(box, x, y)) ||
      isStruck(page, word, false) ||
      (side && isStruck(page, word, true)) ||
      through(page, word, side)
    )
      return words.length > 1 ? `Look at ${quoted(word.text)}. ${warning}` : warning
  }
}
