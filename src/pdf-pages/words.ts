import type { Area } from '../readers/pdf/pixels.ts'
import { bound } from '../readers/pdf/syntax.ts'

interface Box {
  left: number
  right: number
  top: number
  bottom: number
}
export interface Letter extends Box {
  dx: number
  dy: number
  start: number
  end: number
  base: number
  size: number
  space: number
  text: string
}
export function union(a: Box, b: Box) {
  a.left = Math.min(a.left, b.left)
  a.top = Math.min(a.top, b.top)
  a.right = Math.max(a.right, b.right)
  a.bottom = Math.max(a.bottom, b.bottom)
}
type Word = [text: string, x: number, y: number, width: number, height: number]
const rtl = /[\u05d0-\u05f4\u0620-\u064a\u066e-\u06d5\u0750-\u077f\ufb1d-\ufdff\ufe70-\ufefc]/u
const byPosition = (a: Letter, b: Letter) => a.start - b.start
const angle = (a: Letter) => Math.round((Math.atan2(a.dy, a.dx) * 90) / Math.PI)

// Start in visual order. Reverse the opposite-direction runs before reversing
// the whole line. Keep a glyph's Unicode sequence (including ligatures) intact.
function logical<T extends string | Letter>(parts: T[]) {
  const text = (p: T | undefined) => (typeof p === 'string' ? p : (p?.text ?? ''))
  let balance = 0
  for (const part of parts) balance += rtl.test(text(part)) ? 1 : /\p{L}/u.test(text(part)) ? -1 : 0
  const reverse = balance > 0 || (rtl.test(text(parts[0])) && rtl.test(text(parts.at(-1))))
  let start = 0
  for (let i = 0; i <= parts.length; i++) {
    if (i < parts.length && rtl.test(text(parts[i])) !== reverse) continue
    for (let l = start, r = i - 1; l < r; l++, r--) {
      const t = parts[l],
        u = parts[r]
      if (t && u) {
        parts[l] = u
        parts[r] = t
      }
    }
    start = i + 1
  }
  return reverse ? parts.reverse() : parts
}

function duplicate(a: Letter, b: Letter) {
  return (
    Math.abs(a.start - b.start) < 0.08 * b.size &&
    Math.abs(a.base - b.base) < 0.08 * b.size &&
    Math.abs(a.end - b.end) < 0.08 * b.size &&
    a.text === b.text
  )
}

// A single ActualText span can supply several words. Divide its box along the baseline.
function parts(a: Letter) {
  const text = a.text.replace(/[ﬀ-ﬆ\ufb50-\ufdff\ufe70-\ufefc]/gu, (c) => c.normalize('NFKC'))
  if (!/\s/u.test(text)) {
    a.text = text
    return [a]
  }
  let offset = 0
  const unit = (a.end - a.start) / text.length
  return text.split(/(\s+)/u).map((part) => {
    const start = a.start + offset * unit
    offset += part.length
    if (!part || /^\s/u.test(part)) return undefined
    const end = a.start + offset * unit
    const b = { ...a, text: part, start, end }
    if (a.dx === 1) {
      b.left = Math.max(a.left, start)
      b.right = Math.min(a.right, end)
      if (b.right <= b.left) return undefined
    }
    return b
  })
}
function words(letters: Letter[], mixed = false) {
  let clusters: string[] = []
  function finish() {
    if (!last || !rtl.test(last.text)) return
    let suffix = ''
    if (/[.,!?]$/u.test(last.text)) suffix = clusters.pop() ?? ''
    last.text = logical(clusters).join('') + suffix
  }
  const result: Letter[] = []
  let last: Letter | undefined, previous: Letter | undefined
  let tracking = 0
  for (let i = 0; i < letters.length; i++) {
    const a = letters[i]
    if (!a) continue
    // TeX can place a spacing accent over the following letter.
    const next = letters[i + 1]
    const accent = a.text.length === 1 ? '´¨ˇˆ˜˙˘˚'.indexOf(a.text) : -1
    if (
      accent >= 0 &&
      next &&
      /^\p{L}$/u.test(next.text) &&
      Math.abs(next.base - a.base) < 0.35 * a.size &&
      Math.abs(next.start + next.end - a.start - a.end) < 0.4 * a.size
    ) {
      next.text += '\u0301\u0308\u030c\u0302\u0303\u0307\u0306\u030a'[accent]
      union(next, a)
      continue
    }
    if (previous && duplicate(previous, a)) continue
    previous = a
    for (const b of parts(a)) {
      if (!b) {
        if (mixed) finish()
        last = undefined
        continue
      }
      if (last && last.dx * b.dx + last.dy * b.dy > 0.985) {
        // Project the next origin onto the tangent at the previous letter.
        const dot = last.dx * b.dx + last.dy * b.dy
        const cross = last.dx * b.dy - last.dy * b.dx
        const rise = Math.abs(b.base * dot + b.start * cross - last.base)
        const gap = b.start * dot - b.base * cross - last.end - last.space
        const same = Math.abs(last.size - b.size) < 0.1 * b.size
        const small =
          b.size < 0.87 * last.size &&
          b.size > 0.35 * last.size &&
          rise > 0.16 * last.size &&
          rise < 0.64 * last.size &&
          Math.abs(gap) < 0.065 * last.size
        const curved = Math.abs(cross) > 0.001 && gap < 1.25 * b.size && /^\p{Lu}$/u.test(b.text)
        // A repeated gap between individual letters can be tracking set with TJ.
        const tracked =
          gap >= 0.1 * b.size &&
          gap < 0.4 * b.size &&
          /^\p{L}$/u.test(b.text) &&
          ((/^\p{L}$/u.test(last.text) &&
            next &&
            Math.abs(next.base - b.base) < 0.05 * b.size &&
            Math.abs(next.start - b.end - gap) < 0.02 * b.size &&
            /^\p{L}$/u.test(next.text)) ||
            (last.text.length > 1 && Math.abs(tracking - gap) < 0.02 * b.size))
        if (
          small ||
          (same &&
            rise < 0.15 * b.size &&
            (gap < 0.1 * b.size || tracked || curved) &&
            gap > -0.2 * b.size)
        ) {
          last.text += b.text
          bound(last.text.length <= 8192)
          if (mixed) clusters.push(b.text)
          if (cross && !small) {
            last.start = last.start * dot + last.base * cross
            last.base = b.base
            last.dx = b.dx
            last.dy = b.dy
          }
          last.end = b.end
          tracking = tracked ? gap : 0
          last.space = b.space
          union(last, b)
          continue
        }
      }
      tracking = 0
      if (mixed) {
        finish()
        clusters = [b.text]
      }
      result.push(b)
      last = b
    }
  }
  if (mixed) finish()
  return result
}

