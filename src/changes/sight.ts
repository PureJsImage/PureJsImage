import type { Box } from './places.ts'
import { half, type Planes } from './planes.ts'

/** Pixels of a drawn page on each side of a block. */
const side = 8

/** How much two drawings of one size differ, in blocks of 8 by 8 pixels. */
export interface Unlike {
  readonly across: number
  readonly down: number
  /**
   * The largest mean difference of 5 by 5 pixels in each block, from 0 to 255. A pixel counts only as
   * far as it is outside of the range of all pixels around the same place of the other drawing, so
   * that a letter that moved by a hair, or got a softer edge, counts as nothing. In a drawing with
   * twice as many pixels in a row, both places are twice as wide.
   */
  readonly blocks: Uint8Array
}

/** A connected place where two drawings differ. */
export interface Spot {
  /** In pixels of the drawing. */
  readonly box: Box
  readonly strength: number
  /** The same for the parts where one of the drawings shows nothing but one color. */
  readonly bare: number
  /** The strongest part of the place. */
  readonly core: Box
}

/** How far something moved to the right and down, in pixels. */
export type Move = readonly [number, number]

/** Smaller differences of a pixel are noise. */
const least = 6

/** How far the value is outside of the pixels around the place. The rows start at `first` and `last`. */
function outside(
  v: number,
  b: Uint8Array,
  first: number,
  last: number,
  width: number,
  left: number,
  right: number,
) {
  let [low, high] = [255, 0]
  for (let row = first; row <= last; row += width)
    for (let i = row + left; i <= row + right; i++) {
      const p = b[i] ?? 0
      if (p < low) low = p
      if (p > high) high = p
    }
  return v < low ? low - v : v > high ? v - high : 0
}

/** Finds the rows that differ at all. Most rows of two copies of a page are equal. */
function otherRows(one: Uint8Array, two: Uint8Array, width: number, height: number) {
  const found = new Uint8Array(height)
  const words = one.length >> 2
  const [p, q] = [one, two].map((b) => new Uint32Array(b.buffer, b.byteOffset, words))
  for (let i = 0; i < words; i++) {
    if (p?.[i] === q?.[i]) continue
    const [first, last] = [Math.floor((4 * i) / width), Math.floor((4 * i + 3) / width)]
    for (let y = first; y <= last; y++) found[y] = 1
  }
  for (let i = 4 * words; i < one.length; i++) if (one[i] !== two[i]) found[height - 1] = 1
  return found
}

/**
 * Adds the differences of one plane. `by` is the size of its pixels in pixels of the drawing, and
 * `reach` says how far a pixel can move.
 */
function add(
  one: Uint8Array,
  two: Uint8Array,
  width: number,
  height: number,
  by: number,
  reach: number,
  { across, blocks }: Unlike,
) {
  const size = 5 * reach
  const behind = size >> 1
  const ahead = size - 1 - behind
  const rows = Array.from({ length: size }, () => new Uint8Array(width))
  const sums = new Uint16Array(width)
  const other = otherRows(one, two, width, height)
  // Rows of the window that can still hold something.
  let left = 0
  for (let y = 0; y < height + ahead; y++) {
    const row = rows[y % size] ?? new Uint8Array(width)
    if (left) {
      for (let x = 0; x < width; x++) sums[x] = (sums[x] ?? 0) - (row[x] ?? 0)
      row.fill(0)
      left--
    }
    if (y < height && other[y]) {
      const first = Math.max(0, y - reach) * width
      const last = Math.min(height - 1, y + reach) * width
      for (let x = 0, i = y * width; x < width; x++, i++) {
        const p = one[i] ?? 0
        const q = two[i] ?? 0
        if (p - q < least && q - p < least) continue
        const l = Math.max(0, x - reach)
        const r = Math.min(width - 1, x + reach)
        const v = Math.max(
          outside(p, two, first, last, width, l, r),
          outside(q, one, first, last, width, l, r),
        )
        if (v < least) continue
        row[x] = v
        sums[x] = (sums[x] ?? 0) + v
        left = size
      }
    }
    if (!left || y < ahead) continue
    let sum = 0
    for (let x = 0; x < ahead; x++) sum += sums[x] ?? 0
    const block = Math.floor(((y - ahead) * by) / side) * across
    for (let x = 0; x < width; x++) {
      sum += (sums[x + ahead] ?? 0) - (sums[x - behind - 1] ?? 0)
      if (!sum) continue
      const at = block + Math.floor((x * by) / side)
      const mean = sum / (size * size)
      if (mean > (blocks[at] ?? 0)) blocks[at] = mean
    }
  }
}

