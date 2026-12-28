import type { Area } from '../engine/types.ts'
import { invalidInput } from '../errors.ts'
import type { Doubt, TextPage, TextResult } from '../pdf-pages/index.ts'
import type { TextFile } from '../pdf-pages/read-many.ts'
import { median, middleY, rightOf } from './boxes.ts'
import { placed } from './direction.ts'
import { notToSee } from './page.ts'
import { type Grid, unionOf } from './paper.ts'
import type { TablesAnswer } from './table-types.ts'
import { type Turn, upright } from './turn.ts'
import type { Citation } from './types.ts'

export type Readings = TablesAnswer | TextResult | Iterable<TextResult> | AsyncIterable<TextResult>
export interface Place extends Area {
  readonly text: string
  readonly kind: Doubt['kind']
}
export interface Strip {
  readonly file: TextFile
  readonly page: number
  readonly size: Grid
  readonly turn: Turn
  readonly bounds: Area
  readonly line: Area
  readonly letters: number
  readonly marks: Place[]
}
export const perSheet = 20
const capacity = 8 * perSheet

function kindOf(notes: readonly string[]): Place['kind'] {
  if (notes.some((n) => n.endsWith('A line runs through it, so it can be crossed out.')))
    return 'crossed'
  if (notes.some((n) => n === notToSee || n.includes('may be covered'))) return 'hidden'
  return 'unsure'
}

const boundsOf = (parts: readonly Area[]) => {
  const box = unionOf(parts)
  if (!box) throw invalidInput('Choose a line with words.')
  return box
}

/** Keep only the strips that could still fit. One later number can displace a whole line of words. */
export class CheckPlaces {
  total = 0
  readonly notes = new Set<string>()
  private readonly first: Strip[] = []
  private readonly last: Strip[] = []
  get strips() {
    return [...this.first, ...this.last].slice(0, capacity)
  }

  private add(
    file: TextFile,
    page: number,
    size: Grid,
    turn: Turn,
    marks: Place[],
    line?: Area,
    letters?: number,
  ) {
    this.total += marks.length
    if (!marks.length || this.first.length >= capacity) return
    const { width, height } = size
    if (![page, width, height].every((n) => Number.isSafeInteger(n) && n > 0 && n <= 1e7))
      throw invalidInput('Use the original page number and size.')
    const sorted = marks
      .map((mark) => ({ ...mark, ...upright(mark, size, turn) }))
      .sort((a, b) => a.x - b.x)
    // Separate distant marks when the intervening space would shrink the letters below 12 pixels.
    for (let i = 0; i < sorted.length; ) {
      const start = sorted[i]
      if (!start) break
      let end = i + 1
      while (end < sorted.length && end - i < 64) {
        const next = sorted[end]
        if (!next || rightOf(next) - start.x > 38 * Math.min(start.height, next.height)) break
        end++
      }
      const part = sorted.slice(i, end)
      i = end
      const list = part.some((m) => m.kind !== 'unsure' || /\p{Nd}/u.test(m.text))
        ? this.first
        : this.last
      if (list.length >= capacity) continue
      const bounds = boundsOf(part)
      const typical = median(part.map((m) => m.height)) ?? bounds.height
      list.push({
        file,
        page,
        size: { width, height },
        turn,
        bounds,
        line: line ?? bounds,
        letters: letters ?? typical,
        marks: part,
      })
    }
  }

  text(file: TextFile, result: TextPage) {
    const { page, lines, doubts } = result
    if (!doubts.length) return
    const words = placed(
      lines.flatMap((row, line) =>
        row.map(([text, x, y, width, height]) => ({ text, x, y, width, height, line })),
      ),
      result,
    )
    const rows = Map.groupBy(words, (w) => w.line)
    const letterSize = (row: typeof words) =>
      median(row.filter((w) => /[\p{L}\p{N}]/u.test(w.text)).map((w) => w.height))
    const usual = letterSize(words)
    for (const [line, marks] of Map.groupBy(doubts, (d) => d.line)) {
      const row = rows.get(line)
      const first = row?.[0]
      if (!row || !first) throw invalidInput('Use the lines that came with the marks.')
      const box = boundsOf(row)
      // Lay a long vertical column on its side so its letters stay large.
      const vertical =
        !first.turn &&
        box.height > 3 * box.width &&
        /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(first.text)
      this.add(
        file,
        page,
        result,
        vertical ? 270 : first.turn,
        marks.map(({ word, kind }) => {
          const entry = lines[line]?.[word]
          if (!entry) throw invalidInput('Use the words that came with the marks.')
          const [text, x, y, width, height] = entry
          return { text, kind, x, y, width, height }
        }),
        vertical ? upright(box, result, 270) : box,
        vertical ? box.width : (letterSize(row) ?? usual),
      )
    }
  }

  tables(file: TextFile, result: TablesAnswer) {
    for (const { page, size, rows, notes: general } of result.tables) {
      const seen = new Set<string>()
      for (const { values } of rows) {
        const marks: Place[] = []
        for (const { region, text, sure, notes } of values) {
          // A strip of one cell cannot show a missing heading or the layout of the table.
          if (
            sure ||
            (notes.length &&
              notes.every(
                (n) =>
                  n.startsWith('The names for this row and column are not sure:') ||
                  (general.includes(n) && !n.includes('is not sure about')),
              ))
          )
            continue
          const key = [region.x, region.y, region.width, region.height].join('/')
          if (seen.has(key)) continue
          seen.add(key)
          marks.push({ ...region, text: text || '(empty)', kind: kindOf(notes) })
        }
        if (!marks.length) continue
        const row = placed(
          values.map((v) => ({ ...v.region, text: v.text, line: 0 })),
          size,
        )
        this.add(file, page, size, row[0]?.turn ?? 0, marks, boundsOf(row))
      }
    }
  }

  evidence(file: TextFile, citations: readonly Citation[]) {
    for (const [, group] of Map.groupBy(citations, (c) =>
      [c.picture.page, c.turn, c.size.width].join('/'),
    )) {
      const first = group[0]
      if (!first) continue
      const { size, turn = 0 } = first
      const marks: Place[] = []
      for (const { regions, notes, find, value, picture } of group) {
        const place = regions[0]
        if (!place) continue
        if (Object.keys(picture).some((key) => key !== 'page')) {
          this.total++
          this.notes.add('For selected frames or datasets, open the saved pictures in the report.')
          continue
        }
        const { x, y, width, height, text } = place
        marks.push({
          x,
          y,
          width,
          height,
          text: text ?? String(value?.value ?? find ?? 'check'),
          kind: kindOf(notes),
        })
      }
      const y = (m: Place) => middleY(upright(m, size, turn))
      marks.sort((a, b) => y(a) - y(b))
      let row: Place[] = []
      for (const mark of marks) {
        const start = row[0]
        if (start && y(mark) - y(start) > upright(start, size, turn).height / 2) {
          this.add(file, first.picture.page ?? 1, size, turn, row)
          row = []
        }
        row.push(mark)
      }
      this.add(file, first.picture.page ?? 1, size, turn, row)
    }
  }
}
