import type { Area } from '../engine/types.ts'
import type { Placed } from './direction.ts'

/** A straight line of the drawing, or an edge of a filled area. */
export interface Rule {
  /** Row of a horizontal line, column of a vertical one. */
  readonly at: number
  readonly from: number
  readonly to: number
}

/** An upright page in gray, one byte for each pixel. */
export interface Plane {
  readonly width: number
  readonly height: number
  readonly data: Uint8Array
}

export interface Rules {
  readonly across: readonly Rule[]
  readonly down: readonly Rule[]
}

/** Shorter lines are letters, or the marks of a chart. */
const leastAcross = 28
const leastDown = 16
/** Pieces of a line between two crossings. The feet of letters are shorter. */
const leastPiece = { across: 12, down: 10 }
/** A break between two pieces of a line, such as a crossing or a gap of a dashed line. */
const mostBreak = 6
/** The two edges of one thin line. */
const thickness = 4
/** A photo or a chart has thousands of edges. Only its long ones can belong to a table. */
const mostRules = 6000

/**
 * Find lines by the step in brightness between two neighboring rows or columns. `least` is the
 * smallest step that counts: low for a drawing, where paper has one color, and higher for a scan.
 */
export function rulesOf(plane: Plane, words: readonly Placed[], least: number): Rules {
  const { width, height, data } = plane
  const heights = words.map((word) => word.height).sort((a, b) => a - b)
  const usual = heights[heights.length >> 1] ?? 0
  // The strokes of letters below each other can join, but none of them is as long as a word is high,
  // and there are gaps between them. The lines between small rows are short, and nearly touch.
  const long = (rules: Rule[], shortest: number) =>
    merged(rules)
      .filter(({ from, to, longest, covered }) => {
        const length = to - from
        const isWhole = length > 3 * usual && covered > 0.8 * length
        return length >= shortest && (isWhole || longest > 1.05 * usual)
      })
      .map(({ at, from, to }): Rule => ({ at, from, to }))
  // The feet and strokes of letters are no lines of a table. They stay inside of words.
  const inWord = inside(words)
  const across = scan(data, width, height, 1, width, least, leastPiece.across)
  const down = scan(data, height, width, width, 1, least, leastPiece.down)
  return {
    across: long(
      across.filter(({ at, from, to }) => !inWord(from, to, at, at)),
      leastAcross,
    ),
    down: long(
      down.filter(({ at, from, to }) => {
        if (inWord(at, at, from, to)) return false
        // The stroke of a "p" can run into the one of a "b" in the next line.
        const middle = (from + to) / 2
        const joined = to - from < 2.2 * usual
        return !(joined && inWord(at, at, from, middle) && inWord(at, at, middle, to))
      }),
      leastDown,
    ),
  }
}

/** Whether a rectangle lies inside of a word. */
function inside(words: readonly Placed[]) {
  const size = 32
  const rows = new Map<number, Placed[]>()
  for (const word of words)
    for (let row = Math.floor(word.y / size); row <= (word.y + word.height) / size; row++) {
      const list = rows.get(row)
      if (list) list.push(word)
      else rows.set(row, [word])
    }
  return (left: number, right: number, top: number, bottom: number) =>
    !!rows
      .get(Math.floor((top + bottom) / 2 / size))
      ?.some(
        ({ x, y, width, height }) =>
          left >= x - 1 && right <= x + width + 1 && top >= y - 1 && bottom <= y + height + 1,
      )
}

/**
 * Runs of equal steps between line `i` and `i + 1`. `along` leads to the next pixel of a line and
 * `apart` to the same pixel of the next line.
 */
function scan(
  data: Uint8Array,
  length: number,
  count: number,
  along: number,
  apart: number,
  least: number,
  shortest: number,
): Rule[] {
  const found: Rule[] = []
  for (let line = 0; line + 1 < count; line++) {
    let at = line * apart
    let start = -1
    let end = -1
    let sign = 0
    for (let i = 0; i < length; i++, at += along) {
      const step = (data[at + apart] ?? 0) - (data[at] ?? 0)
      if (step < least && step > -least) continue
      const now = step > 0 ? 1 : -1
      if (start >= 0 && now === sign && i === end + 1) {
        end = i
        continue
      }
      if (start >= 0 && end - start >= shortest)
        found.push({ at: line + 1, from: start, to: end + 1 })
      start = i
      end = i
      sign = now
    }
    if (start >= 0 && end - start >= shortest)
      found.push({ at: line + 1, from: start, to: end + 1 })
  }
  if (found.length <= mostRules) return found
  return found.sort((a, b) => b.to - b.from - (a.to - a.from)).slice(0, mostRules)
}

/** The edges of one line become one, and pieces of a dashed line join. */
function merged(
  rules: Rule[],
): readonly (Rule & { readonly longest: number; readonly covered: number })[] {
  rules.sort((a, b) => a.at - b.at || a.from - b.from)
  const kept: {
    at: number
    first: number
    from: number
    to: number
    longest: number
    covered: number
  }[] = []
  for (const { at, from, to } of rules) {
    let joined = false
    for (let i = kept.length - 1; i >= 0; i--) {
      const last = kept[i]
      if (!last || at - last.first > thickness) break
      const overlap = Math.min(to, last.to) - Math.max(from, last.from)
      if (overlap < -mostBreak) continue
      last.covered += Math.max(
        0,
        Math.min(last.from, to) - from,
        to - Math.max(last.to, from),
      )
      // A long line and a short one at its side stay apart, such as a box on a rule.
      last.from = Math.min(last.from, from)
      last.to = Math.max(last.to, to)
      last.at = (last.first + at) / 2
      last.longest = Math.max(last.longest, to - from)
      joined = true
      break
    }
    if (!joined)
      kept.push({ at, first: at, from, to, longest: to - from, covered: to - from })
  }
  return kept
}

export interface Style {
  /** The usual brightness behind the letters. */
  readonly paper: number
  /** Share of the box that the letters fill. Bold letters fill more. */
  readonly ink: number
}

/** How a line of words is printed. */
export function styleOf({ width, height, data }: Plane, words: readonly Area[]): Style {
  const counts = new Uint32Array(256)
  let all = 0
  for (const word of words) {
    const right = Math.min(width, Math.ceil(word.x + word.width))
    const bottom = Math.min(height, Math.ceil(word.y + word.height))
    for (let y = Math.max(0, Math.floor(word.y)); y < bottom; y++)
      for (let x = Math.max(0, Math.floor(word.x)); x < right; x++) {
        const shade = data[y * width + x] ?? 0
        counts[shade] = (counts[shade] ?? 0) + 1
        all++
      }
  }
  let paper = 255
  for (let shade = 0; shade < 256; shade++)
    if ((counts[shade] ?? 0) > (counts[paper] ?? 0)) paper = shade
  // The sum of the differences counts the gray edges of thin letters by their share.
  let ink = 0
  for (let shade = 0; shade < 256; shade++) ink += Math.abs(shade - paper) * (counts[shade] ?? 0)
  return { paper, ink: all ? ink / all / Math.max(64, paper > 127 ? paper : 255 - paper) : 0 }
}