/**
 * Gives each pixel the mean brightness of 3 by 3 pixels. A thin line can fill one column of pixels, or
 * half of two columns when it stands a little to the side. Afterwards both look alike.
 */
export function softened(planes: Planes): Planes {
  const { width, height, data } = planes
  const soft = new Uint8Array(data.length)
  const sums = new Uint16Array(width + 2)
  for (let y = 0; y < height; y++) {
    const [above, below] = [Math.max(0, y - 1) * width, Math.min(height - 1, y + 1) * width]
    for (let x = 0, i = y * width; x < width; x++, i++)
      sums[x + 1] = (data[above + x] ?? 0) + (data[i] ?? 0) + (data[below + x] ?? 0)
    sums[0] = sums[1] ?? 0
    sums[width + 1] = sums[width] ?? 0
    for (let x = 0, i = y * width; x < width; x++, i++)
      soft[i] = ((sums[x] ?? 0) + (sums[x + 1] ?? 0) + (sums[x + 2] ?? 0)) / 9
  }
  return { ...planes, data: soft }
}

/** Compares two drawings of one size with `zoom` times 1.7 pixels for each pixel of the page grid. */
export function unlike(one: Planes, two: Planes, zoom: 1 | 2 = 1): Unlike {
  const { width, height } = one
  const [across, down] = [Math.ceil(width / side), Math.ceil(height / side)]
  const result = { across, down, blocks: new Uint8Array(across * down) }
  add(one.data, two.data, width, height, 1, zoom, result)
  const [w, h] = [half(width), half(height)]
  add(one.blue, two.blue, w, h, 2, 1, result)
  add(one.red, two.red, w, h, 2, 1, result)
  return result
}

/** The largest difference in a place, in pixels of the drawing. */
export function strongest({ across, down, blocks }: Unlike, [x, y, w, h]: Box) {
  let most = 0
  const [right, bottom] = [Math.min(across, (x + w) / side), Math.min(down, (y + h) / side)]
  for (let v = Math.max(0, Math.floor(y / side)); v < bottom; v++)
    for (let u = Math.max(0, Math.floor(x / side)); u < right; u++)
      most = Math.max(most, blocks[v * across + u] ?? 0)
  return most
}

/** The brightness and the two colors of the paper in each block, without the letters on it. */
interface Paper {
  readonly bright: Uint8Array
  readonly blue: Uint8Array
  readonly red: Uint8Array
}

/** Darker pixels than this are not the paper. */
const paperRange = 12

function paperOf({ width, height, data, blue, red }: Planes, { across, down }: Unlike): Paper {
  const count = across * down
  const paper = {
    bright: new Uint8Array(count),
    blue: new Uint8Array(count),
    red: new Uint8Array(count),
  }
  const wide = half(width)
  for (let at = 0; at < count; at++) {
    const [left, top] = [(at % across) * side, Math.floor(at / across) * side]
    const [right, bottom] = [Math.min(width, left + side), Math.min(height, top + side)]
    let bright = 0
    for (let v = top; v < bottom; v++)
      for (let i = v * width + left; i < v * width + right; i++) {
        const p = data[i] ?? 0
        if (p > bright) bright = p
      }
    let [blues, reds, own] = [0, 0, 0]
    for (let v = top; v < bottom; v++)
      for (let u = left; u < right; u++) {
        if ((data[v * width + u] ?? 0) < bright - paperRange) continue
        const i = (v >> 1) * wide + (u >> 1)
        blues += blue[i] ?? 0
        reds += red[i] ?? 0
        own++
      }
    paper.bright[at] = bright
    paper.blue[at] = blues / Math.max(1, own)
    paper.red[at] = reds / Math.max(1, own)
  }
  return paper
}

