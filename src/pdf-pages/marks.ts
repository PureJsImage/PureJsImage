import type { ReadWord } from './page-reader.ts'

export interface Gray {
  readonly data: Uint8Array
  readonly width: number
  readonly height: number
}
type Box = Pick<ReadWord, 'x' | 'y' | 'width' | 'height'>

/** The least step from paper to ink, in shades of 255. */
const leastInk = 40
/** A larger box is no number in a line. */
const mostPixels = 250_000

/** The darkest and the brightest shade of a part. The loop ends early at a clear step. */
export function hasInk({ data, width: across, height: down }: Gray, box: Box) {
  const right = Math.min(across, Math.ceil(box.x + box.width))
  const bottom = Math.min(down, Math.ceil(box.y + box.height))
  let least = 255
  let most = 0
  for (let v = Math.floor(box.y); v < bottom; v++) {
    for (let i = v * across + Math.floor(box.x); i < v * across + right; i++) {
      const shade = data[i] ?? 0
      if (shade < least) least = shade
      if (shade > most) most = shade
    }
    if (most - least >= leastInk) return true
  }
  return false
}

export interface Piece {
  readonly left: number
  readonly right: number
  readonly top: number
  readonly bottom: number
  readonly area: number
}

/** The pieces of ink in a part that do not touch each other, from left to right. */
function piecesOf({ data, width: across, height: down }: Gray, box: Box) {
  const [x, y] = [Math.floor(box.x), Math.floor(box.y)]
  const width = Math.min(across, Math.ceil(box.x + box.width)) - x
  const height = Math.min(down, Math.ceil(box.y + box.height)) - y
  const size = width * height
  if (size > mostPixels) return
  let least = 255
  let most = 0
  for (let v = 0; v < height; v++)
    for (let i = (y + v) * across + x; i < (y + v) * across + x + width; i++) {
      const shade = data[i] ?? 0
      if (shade < least) least = shade
      if (shade > most) most = shade
    }
  // Thin strokes are pale in a small scan, and a digit must stay in one piece.
  const middle = most - 0.35 * (most - least)
  const ink = new Uint8Array(size)
  let dark = 0
  for (let v = 0, to = 0; v < height; v++)
    for (let i = (y + v) * across + x; i < (y + v) * across + x + width; i++, to++)
      if ((data[i] ?? 0) < middle) {
        ink[to] = 1
        dark++
      }
  // White letters on a dark ground.
  const light = dark > 0.6 * size
  if (light) for (let i = 0; i < size; i++) ink[i] = ink[i] ? 0 : 1
  const pieces: Piece[] = []
  const open = new Int32Array(size)
  for (let from = 0; from < size; from++) {
    if (!ink[from]) continue
    let [left, right, top, bottom, count, area] = [width, 0, height, 0, 1, 0]
    open[0] = from
    ink[from] = 0
    while (count) {
      const at = open[--count] ?? 0
      const u = at % width
      const v = (at - u) / width
      area++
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
    pieces.push({ left, right: right + 1, top, bottom: bottom + 1, area })
  }
  return { pieces: pieces.sort((a, b) => a.left - b.left), light, least, most }
}

/**
 * Return false for a misplaced point or comma. Keep the tall pieces for the digit check.
 * Programs that read text lose a point more often than a digit, and are sure of the rest.
 */
export function numberParts(gray: Gray, word: ReadWord) {
  const [number] = /\d(?:[\d.,]*\d)?/u.exec(word.text) ?? []
  if (!number || !/^[^\p{L}\d]*[\d.,]+[^\p{L}\d]*$/u.test(word.text)) return true
  const parts = piecesOf(gray, word)
  if (!parts) return true
  const { pieces } = parts
  const most = Math.max(0, ...pieces.map(({ top, bottom }) => bottom - top))
  const digits = pieces.filter(({ top, bottom }) => bottom - top > 0.7 * most)
  const [first, last] = [digits[0], digits.at(-1)]
  if (!first || !last || most < 8) return true
  const base = digits.map(({ bottom }) => bottom).sort((a, b) => a - b)[digits.length >> 1] ?? 0
  const shown = pieces.filter(({ left, right, top, bottom, area }) => {
    const [w, h] = [right - left, bottom - top]
    return (
      left > first.left &&
      right < last.right &&
      Math.min(w, h) >= 0.07 * most &&
      (Math.min(w, h) >= 2 ||
        (area >= 2 && bottom >= base && bottom <= base + 0.3 * most) ||
        (area === 1 && most <= 12 && bottom === base)) &&
      w < 0.36 * most &&
      h < 0.55 * most &&
      bottom > base - 0.15 * most &&
      top > base - 0.4 * most &&
      area > 0.4 * w * h &&
      // The end of a pale 9 or 5 lies below the rest of it.
      digits.every((one) => Math.min(right, one.right) - Math.max(left, one.left) <= 0.3 * w)
    )
  })
  const said = number.replace(/\d/gu, '')
  if (shown.length > said.length) return false
  if (
    shown.length === said.length &&
    !shown.every(({ left, right, top, bottom }, i) => {
      const [w, h] = [right - left, bottom - top]
      const tail = bottom - base > 0.06 * most
      // A fax can stretch a point vertically. A comma usually goes below the line.
      return said[i] === ',' ? tail || (bottom > base && h > 1.3 * w) : !(tail && h > 1.6 * w)
    })
  )
    return false
  return {
    digits,
    height: most,
    base,
    other: pieces.length - digits.length,
    light: parts.light,
    least: parts.least,
    most: parts.most,
  }
}

/**
 * Whether something stands right before a number that the reader did not give, such as the point of
 * `.39`, a minus sign or its first digit. `before` is the word that was read before it. `budget` holds
 * the pixels that all words together may look at, because a narrow and high box looks at far more than
 * it covers. Without a look the answer is yes.
 */
export function startsLate(
  gray: Gray,
  word: ReadWord,
  before: ReadWord | undefined,
  budget: { pixels: number },
) {
  if (!/^\d/u.test(word.text)) return false
  const { height } = word
  const x = Math.max(0, Math.floor(word.x - 1.2 * height))
  const y = Math.max(0, Math.floor(word.y - 0.25 * height))
  const right = word.x + Math.min(word.width, 2 * height)
  const area = { x, y, width: right - x, height: word.y + 1.25 * height - y }
  budget.pixels -= Math.min(mostPixels, area.width * area.height)
  if (budget.pixels < 0) return true
  const bottomEdge = Math.min(gray.height, Math.ceil(y + area.height)) - y
  const edge = word.x - x
  // The word before can stand in the row above.
  const same = before && before.y < word.y + height && word.y < before.y + before.height
  const pieces = piecesOf(gray, area)?.pieces ?? []
  const own = pieces.filter(({ left, right }) => (left + right) / 2 > edge)
  const most = Math.max(0, ...own.map(({ top, bottom }) => bottom - top))
  const digit = own.find(({ top, bottom }) => bottom - top > 0.7 * most)
  if (!digit || most < 8) return false
  const missed = pieces.filter(
    ({ left, right, top, bottom }) =>
      // The box of a word can hold a point that its text does not have.
      left < digit.left &&
      right <= digit.left + 0.1 * most &&
      Math.max(right - left, bottom - top) >= Math.max(2, 0.1 * most) &&
      Math.min(right - left, bottom - top) >= Math.max(1, 0.05 * most) &&
      // Lines of the table and the rows above and below reach the edge.
      top > 0 &&
      bottom < bottomEdge &&
      top > digit.top - 0.15 * most &&
      bottom < digit.bottom + 0.15 * most &&
      !(same && x + right <= before.x + before.width + 1 && x + left >= before.x - 1),
  )
  // Dots that lead to a page number are no points.
  return missed.length === 1 && missed.every((one) => digit.left - one.right < 0.45 * most)
}
