import type { Area } from '../engine/types.ts'
import { Edges } from '../pdf-pages/path.ts'
import { type Extent, Scanner } from '../pdf-pages/scan.ts'
import type { Word } from './paper.ts'
import type { Rgb } from './pixels.ts'

/** A line that is closer to the color of the paper does not count. The grid of a chart is as light. */
const leastContrast = 40
const mostSteps = 30_000_000
/** Lines over one word. A dotted line can have one shape for each dot. */
export const mostLines = 256
/** A shape with more edges is looked at in bands. */
const mostEdges = 64
const bandHeight = 32
/** A picture or a gradient has more than one, and paper can shine through. */
const unknownColor = 1 << 24
export const bandOf = (y: number) => Math.floor(y / bandHeight)
export interface Line {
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
export interface Seen extends Area {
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

/** Looks at the lines over one word after the other, in the same buffers. */
export class Look {
  readonly #rgb: Rgb
  readonly #from: number
  readonly #scanner: Scanner
  readonly #parts = new Map<Edges, Map<number, number[]>>()
  #mask = new Uint8Array(4096)
  #own = new Uint8Array(4096)
  #seen = new Uint8Array(4096)
  #runs = new Uint16Array(4096)
  /** The color of the line at each place. */
  #colors = new Uint32Array(4096)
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
    // A straight stroke has four edges and can go across several lines of text.
    const isNear = ({ shape, box: { left, top, right, bottom } }: Line) => {
      const [from, to, up, down] = sideways
        ? [top, bottom, left, right]
        : [left, right, top, bottom]
      const isShort = from > start - 1.2 * size && to < end + 1.2 * size
      const isLow = up > high - 1.6 * size && down < low + 1.6 * size
      if (down - up > 0.8 * size && isFrame(shape, size)) return false
      return isShort && (isLow || shape.length <= 20)
    }
    const isOwn = one.lines.every(isNear)
    // The places of smaller letters are too rough for a table with narrow rows.
    if (!(size > (isOwn ? 3.5 : 4.5) && end - start > 0.5)) return false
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
      this.#colors = new Uint32Array(n)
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
    const seen = this.#seen,
      colors = this.#colors
    let first = 0
    const collect = (lines: readonly Line[]) => {
      seen.fill(0, 0, n)
      let used = 0
      for (const [i, line] of lines.entries()) {
        const contrast = line.color === undefined ? 255 : apart(line.color, ground) * line.opacity
        if (contrast < leastContrast && !line.covers) continue
        if (!this.#draw(line, box, sideways, long, wide)) continue
        const own = this.#own
        if (line.covers && isFull(own, word)) {
          // What was drawn before is covered now.
          seen.fill(0, 0, n)
          used = 0
          first = i + 1
          continue
        }
        if (contrast < leastContrast) continue
        const { left, top, right, bottom } = line.box
        const isThin = Math.min(right - left, bottom - top) <= widest(size)
        if (!line.pattern && !isThin) this.#thin(own, long, wide, size)
        const color = line.opacity > 0.99 ? (line.color ?? unknownColor) : unknownColor
        for (let i = 0; i < n; i++)
          if (Number(own[i]) > Number(seen[i])) {
            seen[i] = Number(own[i])
            colors[i] = color
          }
        used++
      }
      // Strips of a background lie side by side.
      if (used > 3) this.#thin(seen, long, wide, size)
      return used > 0
    }
    if (!collect(one.lines)) return false
    const toneAt = (i: number, j: number) => {
      const [u, v] = sideways ? [box.x + j, box.y + i] : [box.x + i, box.y + j]
      return this.#colorAt(3 * ((v - this.#from) * this.#rgb.width + u))
    }
    // The border of a dark area has its color on one side, also beyond the letters.
    const isEdge = (i: number, j: number, color: number) =>
      [-1, 1].some((step) => {
        let k = j
        while (k >= 0 && k < wide && seen[i * wide + k]) k += step
        const isArea = (at: number) => at >= 0 && at < wide && apart(toneAt(i, at), color) < 16
        return isArea(k + step) && isArea(Math.round(step < 0 ? word.high : word.low) + 2 * step)
      })
    // Something that was drawn later can lie over a part of the line.
    const shows = (i: number, j: number) => {
      const at = i * wide + j
      const cover = Number(seen[at])
      if (!cover) return false
      const tone = toneAt(i, j)
      if (apart(tone, ground) < Math.max(8, (leastContrast * 0.6 * cover) / 255)) return false
      const color = Number(colors[at])
      if (color === unknownColor) return true
      // At its edges a line is paler than its color, never stronger.
      const strength = apart(ground, color)
      if (cover < 250) return apart(tone, ground) < strength + 24
      if (apart(tone, color) >= 0.42 * strength) return false
      return isOwn || !isEdge(i, j, color) || 'edge'
    }
    if (passes(seen, word, isOwn, shows)) return true
    // One stroke can go across from the top to the foot. The line of a drawing goes on.
    return one.lines
      .slice(first)
      .some((line) => isNear(line) && collect([line]) && crosses(seen, word, shows))
  }

