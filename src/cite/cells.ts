import type { Area } from '../engine/types.ts'
import { shared, spanOf } from './boxes.ts'
import type { Placed } from './direction.ts'
import type { Rule } from './rules.ts'

/** Words next to each other without the gap of a column between them. */
export interface Cell extends Area {
  readonly words: readonly Placed[]
  readonly text: string
  /** A number, a mark such as "n/a", or a short answer such as "Pass". */
  readonly value: boolean
  /** Set when dots lead from the cell before to this one. */
  readonly led?: true
}

/** Cells next to each other. */
export interface Line {
  readonly y: number
  readonly height: number
  readonly cells: readonly Cell[]
}

/** Gaps in heights of a word. Two numbers next to each other are two cells sooner than two words. */
const wordGap = 0.62
const numberGap = 0.4
const decimal = /^[^\p{L}]*\d[.,]\d+\)?%?$/u

const marks =
  /^(?:[-–—―…*•·✓✔✗✘×x]|\.{2,}|n\.?\/?\s?[adm]\.?|nil|none|tb[ad]|pass(?:ed)?|fail(?:ed)?|yes|no|ok|n\.?s\.?|nr|not (?:applicable|available|detected|tested))$/iu
const numeric = /^[<>≤≥~≈±+\-−–(]*\s*[$€£¥]?\s*[.,]?\d/u

export function isValue(text: string) {
  const short = text.trim()
  if (marks.test(short)) return true
  if (!numeric.test(short) || short.length > 40) return false
  let digits = 0
  let letters = 0
  for (const letter of short) {
    if (letter >= '0' && letter <= '9') digits++
    else if (/\p{L}/u.test(letter)) letters++
  }
  // A unit can follow. "1005 is a part number" is a sentence, and "2nd harmonic" a name.
  return letters <= Math.max(4, digits) && !/^\d+(?:st|nd|rd|th)\b/iu.test(short)
}

/** A year or a quarter can be a heading, although it is a number. */
export const isYear = (text: string) =>
  /^(?:FY\s?|CY\s?|Q[1-4]\s?)?(?:19|20)\d\d(?:[-/–]\d\d(?:\d\d)?)?(?:\s?[*†‡]|\s?\(?[\da-z]\)?)?$/iu.test(
    text.trim(),
  ) ||
  /^\d{1,4}(?:[-~–〜～]\d{1,4})?(?:年度?|月|日|期|年|월|일|분기|년도?)$/u.test(
    text.normalize('NFKC').replace(/\s/gu, ''),
  )

/** The number of a sample or a place, a date or a time. These say which row it is, and measure nothing. */
export const isCode = ({ text }: Cell) =>
  /^\d(?:-?\d){7,}$|^\d{1,4}([/.-])\d{1,2}\1\d{1,4}$|^\d{1,2}:\d\d(?::\d\d)?$/u.test(text)

/** Whether a cell has a number among its words, as in "About 1500 sheets" and "3 to 5". */
export const hasNumber = ({ words, text }: Cell) =>
  words.length > 2 && !/^\(/u.test(text) && words.some((word) => /^[<>≤≥~±+−-]?\d/u.test(word.text))

const middle = ({ y, height }: Area) => y + height / 2

export function cellOf(words: readonly Placed[]): Cell {
  let [x, y, right, bottom] = [Infinity, Infinity, 0, 0]
  for (const word of words) {
    x = Math.min(x, word.x)
    y = Math.min(y, word.y)
    right = Math.max(right, word.x + word.width)
    bottom = Math.max(bottom, word.y + word.height)
  }
  const text = words.map((word) => word.text).join(' ')
  return { x, y, width: right - x, height: bottom - y, words, text, value: isValue(plainOf(words)) }
}

/** A cell with lines or gaps around it. A check box is its value. In a text it is no value. */
export function cellBetween(words: readonly Placed[]): Cell {
  const cell = cellOf(words)
  return /^[☐☑☒]$/u.test(cell.text) ? { ...cell, value: true } : cell
}

/** Whether two boxes stand in one line of text. */
export const sameLine = (a: Area, b: Area) =>
  Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y) >=
  0.5 * Math.min(a.height, b.height)

/** Whether a word of a cell stands at a place. */
export const holds = ({ words }: Cell, place: Area) =>
  words.some((word) => sameLine(word, place) && shared(spanOf(word), spanOf(place)) > 0)

/** Whether a small word stands higher right behind another one. */
export const isRaised = (word: Placed, before: Placed, most = 0.8) =>
  word.turn === before.turn &&
  word.height < most * before.height &&
  word.x > before.x + 0.5 * before.width &&
  word.x - before.x - before.width < 0.35 * before.height &&
  word.y < before.y + 0.3 * before.height &&
  word.y + word.height > before.y - 0.2 * before.height &&
  word.y + word.height < before.y + 0.8 * before.height

/**
 * The number of a footnote behind a name, as in "Weight (kg)" with a small 1. Web pages print it
 * nearly as large as the letters. A small number behind "m" is an exponent.
 */
const isNote = (word: Placed, before: Placed) =>
  isMark(word) &&
  isRaised(word, before, 0.9) &&
  // A digit right behind "(02)" is lower than the parentheses, and ends higher than they do.
  word.y < before.y + 0.03 * before.height &&
  word.y + word.height < before.y + 0.72 * before.height &&
  // A digit of the line above ends where the letters of this one start.
  word.y + word.height > before.y + 0.2 * before.height &&
  /(?:[\p{Lu}\p{Ll}]{3}|\))$/u.test(before.text)
