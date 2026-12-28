import { type Extent, extent, intersect, type Mark } from '../pdf-pages/scan.ts'
import { bandOf, isAround, Look, mostLines, type Seen } from './line-look.ts'
import type { Word } from './paper.ts'
import type { Rgb } from './pixels.ts'

/** What the drawings of a page say. A word in neither list has no line through it. */
export interface DrawnLines {
  readonly through: ReadonlySet<string>
  /** Words that only the pixels can tell about, as in a scan. Without a list these are all words. */
  readonly unknown?: ReadonlySet<string>
}
/** A word that is read again is another object at the same place. */
export const placeOf = ({ text, x, y }: Word) => `${x} ${y} ${text}`

const mostPairs = 5_000_000
/** Letters that go below the line of the others. */
const deep = /[gjpqyQJ]/u

const joined = (a: Extent | undefined, b: Extent): Extent =>
  a
    ? {
        left: Math.min(a.left, b.left),
        top: Math.min(a.top, b.top),
        right: Math.max(a.right, b.right),
        bottom: Math.max(a.bottom, b.bottom),
      }
    : b

/**
 * Find the lines through words in the list of drawings. The bar of a 4 belongs to a letter there, and
 * the gaps of a dashed line are known. `rgb` tells whether a line shows, and starts at row `from`.
 */
export function drawnLines(
  marks: readonly Mark[],
  words: readonly Word[],
  { rgb, scale }: { readonly rgb: Rgb; readonly scale: number },
  from = 0,
): DrawnLines {
  const seen: Seen[] = []
  const bands = new Map<number, Seen[]>()
  for (const word of words) {
    if (!/[\p{L}\p{N}]/u.test(word.text)) continue
    const one: Seen = {
      word,
      x: word.x * scale,
      y: word.y * scale,
      width: word.width * scale,
      height: word.height * scale,
      lines: [],
      boxes: [],
      all: undefined,
      core: undefined,
      letters: 0,
      across: 0,
      down: 0,
      picture: false,
      shape: 0,
    }
    if (one.y >= from + rgb.height || one.y + one.height <= from) continue
    seen.push(one)
    for (let k = bandOf(one.y); k <= bandOf(one.y + one.height); k++) {
      const band = bands.get(k)
      if (band) band.push(one)
      else bands.set(k, [one])
    }
  }
  const all: DrawnLines = { through: new Set() }
  if (!seen.length) return all
  let pairs = 0
  let count = 0

  function letter(m: Mark, box: Extent) {
    const x = (box.left + box.right) / 2,
      y = (box.top + box.bottom) / 2
    for (const one of bands.get(bandOf(y)) ?? []) {
      pairs++
      if (x < one.x || x > one.x + one.width || y < one.y || y > one.y + one.height) continue
      // An old number can lie under a new one.
      if (m.letter && !one.word.text.includes(m.letter)) continue
      if (one.all) {
        one.across = Math.max(one.across, Math.abs(x - (one.all.left + one.all.right) / 2))
        one.down = Math.max(one.down, Math.abs(y - (one.all.top + one.all.bottom) / 2))
      }
      one.all = joined(one.all, box)
      one.boxes.push(box.left, box.top, box.right, box.bottom)
      one.letters++
      if (!m.letter || (/[\p{L}\p{N}]/u.test(m.letter) && !deep.test(m.letter)))
        one.core = joined(one.core, box)
      one.picture = false
    }
  }

  function visit(list: readonly Mark[], parent: Extent | undefined, opacity: number) {
    for (const m of list) {
      if (++pairs > mostPairs) return
      let box: Extent = m.shape
      if (m.clip) box = intersect(box, extent(m.clip))
      if (parent) box = intersect(box, parent)
      const { left, top, right, bottom } = box
      const strength = opacity * m.opacity
      if (!(right > left && bottom > top) || strength < 0.05) continue
      if (m.group && !m.group.paint && m.group.marks.length) {
        visit(m.group.marks, box, strength)
        continue
      }
      if (m.letter !== undefined || m.ofLetter) {
        letter(m, box)
        continue
      }
      const covers = strength >= 0.95 && !m.soft && !m.blend && !m.group
      const solid = covers && (m.picture || m.shape.rectangle)
      count++
      const last = Math.min(bandOf(bottom), bandOf(from + rgb.height))
      for (let k = Math.max(bandOf(top), bandOf(from)); k <= last; k++)
        for (const one of bands.get(k) ?? []) {
          pairs++
          if (one.shape === count) continue
          one.shape = count
          const { x, y, width: w, height: h } = one
          if (left >= x + w || right <= x || top >= y + 0.95 * h || bottom <= y + 0.05 * h) continue
          const short = Math.min(w, h)
          const pen = Math.min(right - left, bottom - top)
          const pattern = !!(m.picture || m.group)
          const thick = pen > Math.max(2.5, (pattern ? (one.letters ? 1 : 0.6) : 0.4) * short)
          if (
            solid &&
            left <= x + 0.1 * w &&
            right >= x + 0.9 * w &&
            top <= y + 0.25 * h &&
            bottom >= y + 0.75 * h
          ) {
            // What was drawn before is covered now.
            one.lines.length = 0
            one.picture = !!m.picture
          } else if (pattern && (thick || one.picture)) {
            // A picture beside the word can touch its box.
            if (top < y + 0.7 * h && bottom > y + 0.3 * h) one.picture = true
          } else if (!(thick && m.shape.rectangle) && (pattern || !isAround(m.shape, one)))
            one.lines.push({
              shape: m.shape,
              box,
              opacity: strength,
              covers: covers && thick && !m.picture,
              color: pattern ? undefined : m.color,
              pattern,
            })
        }
    }
  }
  visit(marks, undefined, 1)
  if (pairs > mostPairs) return all

  const through = new Set<string>()
  const unknown = new Set<string>()
  const look = new Look(rgb, from)
  for (const one of seen) {
    const place = placeOf(one.word)
    // Letters that are drawn as shapes have bars of their own.
    const known = one.all || one.picture
    const isLoose = known && isScattered(one)
    if (known && one.lines.length) one.lines = withoutCopies(one)
    if (known && !isLoose && one.lines.length && look.isThrough(one)) through.add(place)
    else if (!known || isLoose || one.picture || one.lines.length > mostLines || look.isTired)
      unknown.add(place)
  }
  return unknown.size === seen.length ? all : { through, unknown }
}

