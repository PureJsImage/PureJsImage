import type { Area } from '../engine/types.ts'
import { Edges } from '../pdf-pages/path.ts'
import { type Extent, extent, intersect, type Mark, Scanner } from '../pdf-pages/scan.ts'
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

/** A line that is closer to the color of the paper does not count. The grid of a chart is as light. */
const leastContrast = 40
const mostPairs = 5_000_000
const mostSteps = 60_000_000
/** Lines over one word. A dotted line can have one shape for each dot. */
const mostLines = 256
/** A shape with more edges is looked at in bands. */
const mostEdges = 64
const bandHeight = 32
const bandOf = (y: number) => Math.floor(y / bandHeight)
/** Letters that go below the line of the others. */
const deep = /[gjpqyQJ]/u

interface Line {
  readonly shape: Edges
  readonly box: Extent
  readonly opacity: number
  /** It hides what is under it. */
  readonly covers: boolean
  /** Unknown for a picture or a gradient. */
  readonly color: number | undefined
  /** A narrow picture or pattern. Browsers print some wavy lines as one. */
  readonly pattern: boolean
}
/** A word in pixels of the drawing. */
interface Seen extends Area {
  readonly word: Word
  lines: Line[]
  /** The boxes of its letters, four numbers for each. */
  readonly boxes: number[]
  /** The ink of all its letters, and of those that stand on the line and are no signs. */
  all: Extent | undefined
  core: Extent | undefined
  letters: number
  /** The way from the first to the last letter. */
  across: number
  down: number
  /** A picture lies over the word or shows it. */
  picture: boolean
  /** The last shape that was looked at. */
  shape: number
}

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
          } else if (!(thick && m.shape.rectangle))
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

/** Looks at the lines over one word after the other, in the same buffers. */
class Look {
  readonly #rgb: Rgb
  readonly #from: number
  readonly #scanner: Scanner
  readonly #parts = new Map<Edges, Map<number, number[]>>()
  #mask = new Uint8Array(4096)
  #own = new Uint8Array(4096)
  #seen = new Uint8Array(4096)
  #runs = new Uint16Array(4096)
  isTired = false

  constructor(rgb: Rgb, from: number) {
    this.#rgb = rgb
    this.#from = from
    this.#scanner = new Scanner(rgb.width, rgb.height, mostSteps)
  }