const isMark = ({ text }: Placed) => /^[\d*\u2020\u2021\u00a7]{1,2}$/u.test(text)

const plainOf = (words: readonly Placed[]) =>
  words
    .filter((word, i) => !i || !isNote(word, words[i - 1] ?? word))
    .map((word) => word.text)
    .join(' ')

/** The text of a name without the numbers of its footnotes. */
export const nameIn = ({ words }: Cell) => plainOf(words)

/** Words after a mark in which its name is looked for. A map can have thousands at one height. */
const mostAfter = 300

/** The marks of footnotes with their names, in words from top to bottom. A name is lower than its mark. */
const notesIn = (sorted: readonly Placed[]) =>
  sorted.flatMap((note, i): (readonly [note: Placed, name: Placed])[] => {
    if (!isMark(note)) return []
    const end = middle(note) + 2 * note.height
    for (let j = i + 1; j < Math.min(sorted.length, i + mostAfter); j++) {
      const name = sorted[j]
      if (!name || middle(name) > end) break
      if (isNote(note, name)) return [[note, name]]
    }
    return []
  })

/** Whether the lines of a cell have neither a side nor the middle in common, so they can be two cells. */
export function isLoose({ words }: Cell, letters: number) {
  const lines: Area[] = []
  for (const word of words) {
    const last = lines.at(-1)
    if (last && word.y < last.y + 0.5 * last.height)
      lines[lines.length - 1] = { ...last, width: word.x + word.width - last.x }
    else lines.push(word)
  }
  return lines.slice(1).some((line, i) => {
    const above = lines[i] ?? line
    const [left, right] = [above.x - line.x, above.x + above.width - line.x - line.width]
    return Math.min(Math.abs(left), Math.abs(right), Math.abs(left + right) / 2) > 0.25 * letters
  })
}

/** Join words into cells, and cells into lines. A vertical line always separates. */
export function linesOf(words: readonly Placed[], down: readonly Rule[]): readonly Line[] {
  const sorted = [...words].sort((a, b) => middle(a) - middle(b) || a.x - b.x)
  // Rows of words first. A row can hold the words of several columns.
  const rows: Placed[][] = []
  for (const word of sorted) {
    let row: Placed[] | undefined
    for (let i = rows.length - 1; i >= Math.max(0, rows.length - 6) && !row; i--) {
      if (continues(rows[i] ?? [], word)) row = rows[i]
    }
    if (row) row.push(word)
    else rows.push([word])
  }
  // The raised number of a footnote can have a row of its own above its name.
  const notes = notesIn(sorted)
  const rowOf = new Map(notes.length ? rows.flatMap((row) => row.map((word) => [word, row])) : [])
  for (const [note, name] of notes) {
    const [from, to] = [rowOf.get(note), rowOf.get(name)]
    if (!from || !to || from === to) continue
    from.splice(from.indexOf(note), 1)
    to.push(note)
  }
  return rows
    .flatMap((row) => {
      row.sort((a, b) => a.x - b.x)
      const cells: Cell[] = []
      for (const [i, part] of withoutLeaders(row).entries()) {
        const from = cells.length
        for (const [j, piece] of pieces(part, down).entries()) {
          if (j && piece.length === 1) {
            cells.push(cellBetween(piece))
            continue
          }
          const wide = spaced(piece)
          let now: Placed[] = []
          for (const word of piece) {
            const last = now.at(-1)
            if (last && splits(now, last, word, wide)) {
              cells.push(cellOf(now))
              now = []
            }
            now.push(word)
          }
          if (now.length) cells.push(cellOf(now))
        }
        const first = cells[from]
        if (i && first) cells[from] = { ...first, led: true }
      }
      if (!cells.length) return []
      const y = Math.min(...cells.map((cell) => cell.y))
      const bottom = Math.max(...cells.map((cell) => cell.y + cell.height))
      return [{ y, height: bottom - y, cells }]
    })
    .sort((a, b) => middle({ x: 0, width: 0, ...a }) - middle({ x: 0, width: 0, ...b }))
}