  /** The most common color around the word. */
  #groundOf({ x, y, width, height }: Area) {
    const across = this.#rgb.width
    const counts = new Map<number, number>()
    const step = Math.max(1, Math.floor(Math.sqrt((width * height) / 900)))
    let best = 0
    let ground = 0xffffff
    for (let j = 0; j < height; j += step)
      for (let i = 0; i < width; i += step) {
        const k = 3 * ((y - this.#from + j) * across + x + i)
        const color = this.#colorAt(k)
        const count = (counts.get(color & 0xf8f8f8) ?? 0) + 1
        counts.set(color & 0xf8f8f8, count)
        if (count > best) {
          best = count
          ground = color
        }
      }
    return ground
  }

  #colorAt(k: number) {
    const { data } = this.#rgb
    return (Number(data[k]) << 16) | (Number(data[k + 1]) << 8) | Number(data[k + 2])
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
    const most = 255 * widest(size)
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

/** Edges beside a word at which a shape is looked at without a closer test. */
const mostBeside = 16

/**
 * Whether a shape lies around a word and does not touch it. Print files draw all crop marks of a page
 * as one shape, and its box has every word in it.
 */
export function isAround({ data, length, mask, cover, odd }: Edges, one: Area) {
  if (mask || cover || length <= 20) return false
  const room = 0.8 * Math.min(one.height, 2 * one.width) + 2
  const [left, right] = [one.x - room, one.x + one.width + room]
  const [top, bottom] = [one.y - room, one.y + one.height + room]
  const beside: number[] = []
  for (let i = 0; i < length; i += 5) {
    const [y0, y1] = [Number(data[i + 1]), Number(data[i + 3])]
    if (y1 <= top || y0 >= bottom) continue
    const at = (y: number) => Number(data[i]) + Number(data[i + 2]) * (y - y0)
    const [a, b] = [at(Math.max(y0, top)), at(Math.min(y1, bottom))]
    if (Math.min(a, b) >= right) continue
    if (Math.max(a, b) > left || beside.length === mostBeside) return false
    beside.push(i)
  }
  // The inside of a shape begins at an edge and ends at the next one. That can change at both ends of
  // an edge. Level edges are not in the list.
  return beside.every((from) =>
    [1, 3].every((end) => {
      const y = Math.max(top, Number(data[from + end]))
      if (y >= bottom) return true
      let turns = 0
      for (const i of beside)
        if (Number(data[i + 1]) <= y && Number(data[i + 3]) > y) turns += Number(data[i + 4])
      return odd ? turns % 2 === 0 : turns === 0
    }),
  )
}

/** Whether a shape has two upright sides that are as high as the letters. Each has two edges. */
function isFrame({ data, length }: Edges, size: number) {
  let sides = 0
  for (let i = 0; i < length; i += 5)
    if (
      Math.abs(Number(data[i + 2])) < 0.02 &&
      Number(data[i + 3]) - Number(data[i + 1]) > size / 2
    )
      if (++sides > 3) return true
  return false
}

/** The widest line, beside letters of a size. */
const widest = (size: number) => Math.max(2.4, 0.36 * size)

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
 * them. A line that goes on beyond the word must be level and clear of its top and its foot.
 */
function passes(
  seen: Uint8Array,
  { long, wide, start, end, high, low }: Place,
  isOwn: boolean,
  shows: Shows,
) {
  const size = low - high
  const first = Math.max(0, Math.floor(start + 0.3)),
    last = Math.min(long, Math.ceil(end - 0.3))
  const length = last - first
  if (length < 1) return false
  const gap = 0.6 * size
  // The places of small letters are rough, and the lines of a table touch the tops of some.
  const [least, most, level] = isOwn ? [0.2, 0.88, 0.6] : [0.27 + 0.5 / size, 0.8, 0.75]
  let covered = 0,
    closed = 0,
    inner = 0,
    visible = 0,
    edges = 0
  // Sums for the straight line that is closest to the places above.
  let count = 0,
    sumI = 0,
    sumV = 0,
    sumII = 0,
    sumIV = 0,
    sumVV = 0
  let before = -Infinity,
    dash = false
  for (let i = 0; i < long; i++) {
    let any = false,
      middle = false,
      above = false,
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
        if (v > -0.3 && v < 1.3 && i >= first && i < last) {
          count++
          sumI += i
          sumV += v
          sumII += i * i
          sumIV += i * v
          sumVV += v * v
        }
        any ||= v >= 0 && v <= 1
        // A circle or a box has one side above the letters and one below.
        middle ||= v >= least && v <= (above ? 0.72 : most)
        above ||= v < least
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
    let isBorder = false
    for (let j = Math.max(0, Math.floor(high)); j < Math.min(wide, low); j++) {
      const state = shows(i, j)
      if (state === true) {
        visible++
        isBorder = false
        break
      }
      isBorder ||= state === 'edge'
    }
    if (isBorder) edges++
  }
  const spread = count * sumII - sumI * sumI
  const both = count * sumIV - sumI * sumV
  const error = spread ? (count * sumVV - sumV * sumV - (both * both) / spread) / count ** 2 : 1
  // A straight, slanted line can enter above the letters and leave below them. A curve is a drawing.
  const isStraight = error < (0.03 + 0.2 / size) ** 2
  return (
    covered >= 0.25 * length &&
    closed >= 0.65 * length &&
    inner >= (isStraight ? 0.5 : level) * covered &&
    // Letters can lie over the line.
    visible >= 0.35 * inner &&
    edges <= visible
  )
}

/** Whether a line shows at a place, or only the edge of a dark area. */
type Shows = (i: number, j: number) => boolean | 'edge'

/** Steps along a slanted stroke. */
const steps = 24

/** Whether a slanted stroke goes through the middle of a word, from its top to its foot. */
function crosses(seen: Uint8Array, { long, wide, start, end, high, low }: Place, shows: Shows) {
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
        else if (shows(i, j) === true) visible++
      }
      if (missed <= 0.15 * steps && visible >= 0.35 * steps) return true
    }
  }
  return false
}