// Find a gutter shared by several lines. A heading across it ends the current columns.
function columns(rows: Letter[][], depth = 0): Letter[][] {
  if (rows.length < 2 || depth === 3) return rows
  // Keep rows of numbers together, including invoice lines and their headings.
  let numericRows = 0
  for (const row of rows) {
    let numbers = 0
    for (const word of row) if (/\d/u.test(word.text)) numbers++
    if (numbers >= 2 && numbers * 3 >= row.length) numericRows++
  }
  if (numericRows >= rows.length * 0.4) return rows
  let left = Infinity,
    right = -Infinity
  for (const row of rows)
    for (const w of row) {
      left = Math.min(left, w.start)
      right = Math.max(right, w.end)
    }
  const unit = (right - left) / 128
  if (!(unit > 0)) return rows
  const votes = new Int32Array(129)
  for (const row of rows) {
    let end = -Infinity
    for (const w of row) {
      if (end !== -Infinity && w.start - end > 1.1 * w.size) {
        const i = Math.ceil((end - left) / unit),
          j = Math.floor((w.start - left) / unit)
        if (i <= j) {
          votes[i] = (votes[i] ?? 0) + 1
          votes[j + 1] = (votes[j + 1] ?? 0) - 1
        }
      }
      end = Math.max(end, w.end)
    }
  }
  let best = 0,
    cut = 0,
    n = 0
  for (let i = 0; i < 128; i++) {
    n += votes[i] ?? 0
    if (
      i >= 20 &&
      i <= 108 &&
      (n > best || (n === best && Math.abs(i - 64) < Math.abs(cut - 64)))
    ) {
      best = n
      cut = i
    }
  }
  if (best < Math.max(2, rows.length * 0.18)) return rows
  const x = left + unit * cut
  const out: Letter[][] = []
  let a: Letter[][] = [],
    b: Letter[][] = []
  function flush() {
    for (const side of [a, b]) for (const row of columns(side, depth + 1)) out.push(row)
    a = []
    b = []
  }
  for (const row of rows) {
    if (row.some((w) => w.start < x && w.end > x)) {
      flush()
      out.push(row)
    } else {
      const l = row.filter((w) => w.start < x),
        r = row.slice(l.length)
      if (l.length) a.push(l)
      if (r.length) b.push(r)
    }
  }
  flush()
  return out
}

export function lines(letters: Letter[], region: Area, warn: (message: string) => void) {
  let count = 0,
    mixed = false
  for (const a of letters) {
    count += a.text.length
    mixed ||= rtl.test(a.text)
  }
  bound(count <= 200000)
  const runs = mixed ? letters : words(letters)
  const groups = new Map<number, Letter[]>()
  for (const w of runs) {
    const key = angle(w)
    const group = groups.get(key)
    if (group) group.push(w)
    else groups.set(key, [w])
  }
  const result: Word[][] = []
  for (const [, group] of [...groups].sort(
    ([a, u], [b, v]) =>
      v.length * (b ? 1 : 2) - u.length * (a ? 1 : 2) || Math.abs(a) - Math.abs(b),
  )) {
    group.sort((a, b) => a.base - b.base || a.start - b.start)
    const rows: Letter[][] = []
    let first: Letter | undefined
    for (const w of group) {
      if (!first || Math.abs(w.base - first.base) > 0.5 * Math.max(first.size, w.size)) {
        rows.push([w])
        first = w
      } else rows.at(-1)?.push(w)
    }
    for (const row of rows) row.sort(byPosition)
    for (const row of columns(
      mixed ? rows.map((r) => words(r, true)).filter((r) => r.length) : rows,
    )) {
      if (mixed && row.some((a) => rtl.test(a.text))) {
        warn('Check mixed right-to-left text. Word order follows positions.')
        logical(row)
      }
      const line: Word[] = []
      let last: Letter | undefined
      for (const w of row) {
        if (last && duplicate(last, w)) continue
        last = w
        const x = Math.min(region.x + region.width - 1, Math.round(w.left)),
          y = Math.min(region.y + region.height - 1, Math.round(w.top))
        line.push([
          w.text,
          x - region.x,
          y - region.y,
          Math.max(1, Math.round(w.right) - x),
          Math.max(1, Math.round(w.bottom) - y),
        ])
      }
      result.push(line)
    }
  }
  return result
}