/** The paper around a block, with this many blocks on each side of it. */
function paperAround(
  { bright, blue, red }: Paper,
  { across, down }: Unlike,
  at: number,
  reach: number,
) {
  const [u, v] = [at % across, Math.floor(at / across)]
  const [left, right] = [Math.max(0, u - reach), Math.min(across - 1, u + reach)]
  const [top, bottom] = [Math.max(0, v - reach), Math.min(down - 1, v + reach)]
  let most = 0
  for (let y = top; y <= bottom; y++)
    for (let i = y * across + left; i <= y * across + right; i++)
      most = Math.max(most, bright[i] ?? 0)
  let [blues, reds, count] = [0, 0, 0]
  for (let y = top; y <= bottom; y++)
    for (let i = y * across + left; i <= y * across + right; i++) {
      if ((bright[i] ?? 0) < most - paperRange) continue
      blues += blue[i] ?? 0
      reds += red[i] ?? 0
      count++
    }
  return [most, blues / count, reds / count] as const
}

/** The difference between the darkest and the brightest pixel in and around a block. */
function range({ width, height, data }: Planes, x: number, y: number) {
  const room = 3
  let [low, high] = [255, 0]
  const [right, bottom] = [Math.min(width, x + side + room), Math.min(height, y + side + room)]
  for (let v = Math.max(0, y - room); v < bottom; v++)
    for (let i = v * width + Math.max(0, x - room); i < v * width + right; i++) {
      const p = data[i] ?? 0
      if (p < low) low = p
      if (p > high) high = p
    }
  return high - low
}

/** A smaller range is one color. */
const oneColor = 24

/** How much of a place differs. All parts are from 0 to 1. */
export interface Share {
  /** The part of the whole place with at least twice the smallest difference that counts. */
  readonly clear: number
  /** The part of the sharp edges that differs. With a few edges it is 1. */
  readonly edges: number
}

/** From this range of brightness, a block has a sharp edge. */
const sharp = 128
const fewEdges = 12

/** Marks the blocks with a sharp edge in one of the drawings. */
export function sharpEdges(one: Planes, two: Planes, { across, down }: Unlike) {
  const edges = new Uint8Array(across * down)
  for (let v = 0; v < down; v++)
    for (let u = 0; u < across; u++) {
      const [x, y] = [u * side, v * side]
      if (range(one, x, y) >= sharp || range(two, x, y) >= sharp) edges[v * across + u] = 1
    }
  return edges
}

export function shareOf(
  { across, down, blocks }: Unlike,
  sharp: Uint8Array,
  [x, y, w, h]: Box,
  least: number,
): Share {
  let [all, clear, edges, differs] = [0, 0, 0, 0]
  const [right, bottom] = [Math.min(across, (x + w) / side), Math.min(down, (y + h) / side)]
  for (let v = Math.max(0, Math.floor(y / side)); v < bottom; v++)
    for (let u = Math.max(0, Math.floor(x / side)); u < right; u++, all++) {
      const own = blocks[v * across + u] ?? 0
      if (own >= 2 * least) clear++
      if (!sharp[v * across + u]) continue
      edges++
      if (own >= least) differs++
    }
  return { clear: all ? clear / all : 0, edges: edges < fewEdges ? 1 : differs / edges }
}

/** More blocks around a letter say nothing more about its paper. */
const mostReach = 6
/**
 * So many blocks beside and below each other with another brightest color are a new background. In
 * 278,000 words of files that another program saved, no word had such a group.
 */
const groups = [
  [4, 2],
  [3, 3],
] as const

/**
 * Leaves out the places of words, in pixels of the drawing, where one file is drawn with other letters.
 * What stands behind the letters still counts.
 */
