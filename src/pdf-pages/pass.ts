import type { Area } from '../engine/types.ts'
import type { Matrix } from '../readers/pdf/pages.ts'
import { bound, type Lexer, space } from '../readers/pdf/syntax.ts'
import { type Room, reaches } from './path.ts'

const white = 1
const digit = 2
const path = 3
const paint = 4
const style = 5
/** What a byte begins. All of these commands take plain numbers. */
const kinds = new Uint8Array(256)
/** How many numbers a path command has. */
const sizes = new Uint8Array(256)
for (let i = 0; i < 256; i++) if (space(i)) kinds[i] = white
for (const c of '0123456789+-.') kinds[c.charCodeAt(0)] = digit
for (const [c, size] of Object.entries({ m: 2, l: 2, c: 6, v: 4, y: 4, h: 0 })) {
  kinds[c.charCodeAt(0)] = path
  sizes[c.charCodeAt(0)] = size
}
for (const c of 'SsfFnBb') kinds[c.charCodeAt(0)] = paint
for (const c of 'wJjMigGkK') kinds[c.charCodeAt(0)] = style
/** Longer numbers go through the usual reader, which knows what is too large. */
const mostWhole = 6
const mostDigits = 15
const powers = Float64Array.from({ length: mostDigits + 1 }, (_, i) => 10 ** i)
/** Commands before other work can have a turn. */
const most = 4096

/** Coordinates of `mostWhole` digits stay in the range that `point` allows. */
const isUsual = ([a, b, c, d, e, f]: Matrix) =>
  Math.max(
    (Math.abs(a) + Math.abs(c)) * 10 ** mostWhole + Math.abs(e),
    (Math.abs(b) + Math.abs(d)) * 10 ** mostWhole + Math.abs(f),
  ) < 1e10

/**
 * Pass over whole paths and their colors, which say nothing about the words of a page. A map has
 * millions of these numbers. They are only looked at, with the same limits as usual. The reader
 * stands in an open path. `lex` moves behind the last path that ends without a clip. The result is
 * the place where something else comes, and until there the commands need the usual way.
 */
export function passPaths(lex: Lexer, m: Matrix, room: Room, dense: boolean) {
  const { b, budget } = lex
  const end = b.length
  let p = lex.p
  if (!isUsual(m)) return p
  let open = true
  // Numbers since the last command, and the values and the lines of a map so far.
  let n = 0,
    tokens = 0,
    lines = 0
  let done = p,
    doneTokens = 0,
    doneLines = 0
  for (let count = 0; count < most || open; ) {
    while (p < end && kinds[Number(b[p])] === white) p++
    if (p >= end) break
    let c = Number(b[p]),
      q = p + 1
    const kind = kinds[c]
    if (kind === digit) {
      if (c === 43 || c === 45) c = Number(b[q++])
      const start = q - 1
      while (c >= 48 && c <= 57) c = Number(b[q++])
      let digits = q - 1 - start
      if (digits > mostWhole) break
      if (c === 46) {
        const from = q
        c = Number(b[q++])
        while (c >= 48 && c <= 57) c = Number(b[q++])
        digits += q - 1 - from
      }
      if (!digits || digits > mostDigits || kinds[c] !== white || ++n > 6) break
      p = q
      continue
    }
    let isPath = kind === path && sizes[c] === n
    if (c === 114 && b[q] === 101 && n === 4) {
      // A rectangle, "re".
      isPath = true
      q++
    }
    const isColor = kind === style || ((c === 114 || c === 82) && (b[q] === 103 || b[q] === 71))
    if (isColor && kind !== style) q++
    if (kind === paint && b[q] === 42) q++
    if (!(isPath || isColor || kind === paint) || kinds[Number(b[q])] !== white) break
    if (isPath) open = true
    else if (kind === paint) open = false
    // A map has a limit of its own for lines.
    if (dense && c === 108) lines++
    else tokens += n + 1
    n = 0
    p = q
    count++
    if (!open) {
      done = p
      doneTokens = tokens
      doneLines = lines
    }
  }
  budget.charge(done - lex.p)
  budget.tokens -= doneTokens
  room.lines -= doneLines
  bound(budget.tokens >= 0 && room.lines >= 0)
  lex.p = done
  return p
}

/**
 * Pass over the rest of a path that starts at `startX` and `startY`, if it lies outside of the drawn
 * part. Then `lex` moves to the command that paints it, and the result is undefined. Otherwise
 * nothing changes, and the result is the place where the path ends or becomes a clip.
 */
export function passOutside(
  lex: Lexer,
  m: Matrix,
  startX: number,
  startY: number,
  region: Area,
  pen: number,
  room: Room,
  dense: boolean,
) {
  const { b, budget } = lex
  const end = b.length
  let p = lex.p
  if (!isUsual(m)) return p
  let n = 0,
    tokens = 0,
    lines = 0
  // The box of all points and control points. A curve stays inside of them.
  let left = Infinity,
    low = Infinity,
    right = -Infinity,
    high = -Infinity
  for (;;) {
    while (p < end && kinds[Number(b[p])] === white) p++
    if (p >= end) return p
    let c = Number(b[p]),
      q = p + 1
    const kind = kinds[c]
    if (kind === digit) {
      const negative = c === 45
      if (negative || c === 43) c = Number(b[q++])
      const start = q - 1
      let value = 0
      for (; c >= 48 && c <= 57; c = Number(b[q++])) value = value * 10 + c - 48
      let digits = q - 1 - start
      if (digits > mostWhole) return p
      if (c === 46) {
        const from = q
        for (c = Number(b[q++]); c >= 48 && c <= 57; c = Number(b[q++])) value = value * 10 + c - 48
        const places = q - 1 - from
        digits += places
        if (digits > mostDigits) return p
        value /= Number(powers[places])
      }
      if (!digits || kinds[c] !== white || ++n > 6) return p
      if (negative) value = -value
      if (n & 1) {
        if (value < left) left = value
        if (value > right) right = value
      } else {
        if (value < low) low = value
        if (value > high) high = value
      }
      p = q
      continue
    }
    // Text and colors begin with the same letters, as in BT and sc.
    if (kind === paint && !n && kinds[Number(b[b[q] === 42 ? q + 1 : q])] === white) break
    if (kind !== path || sizes[c] !== n || kinds[Number(b[q])] !== white) return p
    if (dense && c === 108) lines++
    else tokens += n + 1
    n = 0
    p = q
  }
  let l = startX,
    t = startY,
    r = l,
    u = t
  if (left <= right) {
    const [ax, ay, bx, by, e, f] = m
    const x = (ax * (left + right) + bx * (low + high)) / 2 + e,
      y = (ay * (left + right) + by * (low + high)) / 2 + f
    const w = (Math.abs(ax) * (right - left) + Math.abs(bx) * (high - low)) / 2,
      h = (Math.abs(ay) * (right - left) + Math.abs(by) * (high - low)) / 2
    l = Math.min(l, x - w)
    t = Math.min(t, y - h)
    r = Math.max(r, x + w)
    u = Math.max(u, y + h)
  }
  if (reaches(l, t, r, u, region, pen)) return p
  budget.charge(p - lex.p)
  budget.tokens -= tokens
  room.lines -= lines
  bound(budget.tokens >= 0 && room.lines >= 0)
  lex.p = p
  return
}