  isThrough(one: Seen): boolean {
    if (this.isTired || one.lines.length > mostLines) return false
    const { x, y, width: w, height: h } = one
    const all = one.all ?? {
      left: x,
      top: y + 0.15 * h,
      right: x + w,
      bottom: y + 0.85 * h,
    }
    const core = one.core ?? all
    // The letters tell the direction. A single digit is higher than it is wide.
    const sideways =
      one.letters > 1
        ? one.down > one.across
        : one.letters === 1
          ? all.right - all.left > 1.25 * (all.bottom - all.top) && /^\d$/u.test(one.word.text)
          : one.word.text.length > 2 && h > 1.3 * w
    const [start, end] = sideways ? [all.top, all.bottom] : [all.left, all.right]
    const [high, low] = sideways ? [core.left, core.right] : [core.top, core.bottom]
    const size = low - high
    // A line of its own ends near the word. The border of a table goes on, and can touch its foot.
    const fits = ({ box: { left, top, right, bottom } }: Line) =>
      (sideways ? top : left) > start - 1.2 * size && (sideways ? bottom : right) < end + 1.2 * size
    const own = one.lines.every(fits)
    // The places of smaller letters are too rough for a table with narrow rows.
    if (!(size > (own ? 3.5 : 4.5) && end - start > 0.5)) return false
    const room = Math.ceil(0.7 * size) + 1
    const area = sideways
      ? { x: high - room / 2, y: start - room, right: low + room / 2, bottom: end + room }
      : { x: start - room, y: high - room / 2, right: end + room, bottom: low + room / 2 }
    const left = Math.max(0, Math.floor(area.x)),
      top = Math.max(this.#from, Math.floor(area.y))
    const box = {
      x: left,
      y: top,
      width: Math.min(this.#rgb.width, Math.ceil(area.right)) - left,
      height: Math.min(this.#from + this.#rgb.height, Math.ceil(area.bottom)) - top,
    }
    const n = box.width * box.height
    if (box.width < 1 || box.height < 1 || n > 1 << 20) return false
    if (this.#mask.length < n) {
      this.#mask = new Uint8Array(n)
      this.#own = new Uint8Array(n)
      this.#seen = new Uint8Array(n)
      this.#runs = new Uint16Array(n)
    }
    // The paper right around the letters. A number can stand in a dark circle on a line.
    const edge = 1 + 0.15 * size
    const x0 = Math.max(box.x, Math.floor(all.left - edge)),
      y0 = Math.max(box.y, Math.floor(all.top - edge))
    const ground = this.#groundOf({
      x: x0,
      y: y0,
      width: Math.min(box.x + box.width, Math.ceil(all.right + edge)) - x0,
      height: Math.min(box.y + box.height, Math.ceil(all.bottom + edge)) - y0,
    })
    const [long, wide] = sideways ? [box.height, box.width] : [box.width, box.height]
    const [a, b] = sideways ? [box.y, box.x] : [box.x, box.y]
    const word = { long, wide, start: start - a, end: end - a, high: high - b, low: low - b }
    const seen = this.#seen
    const collect = (lines: readonly Line[]) => {
      seen.fill(0, 0, n)
      let used = 0
      for (const line of lines) {
        const contrast = line.color === undefined ? 255 : apart(line.color, ground) * line.opacity
        if (contrast < leastContrast && !line.covers) continue
        if (!this.#draw(line, box, sideways, long, wide)) continue
        const own = this.#own
        if (line.covers && isFull(own, word)) {
          // What was drawn before is covered now.
          seen.fill(0, 0, n)
          used = 0
          continue
        }
        if (contrast < leastContrast) continue
        if (!line.pattern) this.#thin(own, long, wide, size)
        for (let i = 0; i < n; i++) if (Number(own[i]) > Number(seen[i])) seen[i] = Number(own[i])
        used++
      }
      // Strips of a background lie side by side.
      if (used > 3) this.#thin(seen, long, wide, size)
      return used > 0
    }
    if (!collect(one.lines)) return false
    const shows = (i: number, j: number) => {
      const cover = Number(seen[i * wide + j])
      if (!cover) return false
      const [u, v] = sideways ? [box.x + j, box.y + i] : [box.x + i, box.y + j]
      const k = 3 * ((v - this.#from) * this.#rgb.width + u)
      return this.#contrast(k, ground) >= Math.max(8, (leastContrast * 0.6 * cover) / 255)
    }
    if (passes(seen, word, own ? 0.88 : 0.8, shows)) return true
    // A stroke across a word goes from its top to its bottom. The line of a drawing goes on.
    const isShort = ({ box: { left, top, right, bottom } }: Line) =>
      (sideways ? left : top) > high - 1.6 * size && (sideways ? right : bottom) < low + 1.6 * size
    const near = one.lines.filter((line) => isShort(line) || fits(line))
    if (near.length < one.lines.length && !collect(near)) return false
    return crosses(seen, word, shows)
  }

  /** The most common color around the word. */
  #groundOf({ x, y, width, height }: Area) {
    const { data, width: across } = this.#rgb
    const counts = new Map<number, number>()
    const step = Math.max(1, Math.floor(Math.sqrt((width * height) / 900)))
    let best = 0
    let ground = 0xffffff
    for (let j = 0; j < height; j += step)
      for (let i = 0; i < width; i += step) {
        const k = 3 * ((y - this.#from + j) * across + x + i)
        const color = (Number(data[k]) << 16) | (Number(data[k + 1]) << 8) | Number(data[k + 2])
        const count = (counts.get(color & 0xf8f8f8) ?? 0) + 1
        counts.set(color & 0xf8f8f8, count)
        if (count > best) {
          best = count
          ground = color
        }
      }
    return ground
  }

  #contrast(k: number, ground: number) {
    const { data } = this.#rgb
    return Math.max(
      Math.abs(Number(data[k]) - (ground >> 16)),
      Math.abs(Number(data[k + 1]) - ((ground >> 8) & 255)),
      Math.abs(Number(data[k + 2]) - (ground & 255)),
    )
  }

  /** Write the coverage of a line into `own`, column by column along the word. */
  #draw({ shape, box: seen }: Line, box: Area, sideways: boolean, long: number, wide: number) {
    const part = this.#partOf(shape, box)
    if (!part) return false
    let made: Area | undefined
    try {
      made = this.#scanner.scan(part, box, this.#mask)
    } catch {
      this.isTired = true
      return false
    }
    if (!made) return false
    const own = this.#own.fill(0, 0, long * wide)
    const x0 = Math.max(made.x, Math.floor(seen.left)),
      x1 = Math.min(made.x + made.width, Math.ceil(seen.right))
    const y0 = Math.max(made.y, Math.floor(seen.top)),
      y1 = Math.min(made.y + made.height, Math.ceil(seen.bottom))
    for (let y = y0; y < y1; y++)
      for (let x = x0; x < x1; x++) {
        const cover = Number(this.#mask[(y - made.y) * made.width + x - made.x])
        if (cover < 20) continue
        const u = x - box.x,
          v = y - box.y
        own[sideways ? v * wide + u : u * wide + v] = cover
      }
    return true
  }

  /** The edges of a large shape that can reach a word. */
  #partOf(shape: Edges, { y, height }: Area) {
    if (shape.length <= 5 * mostEdges || shape.mask || shape.cover) return shape
    let rows = this.#parts.get(shape)
    if (!rows) {
      rows = new Map()
      this.#parts.set(shape, rows)
      let entries = 0
      for (let i = 0; i < shape.length; i += 5) {
        const last = bandOf(Number(shape.data[i + 3]))
        for (let k = bandOf(Number(shape.data[i + 1])); k <= last; k++) {
          if (++entries > 2_000_000) {
            this.isTired = true
            return
          }
          const row = rows.get(k)
          if (row) row.push(i)
          else rows.set(k, [i])
        }
      }
    }
    const found: number[] = []
    const first = bandOf(y)
    for (let k = first; k <= bandOf(y + height); k++)
      // An edge stands in each band that it goes through.
      for (const i of rows.get(k) ?? [])
        if (k === first || bandOf(Number(shape.data[i + 1])) === k) found.push(i)
    if (!found.length) return
    const part = new Edges(new Float64Array(5 * found.length))
    for (const [k, i] of found.entries()) part.data.set(shape.data.subarray(i, i + 5), 5 * k)
    part.length = part.data.length
    part.odd = shape.odd
    part.left = shape.left
    part.right = shape.right
    part.top = shape.top
    part.bottom = shape.bottom
    return part
  }

  /** Remove what is wide in both directions, such as a highlight. */
  #thin(own: Uint8Array, long: number, wide: number, size: number) {
    // The edges of a line cover a part of their pixels.
    const most = 255 * Math.max(2.4, 0.36 * size)
    const runs = this.#runs
    let any = false
    for (let i = 0; i < long; i++) {
      const at = i * wide
      for (let j = 0; j < wide; ) {
        let end = j,
          sum = 0
        while (end < wide && own[at + end]) sum += Number(own[at + end++])
        const isWide = sum > most
        runs.fill(isWide ? 1 : 0, at + j, at + end)
        any ||= isWide
        j = end + 1
      }
    }
    if (!any) return
    for (let j = 0; j < wide; j++)
      for (let i = 0; i < long; ) {
        let end = i,
          sum = 0
        while (end < long && own[end * wide + j]) sum += Number(own[end++ * wide + j])
        if (sum > most) for (let k = i; k < end; k++) if (runs[k * wide + j]) own[k * wide + j] = 0
        i = end + 1
      }
  }
}

const apart = (a: number, b: number) =>
  Math.max(
    Math.abs((a >> 16) - (b >> 16)),
    Math.abs(((a >> 8) & 255) - ((b >> 8) & 255)),
    Math.abs((a & 255) - (b & 255)),
  )

/** A part of the page around a word, column by column along the word, and the word in it. */
interface Place {
  readonly long: number
  readonly wide: number
  readonly start: number
  readonly end: number
  readonly high: number
  readonly low: number
}

/** Whether a shape lies over the whole word. The corners of its box can stick out of a circle. */
function isFull(own: Uint8Array, { long, wide, start, end, high, low }: Place) {
  let open = 0
  const [i0, i1] = [Math.max(0, Math.ceil(start)), Math.min(long, Math.floor(end))]
  const [j0, j1] = [Math.max(0, Math.ceil(high)), Math.min(wide, Math.floor(low))]
  for (let i = i0; i < i1; i++)
    for (let j = j0; j < j1; j++) if (Number(own[i * wide + j]) < 250) open++
  return open <= 0.2 * (i1 - i0) * (j1 - j0)
}

/**
 * Whether ink goes along a word, between its top and its foot. Dashes count with the gaps between
 * them. `most` is how far down the middle of a line can be.
 */
function passes(
  seen: Uint8Array,
  { long, wide, start, end, high, low }: Place,
  most: number,
  shows: (i: number, j: number) => boolean,
) {
  const size = low - high
  const first = Math.max(0, Math.floor(start + 0.3)),
    last = Math.min(long, Math.ceil(end - 0.3))
  const length = last - first
  if (length < 1) return false
  const gap = 0.6 * size
  let covered = 0,
    closed = 0,
    inner = 0,
    visible = 0
  let before = -Infinity,
    dash = false
  for (let i = 0; i < long; i++) {
    let any = false,
      middle = false,
      full = 0,
      ink = 0,
      moment = 0
    for (let j = 0; j <= wide; j++) {
      const cover = j < wide ? Number(seen[i * wide + j]) : 0
      if (cover) {
        full++
        ink += cover
        moment += cover * (j + 0.5)
      } else if (ink) {
        // The middle of the line at this place.
        const v = (moment / ink - high) / size
        any ||= v >= 0 && v <= 1
        middle ||= v >= 0.2 && v <= most
        ink = moment = 0
      }
    }
    // An upright line, such as a border, is as high as the word.
    if (!any || full > 0.6 * size + 1) continue
    // The edge of a box beside a line is no dash of it.
    if (middle && dash && i - before - 1 <= gap)
      closed += Math.max(0, Math.min(i, last) - Math.max(before + 1, first))
    before = i
    dash = middle
    if (i < first || i >= last) continue
    covered++
    closed++
    if (!middle) continue
    inner++
    for (let j = Math.max(0, Math.floor(high)); j < Math.min(wide, low); j++)
      if (shows(i, j)) {
        visible++
        break
      }
  }
  return (
    covered >= 0.25 * length &&
    closed >= 0.65 * length &&
    inner >= 0.6 * covered &&
    visible >= 0.6 * inner
  )
}

/** Steps along a slanted stroke. */
const steps = 24

/** Whether a slanted stroke goes through the middle of a word, from its top to its foot. */
function crosses(
  seen: Uint8Array,
  { long, wide, start, end, high, low }: Place,
  shows: (i: number, j: number) => boolean,
) {
  const size = low - high
  const top = Math.max(0, Math.floor(high + 0.2 * size)),
    foot = Math.min(wide, Math.ceil(low - 0.2 * size)) - 1
  const from = Math.max(0, Math.floor(start - 0.3 * size)),
    to = Math.min(long, Math.ceil(end + 0.3 * size))
  const edge = 0.15 * (end - start)
  // An upright line, such as a border, has its top above its foot.
  const isUpright = (i: number) => {
    for (let j = top; j <= foot; j++) if (!seen[i * wide + j]) return false
    return true
  }
  for (let a = from; a < to; a++) {
    if (!seen[a * wide + top] || isUpright(a)) continue
    for (let b = from; b < to; b++) {
      const middle = (a + b + 1) / 2
      if (!seen[b * wide + foot] || Math.abs(a - b) < 0.25 * size) continue
      if (middle < start + edge || middle > end - edge) continue
      let missed = 0,
        visible = 0
      for (let k = 0; k <= steps && missed <= 0.15 * steps; k++) {
        const i = Math.round(a + ((b - a) * k) / steps),
          j = Math.round(top + ((foot - top) * k) / steps)
        if (!seen[i * wide + j]) missed++
        else if (shows(i, j)) visible++
      }
      if (missed <= 0.15 * steps && visible >= 0.6 * steps) return true
    }
  }
  return false
}
