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
  words: readonly Word[],
  signal?: AbortSignal,
  look?: Look,
) {
  const { width, height, lines } = result
  if (width * height > 6e6 || lines.reduce((count, row) => count + row.length, 0) > 3000)
    throw Error()
  const known = drawnPages.get(lines) ?? (look?.drawn?.width === width ? look : undefined)
  const drawn = known?.drawn ?? (await pdf.draw(page, { width }))
  let left = 200000
  let needed = false
  const marks = paintOrder.get(drawn.dataset) ?? []
  for (const mark of marks) {
    if (needed) break
    if (mark.letter !== undefined) {
      needed = mark.opacity < 1 || (mark.color & 0xf0f0f0) === 0xf0f0f0 || !!mark.soft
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
  const { drawnLines } = await import('../cite/drawn-lines.ts')
  const area = { x: 0, y: 0, width, height }
  const rgb = known?.rgb ?? (await readRgb(drawn, area, signal))
  return {
    rgb,
    scale: 1,
    lines: [drawnLines(marks, words, { rgb, scale: 1 })],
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
  return { rgb: { width, height, data }, scale: width / grid, notes: [] }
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
  const words = lines.flatMap((row, line) =>
    row.map(([text, x, y, width, height]): Word => ({ text, x, y, width, height, line })),
  )
  if (
    pages &&
    lines.length &&
    checkPaint.has(lines) &&
    lines.some((row) => row.some((w) => !invisibleWords.has(w)))
  ) {
    try {
      colors = await drawing(pages, page, result, words, signal, look)
    } catch {
      throwIfAborted(signal)
      notes.push('Could not check for covered or crossed words. Check the page picture.')
    }
  } else if (gray && lines.length) {
    if (lines.reduce((n, l) => n + l.length, 0) <= 3000) colors = preview(gray, result.width)
    else notes.push('Too many words to check for crossed values. Check the picture.')
  }
  const { crossing, drawnThrough } = colors ? await import('../cite/crossed.ts') : {}
  const visibility = colors && (await import('../cite/visibility.ts'))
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
        if (issue?.kind === 'page' && !unchecked) {
          notes.push('Too many overlapping shapes to check visibility. Check the page picture.')
          unchecked = true
        }
        const strike = issue?.kind === 'hidden' ? undefined : crossing?.(colors, [one])
        if (strike)
          doubts.push({
            line,
            word,
            kind: colors.lines && !drawnThrough?.(colors, one) ? 'unsure' : 'crossed',
            reason: strike,
          })
        else if (issue && issue.kind !== 'page')
          doubts.push({ line, word, kind: issue.kind, reason: issue.reason })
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