/** The parts of a row before and after the dots that lead from a name to its number. */
function withoutLeaders(row: readonly Placed[]): readonly (readonly Placed[])[] {
  const parts: Placed[][] = [[]]
  for (let i = 0; i < row.length; ) {
    let end = i
    while (/^(?:[\s.\u00b7\u2024-\u2026\u22ef]+|:{6,})$/u.test(row[end]?.text ?? '')) end++
    const word = row[i]
    if (end - i > 1 || (end > i && isLeader.test(word?.text ?? ''))) parts.push([])
    else if (word) {
      parts.at(-1)?.push(word)
      end = i + 1
      // The dots can belong to the last word of the name.
      if (endsInLeader.test(word.text)) parts.push([])
    }
    i = Math.max(end, i + 1)
  }
  return parts
}
/** Six dots in a row, two characters with three dots each, or dots with spaces between them. */
const isLeader = /[.:\u00b7]{6}|[\u2025\u2026\u22ef]{2}|[.\u00b7]\s+[.\u00b7]/u
const endsInLeader = /(?:[.\u00b7]{6}|[\u2025\u2026\u22ef]{2})$/u

/** Whether a word stands in the line of the words next to it, on one side at least. */
function continues(row: readonly Placed[], word: Placed) {
  let [before, after]: [Placed | undefined, Placed | undefined] = [undefined, undefined]
  let [left, right] = [Infinity, Infinity]
  for (const other of row) {
    const to = word.x - other.x - other.width
    const from = other.x - word.x - word.width
    // A word above or below this one.
    if (to < -0.3 * word.height && from < -0.3 * word.height) return sameLine(other, word)
    if (to > from && to < left) [before, left] = [other, to]
    if (from >= to && from < right) [after, right] = [other, from]
  }
  // Letters of the same size right beside the word show its line best. A raised number is smaller.
  const isOther = (other: Placed | undefined, gap: number) =>
    !!other &&
    gap < 0.5 * word.height &&
    Math.min(other.height, word.height) > 0.8 * Math.max(other.height, word.height) &&
    !sameLine(other, word)
  if (isOther(before, left) || isOther(after, right)) return false
  return (!!before && sameLine(before, word)) || (!!after && sameLine(after, word))
}

const gapAfter = (cell: readonly Placed[], word: Placed) =>
  word.x - Math.max(...cell.map(({ x, width }) => x + width))

/** The first number of a text, or NaN. */
export function numberOf(text: string) {
  const [, sign = '', digits = ''] = /([-−–]?)\s*(\d+(?:[.,]\d+)*)/u.exec(text) ?? []
  const value = Number.parseFloat(digits.replace(/,(?=\d{3}(?!\d))/gu, '').replace(',', '.'))
  return sign ? -value : value
}

/** Parts of a row with a wide gap or a vertical line between them. */
function pieces(row: readonly Placed[], down: readonly Rule[]) {
  const result: Placed[][] = []
  let right = 0
  for (const word of row) {
    const last = result.at(-1)
    const y = middle(word)
    const from = right
    const drawn = down.some(
      ({ at, from: top, to }) => at >= from - 2 && at <= word.x + 2 && top <= y && to >= y,
    )
    if (last && !drawn && word.x - right < 1.5 * word.height) last.push(word)
    else {
      result.push([word])
      right = 0
    }
    right = Math.max(right, word.x + word.width)
  }
  return result
}

/**
 * The widest space inside of running text, which grows in a line that is set to a full width. It is
 * wider still after a sentence.
 */
function spaced(piece: readonly Placed[]): { readonly inside: number; readonly after: number } {
  const letters = piece.filter(({ text }) => /\p{L}{2,}/u.test(text)).length
  if (piece.length < 5 || letters < 0.6 * piece.length) return { inside: wordGap, after: wordGap }
  const gaps = piece.slice(1).map((word, i) => {
    const before = piece[i]
    return before ? (word.x - before.x - before.width) / word.height : 0
  })
  // The gaps of columns are among them when this is no running text.
  gaps.sort((a, b) => a - b)
  const usual = gaps[gaps.length >> 2] ?? 0
  // Wide spaces of running text are as wide as each other. Those between headings are not.
  if (usual > 0.5 && (gaps[(3 * gaps.length) >> 2] ?? 0) > 1.2 * usual)
    return { inside: wordGap, after: wordGap }
  const inside = Math.max(wordGap, 1.8 * usual)
  return { inside, after: 1.6 * inside }
}

function splits(
  cell: readonly Placed[],
  last: Placed,
  word: Placed,
  wide: ReturnType<typeof spaced>,
) {
  const gap = gapAfter(cell, word) / Math.max(last.height, word.height)
  if (gap > (/[.:;!?]$/u.test(last.text) ? wide.after : wide.inside)) return true
  // One cell seldom has two numbers with decimals.
  if (gap > 0.15 && decimal.test(last.text) && decimal.test(word.text)) return true
  return gap > numberGap && isValue(word.text) && isValue(cell.map(({ text }) => text).join(' '))
}

/** A cell without a colon that a gap keeps apart from it: that belongs to the name of a field. */
export function withoutColon(cell: Cell): Cell | undefined {
  const [first, ...rest] = cell.words
  if (!/^[:：]$/u.test(first?.text ?? '')) return cell
  return rest.length ? cellOf(rest) : undefined
}
