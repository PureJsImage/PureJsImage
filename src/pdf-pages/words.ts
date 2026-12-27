import type { Area } from '../readers/pdf/pixels.ts'
import { bound } from '../readers/pdf/syntax.ts'
import { columns } from './columns.ts'
import { missingIn } from './form-rows.ts'
import { clippedWords, emptyPlaces, firstGlyph, invisibleWords } from './paint-order.ts'
import { alignRows } from './slope.ts'

interface Box {
  left: number
  right: number
  top: number
  bottom: number
}
export interface Letter extends Box {
  glyphNumber?: number
  dx: number
  dy: number
  start: number
  end: number
  /** End of the first glyph, before the word grows. */
  firstEnd?: number | undefined
  base: number
  size: number
  raised: boolean
  rowBase?: number
  sharedBox?: boolean
  /** A clip hides a part. */
  cut?: boolean
  /** A rectangular clip cuts into the letter. Adjacent stripes can restore it. */
  trimmed?: boolean
  invisible?: boolean
  space: number
  text: string
  /** How sure a reader of the picture is. Stored words have none. */
  confidence?: number | undefined
  shapeWarning?: string | undefined
}
export function union(a: Box, b: Box) {
  a.left = Math.min(a.left, b.left)
  a.top = Math.min(a.top, b.top)
  a.right = Math.max(a.right, b.right)
  a.bottom = Math.max(a.bottom, b.bottom)
}
export type Word = [text: string, x: number, y: number, width: number, height: number]
const rtl = /[\u05d0-\u05f4\u0620-\u064a\u066e-\u06d5\u0750-\u077f\ufb1d-\ufdff\ufe70-\ufefc]/u
const byPosition = (a: Letter, b: Letter) => a.start - b.start
function angle(a: Letter) {
  const key = Math.round((Math.atan2(a.dy, a.dx) * 90) / Math.PI)
  return key === -90 ? 90 : key
}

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

function duplicate(a: Letter, b: Letter, whole = false) {
  const offset = (whole && b.text.length > 1 ? 0.11 : 0.08) * b.size
  return (
    // Adjacent digits in compressed text can be closer than the overprint tolerance.
    Math.abs(a.start - b.start) <= Math.abs(b.end - b.start) * 0.5 &&
    Math.abs(a.start - b.start) < offset &&
    Math.abs(a.base - b.base) < 0.08 * b.size &&
    Math.abs(a.end - b.end) < offset &&
    a.text === b.text
  )
}

// A single ActualText span can supply several words. Divide its box along the baseline.
function parts(a: Letter) {
  const text = a.text
  let offset = 0
  const unit = (a.end - a.start) / text.length
  // Count the thin space when locating later words, then omit it from the number.
  const chunks = text.match(/\s+|(?:\S|(?<=[+−\d-])[\u2009\u202f](?=[\d%]))+/gu) ?? []
  // A replacement already has logical order. Place its words in visual order.
  if (rtl.test(text)) logical(chunks)
  return chunks.map((part) => {
    const start = a.start + offset * unit
    offset += part.length
    if (!part || /^\s/u.test(part)) return undefined
    const end = a.start + offset * unit
    const b = { ...a, text: part.replace(/[\u2009\u202f]/gu, ''), start, end }
    if (a.dx === 1 && !a.sharedBox) {
      b.left = Math.max(a.left, start)
      b.right = Math.min(a.right, end)
      if (b.right <= b.left) return undefined
    }
    return b
  })
}
// A repeated gap can be part of a number. Two digits alone can just as well be
// labels in a drawing. Look for the same spacing on a third character.
function spacedNumber(
  last: Letter,
  b: Letter,
  next: Letter | undefined,
  gap: number,
  tracking: number,
) {
  const size = b.size
  if (!/^[\d.]$/u.test(b.text) || b.end - b.start > 0.65 * size) return false
  if (tracking && Math.abs(tracking - gap) < 0.02 * size && /\d\.?$/u.test(last.text))
    return b.text !== '.' || (!!next && /^\d$/u.test(next.text))
  if (
    !next ||
    !/^\d$/u.test(last.text) ||
    last.end - last.start > 0.65 * size ||
    Math.abs(next.base - b.base) >= 0.05 * size ||
    Math.abs(next.size - size) >= 0.05 * size ||
    Math.abs(next.start - b.end - gap) >= 0.02 * size
  )
    return false
  if (b.text === '.') return /^\d$/u.test(next.text)
  return next.text === '.' || (gap < 0.2 * size && /^[\d\p{Script=Han}]$/u.test(next.text))
}

