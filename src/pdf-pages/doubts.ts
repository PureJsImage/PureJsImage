import { throwIfAborted } from '../abort.ts'
import type { Colors, Word } from '../cite/paper.ts'
import type { PdfPages } from './index.ts'
import type { Gray } from './marks.ts'
import { shapeWarnings, sure } from './page-reader.ts'
import {
  checkPaint,
  clippedWords,
  drawnPages,
  firstGlyph,
  invisibleWords,
  paintOrder,
} from './paint-order.ts'
import type { TextOfPage } from './text.ts'
import type { Look } from './unread.ts'

export interface Doubt {
  /** Indices in lines, from zero. */
  readonly line: number
  readonly word: number
  readonly kind: 'crossed' | 'hidden' | 'unsure'
  readonly reason: string
}

// Look at the bounds before asking for pixels. Most rules run between words.
async function drawing(
  pdf: PdfPages,
  page: number,
  result: TextOfPage,
  signal?: AbortSignal,
  look?: Look,
) {
  const { width, height, lines } = result
  if (width * height > 6e6 || lines.reduce((count, row) => count + row.length, 0) > 3000)
    throw Error()
  const known = drawnPages.get(lines) ?? (look?.drawn?.width === width ? look : undefined)
  const drawn = known?.drawn ?? (await pdf.draw(page, { width }))
  const strikes = drawn.notes
    .filter((n) => n.kind.startsWith('StrikeOut drawn from corners') && n.count === 1)
    .map((n) => n.box)
  let left = 200000
  let needed = strikes.length > 0
  const marks = paintOrder.get(drawn.dataset) ?? []
  for (const mark of marks) {
    if (needed) break
    if (mark.letter !== undefined) {
      needed = mark.opacity < 1 || mark.color === 0xffffff || !!mark.soft
      continue
    }
    const box = mark.shape
    for (const row of lines) {
      for (const [, x, y, w, h] of row) {
        if (
          --left < 0 ||
          (box.right >= x &&
            box.left <= x + w &&
            box.bottom >= y + 0.15 * h &&
            box.top <= y + 0.85 * h)
        ) {
          needed = true
          break
        }
      }
      if (needed) break
    }
  }
  if (!needed) return
  const { readRgb } = await import('../cite/pixels.ts')
  const { obstacles } = await import('../cite/visibility.ts')
  const area = { x: 0, y: 0, width, height }
  // Letters in the preview can run together. Keep a warning, but reserve
  // strike marks for a line or an annotation through the word.
  let budget = 200000
  function stroke({ x, y, width, height }: Word, first = 0) {
    if (strikes.length) return true
    for (const mark of marks) {
      if (--budget < 0) break
      if (mark.letter !== undefined || mark.picture || !mark.opacity) continue
      const { left, right, top, bottom } = mark.shape
      if (
        left <= x + width * 0.25 &&
        right >= x + width * 0.75 &&
        top <= y + height * 0.68 &&
        bottom >= y + height * 0.32 &&
        bottom - top <= height &&
        // A thick band painted before the word is a highlight behind it.
        (bottom - top <= height * 0.3 || (mark.glyphNumber ?? 0) > first)
      )
        return true
    }
    return false
  }
  return {
    stroke,
    rgb: known?.rgb ?? (await readRgb(drawn, area, signal)),
    scale: 1,
    strikes,
    obstacles: obstacles(drawn.dataset, area),
    notes: [],
  }
}

/** The checks in cite use an RGB preview at most 1400 pixels wide. */
function preview(gray: Gray, grid: number): Colors {
  const ratio = Math.min(1, 1400 / gray.width, Math.sqrt(2e6 / (gray.width * gray.height)))
  const width = Math.max(1, Math.floor(gray.width * ratio)),
    height = Math.max(1, Math.floor(gray.height * ratio))
  const data = new Uint8Array(3 * width * height)
  for (let y = 0, to = 0; y < height; y++) {
    const row = Math.floor(((y + 0.5) * gray.height) / height) * gray.width
    for (let x = 0; x < width; x++, to += 3)
      data[to] =
        data[to + 1] =
        data[to + 2] =
          gray.data[row + Math.floor(((x + 0.5) * gray.width) / width)] ?? 255
  }
  return { rgb: { width, height, data }, strikes: [], scale: width / grid, notes: [] }
}