export function hideWords(
  found: Unlike,
  one: Planes,
  two: Planes,
  words: readonly Box[],
  scale: number,
) {
  const { across, down, blocks } = found
  const [first, second] = [paperOf(one, found), paperOf(two, found)]
  /** True when the background is the same, whatever the letters on it look like. */
  const samePaper = (at: number, reach: number) => {
    const [a, b] = [paperAround(first, found, at, reach), paperAround(second, found, at, reach)]
    return Math.abs(a[0] - b[0]) < 45 && Math.abs(a[1] - b[1]) < 14 && Math.abs(a[2] - b[2]) < 14
  }
  const newPaper = ([x, y, w, h]: Box, high: number) => {
    // A stroke of a large letter is no background.
    const zoom = Math.max(1, Math.round(scale / 1.7), Math.round(high / 10 / side))
    const [left, top] = [Math.max(0, Math.floor(x / side)), Math.max(0, Math.floor(y / side))]
    const [right, bottom] = [Math.min(across, (x + w) / side), Math.min(down, (y + h) / side)]
    // The rows above each block, with the block itself, that have another paper.
    const rows = new Uint16Array(Math.max(0, Math.ceil(right) - left))
    for (let v = top; v < bottom; v++) {
      const runs = groups.map(() => 0)
      for (let u = left; u < right; u++) {
        const own = samePaper(v * across + u, 0) ? 0 : (rows[u - left] ?? 0) + 1
        rows[u - left] = own
        for (const [i, [wide, tall]] of groups.entries()) {
          const run = own >= tall * zoom ? (runs[i] ?? 0) + 1 : 0
          if (run >= wide * zoom) return true
          runs[i] = run
        }
      }
    }
    return false
  }
  for (const [left, top, wide, high] of words) {
    // The letters of another font can be larger.
    const room = 2 * scale + high / 4
    const [x, y, w, h] = [left - room, top - room, wide + 2 * room, high + 2 * room]
    if (newPaper([x, y, w, h], high)) continue
    // Some paper shows between letters of this height.
    const reach = Math.min(mostReach, Math.max(1, Math.round(high / 2 / side)))
    const [right, bottom] = [Math.min(across, (x + w) / side), Math.min(down, (y + h) / side)]
    for (let v = Math.max(0, Math.floor(y / side)); v < bottom; v++)
      for (let u = Math.max(0, Math.floor(x / side)); u < right; u++) {
        const at = v * across + u
        if (blocks[at] && samePaper(at, reach)) blocks[at] = 0
      }
  }
}

/** Joins the blocks with at least this difference. */
export function spots(found: Unlike, one: Planes, two: Planes, from: number): Spot[] {
  const { across, down } = found
  const blocks = found.blocks.slice()
  const result: Spot[] = []
  const queue: number[] = []
  for (let start = 0; start < blocks.length; start++) {
    if ((blocks[start] ?? 0) < from) continue
    let [left, top, right, bottom, strength, bare, core] = [across, down, 0, 0, 0, 0, 0]
    queue.push(start)
    for (let at = queue.pop(); at !== undefined; at = queue.pop()) {
      const own = blocks[at] ?? 0
      if (own < from) continue
      blocks[at] = 0
      const x = at % across
      const y = (at - x) / across
      if (own > strength) core = at
      strength = Math.max(strength, own)
      if (own > bare)
        if (Math.min(range(one, x * side, y * side), range(two, x * side, y * side)) < oneColor)
          bare = own
      left = Math.min(left, x)
      right = Math.max(right, x)
      top = Math.min(top, y)
      bottom = Math.max(bottom, y)
      for (let j = Math.max(0, y - 1); j <= Math.min(down - 1, y + 1); j++)
        for (let i = Math.max(0, x - 1); i <= Math.min(across - 1, x + 1); i++)
          if ((blocks[j * across + i] ?? 0) >= from) queue.push(j * across + i)
    }
    const [x, y] = [left * side, top * side]
    result.push({
      box: [
        x,
        y,
        Math.min(one.width, (right + 1) * side) - x,
        Math.min(one.height, (bottom + 1) * side) - y,
      ],
      strength,
      bare,
      core: [(core % across) * side, Math.floor(core / across) * side, side, side],
    })
  }
  return result
}

/** The brightness of a part of a drawing that begins between two pixels. */
function between(
  { width, height, data }: Planes,
  x: number,
  y: number,
  wide: number,
  high: number,
) {
  const part = new Uint8Array(wide * high)
  const [left, top] = [Math.floor(x), Math.floor(y)]
  const [right, below] = [x - left, y - top]
  const column = (u: number) => Math.max(0, Math.min(width - 1, left + u))
  const row = (v: number) => Math.max(0, Math.min(height - 1, top + v)) * width
  for (let v = 0, i = 0; v < high; v++) {
    const [one, two] = [row(v), row(v + 1)]
    for (let u = 0; u < wide; u++, i++) {
      const [a, b] = [column(u), column(u + 1)]
      const upper = (data[one + a] ?? 0) * (1 - right) + (data[one + b] ?? 0) * right
      const lower = (data[two + a] ?? 0) * (1 - right) + (data[two + b] ?? 0) * right
      part[i] = upper * (1 - below) + lower * below + 0.5
    }
  }
  return part
}