function words(letters: Letter[], warn: (message: string) => void, mixed = false) {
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
    const next = letters[i + 1]
    if (a.text === ' ') {
      // A right-to-left run can leave spaces under a number drawn over it.
      if (mixed && last && /\d\.?$/u.test(last.text)) {
        while (letters[i + 1]?.text === ' ') i++
        const after = letters[i + 1]
        if (
          after &&
          a.start < last.end &&
          Math.abs(after.start - last.end) < 0.02 * last.size &&
          Math.abs(after.base - last.base) < 0.02 * last.size &&
          /^[\d.]$/u.test(after.text)
        )
          continue
      }
      if (mixed) finish()
      last = undefined
      previous = undefined
      tracking = 0
      continue
    }
    if (
      last &&
      next &&
      (a.text === '\u2009' || a.text === '\u202f') &&
      /[+−\d-]$/u.test(last.text) &&
      /^[\d%]/u.test(next.text) &&
      Math.abs(a.start - last.end) < 0.1 * a.size &&
      Math.abs(next.start - a.end) < 0.1 * a.size &&
      Math.abs(a.base - last.base) < 0.1 * a.size &&
      Math.abs(next.base - a.base) < 0.1 * a.size
    ) {
      last.end = a.end
      continue
    }
    // The accent can come before or after the letter it covers.
    const marks = '\u0301\u0308\u030c\u0302\u0303\u0307\u0306\u030a\u0300\u0327\u0304\u030b'
    const accent = a.text.length === 1 ? '´¨ˇˆ˜˙˘˚`¸¯˝'.indexOf(a.text) : -1
    const mark =
      accent >= 0
        ? marks[accent]
        : a.text.length === 1 && a.text.charCodeAt(0) >= 768 && marks.includes(a.text) && a.text
    if (
      mark &&
      last &&
      /\p{L}$/u.test(last.text) &&
      Math.abs(last.base - a.base) < 0.35 * a.size &&
      Math.abs(last.end - a.end) < (accent < 0 ? 0.2 : 0.1) * a.size
    ) {
      last.text = (last.text.replace(/ı$/u, 'i') + mark).normalize('NFC')
      bound(last.text.length <= 8192)
      union(last, a)
      continue
    }
    if (
      mark &&
      next &&
      /^\p{L}$/u.test(next.text) &&
      Math.abs(next.base - a.base) < 0.35 * a.size &&
      Math.abs(next.start + next.end - a.start - a.end) < 0.4 * a.size
    ) {
      next.text = ((next.text === 'ı' ? 'i' : next.text) + mark).normalize('NFC')
      union(next, a)
      continue
    }
    if (mark) warn('Check an unattached accent in the drawing.')
    if (previous && duplicate(previous, a)) continue
    const wasRaised = previous?.raised
    previous = a
    const split = /\s/u.test(a.text) ? parts(a) : undefined
    for (let j = 0; j < (split?.length ?? 1); j++) {
      const b = split ? split[j] : a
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
        const distance = b.start * dot - b.base * cross - last.end
        // A writer can cancel character spacing with TJ, for example after
        // the dots before a page number in a table of contents.
        const gap =
          last.space && (Math.abs(distance) < 0.1 * b.size || last.text.endsWith('..'))
            ? distance
            : distance - last.space
        const same = Math.abs(last.size - b.size) < 0.1 * b.size
        const small =
          b.size < 0.87 * last.size &&
          b.size > 0.35 * last.size &&
          rise > 0.16 * last.size &&
          rise < 0.64 * last.size &&
          Math.abs(gap) < 0.065 * last.size &&
          !/\p{Ps}$/u.test(last.text)
        // A separate baseline can mark a citation or an exponent. Keep its box
        // on this row without turning 10 to the power 3 into 103.
        const separate =
          small && (!b.raised || (!wasRaised && /\d$/u.test(last.text) && /^\d/u.test(b.text)))
        if (separate) {
          b.rowBase = last.rowBase ?? last.base
          warn('Check raised or lowered words in the drawing.')
        }
        const caps =
          !same &&
          rise < 0.05 * b.size &&
          Math.abs(gap) < 0.08 * b.size &&
          Math.min(b.size, last.size) > 0.65 * Math.max(b.size, last.size) &&
          /\p{Lu}$/u.test(last.text) &&
          /^\p{Lu}$/u.test(b.text)
        const curved = Math.abs(cross) > 0.001 && gap < 1.25 * b.size && /^\p{Lu}$/u.test(b.text)
        // A repeated gap between individual letters can be tracking set with TJ.
        const tracked =
          gap >= 0.1 * b.size &&
          gap < 0.4 * b.size &&
          (spacedNumber(last, b, next, gap, tracking) ||
            (/^\p{L}$/u.test(b.text) &&
              ((/^\p{L}$/u.test(last.text) &&
                next &&
                Math.abs(next.base - b.base) < 0.05 * b.size &&
                Math.abs(next.start - b.end - gap) < 0.02 * b.size &&
                /^\p{L}$/u.test(next.text)) ||
                (last.text.length > 1 &&
                  /\p{L}$/u.test(last.text) &&
                  Math.abs(tracking - gap) < 0.02 * b.size))))
        // A kerned decimal point can lie almost entirely inside the previous digit's advance.
        const decimal =
          gap <= -0.2 * b.size &&
          b.text === '.' &&
          gap > -0.25 * b.size &&
          b.end > last.end &&
          /\d$/u.test(last.text) &&
          next &&
          /^\d/u.test(next.text) &&
          Math.abs(next.start - b.end) < 0.05 * b.size &&
          Math.abs(next.base - b.base) < 0.05 * b.size
        // Half-width type can be set on a 0.6 em grid. Keep punctuation too.
        const close =
          gap < 0.1 * b.size ||
          (gap < 0.11 * b.size && Math.abs(b.end - b.start - 0.5 * b.size) < 0.001 * b.size) ||
          (gap < 0.21 * b.size &&
            ((b.text === '%' && /\d$/u.test(last.text)) ||
              (/^[+−-]$/u.test(last.text) &&
                /^\d/u.test(b.text) &&
                gap < 0.18 * b.size &&
                Math.abs(last.start - (result.at(-2)?.end ?? Infinity)) > 0.25 * b.size)))
        if (
          (small && !separate) ||
          caps ||
          (same &&
            rise < 0.15 * b.size &&
            (close || tracked || curved) &&
            (gap > -0.2 * b.size || decimal))
        ) {
          if (small)
            warn('Joined raised or lowered text. Check formulas and footnotes in the drawing.')
          else if (decimal) warn('Check the overlapping decimal point in the drawing.')
          else if (gap >= 0.1 * b.size || curved)
            warn('Inferred a word from spaced letters. Check word breaks in the drawing.')
          last.text += b.text
          if (b.invisible) last.invisible = true
          if (b.cut) last.cut = true
          if (b.trimmed) last.trimmed = true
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

/** More edges than this, or more equal letters in one line, are no page that was drawn in stripes. */
const mostEdges = 100
const mostEqual = 1000
const isCut = (a: Letter) => a.dx === 1 && (a.right < a.end - 0.01 || a.left > a.start + 0.01)

/** The copies of this letter at the same place. */
function copyOf(a: Letter, letters: ReadonlyMap<string, readonly Letter[]>) {
  const near = 0.08 * a.size
  return letters
    .get(`${a.text} ${Math.round(a.base)}`)
    ?.find((b) => Math.abs(b.start - a.start) < near && Math.abs(b.end - a.end) < near)
}

function byText(letters: Iterable<Letter>) {
  const groups = new Map<string, Letter[]>()
  for (const a of letters) {
    const key = `${a.text} ${Math.round(a.base)}`
    const group = groups.get(key)
    if (!group) groups.set(key, [a])
    else if (group.length < mostEqual) group.push(a)
  }
  return groups
}

/**
 * Some programs draw a page in stripes, and each stripe has a clip. A letter at the edge is then
 * in the file twice, with one part visible in each stripe. Keep one of them, and return the edges.
 */
function seams(letters: Letter[]) {
  const cut = letters.filter((a) => a.text !== ' ' && isCut(a))
  if (!cut.length) return []
  const edges: number[] = []
  const gone = new Set<Letter>()
  const starts = byText(cut.filter((a) => a.left <= a.start + 0.01))
  for (const a of cut) {
    const other = a.left > a.start + 0.01 && copyOf(a, starts)
    if (!other || Math.abs(other.right - a.left) > 0.02 * a.size) continue
    if (!edges.some((edge) => Math.abs(edge - a.left) < 0.01)) edges.push(a.left)
    if (edges.length > mostEdges) return []
    union(other, a)
    other.trimmed = false
    gone.add(a)
  }
  if (!edges.length) return edges
  // An edge can also touch a letter only just. One of the two then shows the whole letter.
  const whole = byText(letters.filter((a) => !isCut(a)))
  for (const a of cut) {
    const edge = a.left > a.start + 0.01 ? a.left : a.right
    if (copyOf(a, whole) && edges.some((one) => Math.abs(one - edge) < 0.02)) gone.add(a)
  }
  let kept = 0
  for (const a of letters) if (!gone.has(a)) letters[kept++] = a
  letters.length = kept
  return edges
}

// A writer can start the next strip by drawing the last letter of the previous
// strip again, without a clip. The ends of both copies must coincide.
function joinOverprints(row: Letter[], warn: (message: string) => void) {
  let kept = 0
  for (const w of row) {
    const last = row[kept - 1]
    if (
      last &&
      w.start < last.end &&
      w.firstEnd !== undefined &&
      Math.abs(w.firstEnd - last.end) < 0.01 * w.size &&
      Math.abs(w.base - last.base) < 0.001 * w.size &&
      Math.abs(w.size - last.size) < 0.001 * w.size &&
      // The rest of a clipped letter can lie on another one.
      Math.abs(w.top - last.top) < 0.5 * w.size &&
      Math.abs(w.bottom - last.bottom) < 0.5 * w.size &&
      w.dx === 1 &&
      last.dx === 1 &&
      last.text.at(-1) === w.text[0] &&
      /^[a-z0-9]/iu.test(w.text) &&
      (w.text.length > 1 || last.text.length > 1)
    ) {
      last.text += w.text.slice(1)
      bound(last.text.length <= 8192)
      last.end = w.end
      last.space = w.space
      if (w.cut) last.cut = true
      if (w.trimmed) last.trimmed = true
      union(last, w)
      warn('Joined words with a repeated letter at the same place. Check the drawing.')
    } else row[kept++] = w
  }
  row.length = kept
}

/** `origins` gets the letters that each word of the result was made from, line by line. */
export function lines(
  letters: Letter[],
  region: Area,
  rotated: boolean,
  warn: (message: string) => void,
  origins?: Letter[][],
  batch = false,
) {
  let count = 0,
    mixed = false
  for (const a of letters) {
    if (a.sharedBox)
      warn('ActualText spans several lines. Words share a box. Check the full drawing.')
    if (a.text.length > 1 || a.text.charCodeAt(0) >= 0xfb00)
      a.text = a.text.replace(/[ﬀ-ﬆ\ufb50-\ufdff\ufe70-\ufefc]/gu, (c) => c.normalize('NFKC'))
    count += a.text.length
    bound(count <= 200000 && a.text.length <= 8192)
    mixed ||= rtl.test(a.text)
  }
  const edges = seams(letters)
  // The two parts of a word that an edge divides were drawn at different times.
  const isDivided = (a: Letter, b: Letter) =>
    a.dx === 1 &&
    b.dx === 1 &&
    Math.abs(a.base - b.base) < 0.05 * b.size &&
    Math.abs(a.size - b.size) < 0.05 * b.size &&
    Math.abs(b.start - a.end - a.space) < 0.1 * b.size &&
    edges.some((edge) => edge > a.end - a.size && edge < b.start + 0.1 * b.size)
  const runs = mixed ? letters : words(letters, warn)
  const groups = new Map<number, Letter[]>()
  for (const w of runs) {
    const key = angle(w)
    if (key % 45) warn('Check word breaks and boxes on angled labels.')
    const group = groups.get(key)
    if (group) group.push(w)
    else groups.set(key, [w])
  }
  // Favor horizontal titles over short angled labels. A rotated page can
  // have most of its text along another axis.
  const weight = (key: number, group: Letter[]) =>
    group.length + (key || rotated ? 0 : Math.max(4, group.length))
  const result: Word[][] = []
  const cut: string[] = []
  for (const [, group] of [...groups].sort(
    ([a, u], [b, v]) => weight(b, v) - weight(a, u) || Math.abs(a) - Math.abs(b),
  )) {
    alignRows(group)
    group.sort((a, b) => (a.rowBase ?? a.base) - (b.rowBase ?? b.base) || a.start - b.start)
    const rows: Letter[][] = []
    let first: Letter | undefined
    for (const w of group) {
      if (
        !first ||
        Math.abs((w.rowBase ?? w.base) - (first.rowBase ?? first.base)) >
          0.5 * Math.max(first.size, w.size)
      ) {
        rows.push([w])
        first = w
      } else rows.at(-1)?.push(w)
    }
    for (const [i, row] of rows.entries()) {
      row.sort(byPosition)
      if (!edges.length) {
        if (!mixed) joinOverprints(row, warn)
        continue
      }
      const whole: Letter[] = []
      for (const w of row) {
        const last = whole.at(-1)
        // Letters that are drawn twice for a bold look can leave the end of a word.
        if (
          last?.text.endsWith(w.text) &&
          w.start > last.start &&
          Math.abs(w.end - last.end) < 0.08 * w.size
        )
          continue
        if (last && isDivided(last, w)) {
          last.text += w.text
          last.end = w.end
          last.space = w.space
          if (w.cut) last.cut = true
          if (w.trimmed) last.trimmed = true
          union(last, w)
        } else whole.push(w)
      }
      rows[i] = whole
    }
    for (const row of columns(
      mixed ? rows.map((r) => words(r, warn, true)).filter((r) => r.length) : rows,
      0,
      batch,
    )) {
      if (mixed && row.some((a) => rtl.test(a.text))) {
        warn('Check mixed right-to-left text. Word order follows positions.')
        logical(row)
      }
      const line: Word[] = []
      const own: Letter[] = []
      let last: Letter | undefined
      for (const w of row) {
        if (last && duplicate(last, w, true)) continue
        last = w
        if (w.cut) cut.push(w.text)
        const x = Math.min(region.x + region.width - 1, Math.round(w.left)),
          y = Math.min(region.y + region.height - 1, Math.round(w.top))
        const word: Word = [
          w.text,
          x - region.x,
          y - region.y,
          Math.max(1, Math.round(w.right) - x),
          Math.max(1, Math.round(w.bottom) - y),
        ]
        if (batch && w.glyphNumber) firstGlyph.set(word, w.glyphNumber)
        if (w.invisible) invisibleWords.add(word)
        if (w.trimmed) clippedWords.add(word)
        line.push(word)
        own.push(w)
      }
      result.push(line)
      origins?.push(own)
      const missing = missingIn.get(row)
      if (missing && line.length === row.length) emptyPlaces.set(line, missing)
    }
  }
  if (cut.length) {
    const more = cut.length > 5 ? ` and ${cut.length - 5} more` : ''
    warn(`A clip can hide a part of ${cut.slice(0, 5).join(', ')}${more}. Check the drawing.`)
  }
  return result
}