/** Use the same drawing and tests as citations. A failed drawing leaves the text and a warning. */
export async function doubtsOf(
  result: TextOfPage,
  page: number,
  pages?: PdfPages,
  signal?: AbortSignal,
  gray?: Gray,
  scan = false,
  look?: Look,
) {
  const { lines, notes, confidence } = result
  const doubts: Doubt[] = []
  let colors: Colors | undefined
  let stroke: ((word: Word, first?: number) => boolean) | undefined
  const words: Word[] = []
  if (
    pages &&
    lines.length &&
    checkPaint.has(lines) &&
    lines.some((row) => row.some((w) => !invisibleWords.has(w)))
  ) {
    try {
      const drawn = await drawing(pages, page, result, signal, look)
      colors = drawn
      stroke = drawn?.stroke
    } catch {
      throwIfAborted(signal)
      notes.push('Could not check for covered or crossed words. Check the page picture.')
    }
  } else if (gray && lines.length) {
    if (lines.reduce((n, l) => n + l.length, 0) <= 3000) colors = preview(gray, result.width)
    else notes.push('Too many words to check for crossed values. Check the picture.')
  }
  if (colors)
    for (const [line, row] of lines.entries())
      for (const [text, x, y, width, height] of row) words.push({ text, x, y, width, height, line })
  const crossing = colors && (await import('../cite/crossed.ts')).crossing
  const visibility = colors && (await import('../cite/visibility.ts'))
  const check = colors && (await import('../cite/number-marks.ts')).checkDrawing
  let unchecked = false
  let at = 0
  for (const [line, row] of lines.entries())
    for (const [word, entry] of row.entries()) {
      const one = words[at++]
      const score = confidence?.[line]?.[word]
      if (invisibleWords.has(entry)) {
        // The stored layer is invisible. The scan itself can show the word.
        const unsure =
          scan ||
          (checkPaint.has(lines) && !(one && colors && visibility?.blankInside(colors, one)))
        doubts.push({
          line,
          word,
          kind: unsure ? 'unsure' : 'hidden',
          reason: unsure
            ? 'Invisible text can repeat words in a scan. Check the picture.'
            : 'Invisible text.',
        })
      } else if (clippedWords.has(entry)) {
        doubts.push({ line, word, kind: 'unsure', reason: 'A clip cuts this word.' })
      } else if (one && colors) {
        const issue = gray
          ? undefined
          : visibility?.wordVisibility(colors, one, words, firstGlyph.get(entry))
        if (issue?.kind === 'page') {
          if (!unchecked)
            notes.push('Too many overlapping shapes to check visibility. Check the page picture.')
          unchecked = true
        } else if (issue) doubts.push({ line, word, kind: issue.kind, reason: issue.reason })
        else {
          if (!gray) check?.(colors, [one], one)
          const strike = crossing?.(colors, [one])
          if (strike)
            doubts.push({
              line,
              word,
              kind: stroke && !stroke(one, firstGlyph.get(entry)) ? 'unsure' : 'crossed',
              reason: strike,
            })
        }
      }
      if (typeof score === 'number' && score < sure) {
        const last = doubts.at(-1)
        if (last?.line !== line || last.word !== word)
          doubts.push({
            line,
            word,
            kind: 'unsure',
            reason: shapeWarnings.get(entry) ?? 'Low confidence. Check the picture.',
          })
      }
    }
  for (const kind of ['hidden', 'crossed', 'unsure'] as const) {
    const found = doubts.filter((d) => d.kind === kind)
    if (!found.length) continue
    const names = found
      .slice(0, 8)
      .map(({ line, word }) => lines[line]?.[word]?.[0].slice(0, 60))
      .join(', ')
    const more = found.length > 8 ? ` and ${found.length - 8} more` : ''
    const why =
      kind === 'hidden'
        ? 'Possibly hidden or covered'
        : kind === 'crossed'
          ? 'Possibly crossed out'
          : 'Uncertain reading'
    notes.push(`${why} (${names}${more}). Check the picture.`)
  }
  return doubts
}