/**
 * The letters of a watermark climb across the page, and some words are single letters that stand far
 * apart. The box of such a word says nothing about its lines.
 */
function isScattered({ boxes, all }: Seen) {
  if (!all || boxes.length < 8) return false
  let most = 0
  for (let i = 0; i < boxes.length; i += 4)
    most = Math.max(
      most,
      Number(boxes[i + 2]) - Number(boxes[i]),
      Number(boxes[i + 3]) - Number(boxes[i + 1]),
    )
  const w = all.right - all.left,
    h = all.bottom - all.top
  return Math.min(w, h) > 1.5 * most || Math.max(w, h) > 0.75 * boxes.length * most
}

/**
 * Some programs draw each letter again as shapes, to make it bold. Such a shape stays inside one
 * letter. A straight stroke has four edges, and the dots of a line are small.
 */
function withoutCopies({ lines, boxes, x, y, width, height }: Seen) {
  const near = 0.1 * height + 0.75
  const places = boxes.length ? boxes : [x, y, x + width, y + height]
  return lines.filter(({ shape, box: { left, top, right, bottom } }) => {
    if (shape.length <= 20) return true
    const isLarge = places.length > 4 && Math.max(right - left, bottom - top) > 0.25 * height
    for (let i = 0; i < places.length; i += 4) {
      const [a, b, c, d] = [
        left - Number(places[i]),
        top - Number(places[i + 1]),
        Number(places[i + 2]) - right,
        Number(places[i + 3]) - bottom,
      ]
      if (Math.min(a, b, c, d) > -near && (isLarge || Math.max(a, b, c, d) < near)) return false
    }
    return true
  })
}