/** The brightness of each column of a place and of `room` more columns on both sides, or of rows. */
function profile({ width, height, data }: Planes, [x, y, w, h]: Box, room: number, rows = false) {
  const result = new Float32Array((rows ? h : w) + 2 * room)
  const [left, top] = rows ? [x, y - room] : [x - room, y]
  const [wide, high] = rows ? [w, result.length] : [result.length, h]
  for (let v = 0; v < high; v++) {
    const row = Math.max(0, Math.min(height - 1, top + v)) * width
    for (let u = 0; u < wide; u++) {
      const to = rows ? v : u
      result[to] = (result[to] ?? 0) + (data[row + Math.max(0, Math.min(width - 1, left + u))] ?? 0)
    }
  }
  return result
}

/** The boxes of words are rounded. The best move is at most this many pixels away from theirs. */
const nearMove = 4
/** The move that lays one profile on the other one, which has no more places at its sides. */
function bestMove(one: Float32Array, two: Float32Array, guess: number) {
  const room = (one.length - two.length) / 2
  let [best, least] = [guess, Number.POSITIVE_INFINITY]
  for (let step = -2 * nearMove; step <= 2 * nearMove; step++) {
    const move = guess + step / 2
    let sum = 0
    for (let i = 0; i < two.length; i++) {
      const at = i + room - move
      const from = Math.floor(at)
      const share = at - from
      const own = (one[from] ?? 0) * (1 - share) + (one[from + 1] ?? 0) * share
      sum += Math.abs(own - (two[i] ?? 0))
    }
    if (sum < least) [best, least] = [move, sum]
  }
  return best
}

/**
 * The largest difference in a place of two large drawings when the words of the first one are laid
 * on those of the second one. They moved by about this many pixels.
 */
export function strongestMoved(one: Planes, two: Planes, box: Box, guess: Move) {
  // Parts of letters that come in from outside of the place may not be drawn.
  const room = Math.ceil(Math.max(Math.abs(guess[0]), Math.abs(guess[1]))) + nearMove + 1
  const [left, top] = [Math.floor(box[0]) + room, Math.floor(box[1]) + room]
  const [wide, high] = [Math.ceil(box[2]) - 2 * room, Math.ceil(box[3]) - 2 * room]
  if (wide < side || high < side) return 255
  const place: Box = [left, top, wide, high]
  const exact = (move: number, rows: boolean) =>
    bestMove(profile(one, place, room, rows), profile(two, place, 0, rows), move)
  const [right, below] = [exact(guess[0], false), exact(guess[1], true)]
  const part = (from: Planes, x: number, y: number) =>
    softened({
      ...turned(from, 0, wide, high, [Math.round(x), Math.round(y)]),
      data: between(from, x, y, wide, high),
    })
  const moved = unlike(part(one, left - right, top - below), part(two, left, top), 2)
  return strongest(moved, [0, 0, wide, high])
}

/** A drawing that is turned clockwise by quarters and gets this size. */
export function turned(
  planes: Planes,
  quarters: number,
  width: number,
  height: number,
  [right, below]: Move = [0, 0],
): Planes {
  const plane = (
    from: Uint8Array,
    w: number,
    h: number,
    wide: number,
    high: number,
    [dx, dy]: readonly [number, number],
  ) => {
    const to = new Uint8Array(wide * high)
    for (let y = 0, i = 0; y < high; y++)
      for (let x = 0; x < wide; x++, i++) {
        const u =
          quarters === 1 ? y : quarters === 2 ? wide - 1 - x : quarters === 3 ? w - 1 - y : x
        const v =
          quarters === 1 ? wide - 1 - x : quarters === 2 ? high - 1 - y : quarters === 3 ? x : y
        // The width is exact, and the last row can be a part of a pixel.
        const across = Math.max(0, Math.min(w - 1, u + dx))
        const down = Math.max(0, Math.min(h - 1, v + dy))
        to[i] = from[down * w + across] ?? 0
      }
    return to
  }
  const { width: w, height: h } = planes
  const colors = [Math.trunc(right / 2), Math.trunc(below / 2)] as const
  const small = [half(w), half(h), half(width), half(height), colors] as const
  return {
    width,
    height,
    data: plane(planes.data, w, h, width, height, [right, below]),
    blue: plane(planes.blue, ...small),
    red: plane(planes.red, ...small),
  }
}
