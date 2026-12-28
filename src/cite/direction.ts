import type { Grid, Word } from './paper.ts'
import { type Turn, upright } from './turn.ts'

/** A word in the system in which its line runs from left to right. */
export interface Placed extends Word {
  readonly turn: Turn
}

const leftward = /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufefc]/u
/** Letters that keep upright in a line from top to bottom. */
const ideographs = /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/u

/** Whether a word is too narrow for its letters, so that it must run up or down. */
function isTall({ text, width, height }: Word) {
  if (text.length < 3 || height < 1.1 * width) return false
  let letters = 0
  for (const letter of text) letters += /[ijltfrI1.,:;'!|()[\]-]/u.test(letter) ? 0.23 : 0.42
  return width < 0.7 * letters * height
}

/** Which way a line runs. Undefined for one short word, which does not show it. */
function turnOf(line: readonly Word[]): Turn | undefined {
  const [first] = line
  const last = line.at(-1)
  if (!first || !last) return
  const text = line.map((word) => word.text).join('')
  if (ideographs.test(text)) return 0
  // A sign on a line of its own follows the page. Its width says little about the turn.
  if (line.length === 1 && /^[-\u00ad\u2010−–—+±<>≤≥~]$/u.test(text)) return
  if (line.length === 1) return !isTall(first) && first.width > 1.2 * first.height ? 0 : undefined
  const across = last.x + last.width / 2 - first.x - first.width / 2
  const down = last.y + last.height / 2 - first.y - first.height / 2
  if (Math.abs(down) > 1.5 * Math.abs(across)) return down < 0 ? 90 : 270
  if (Math.abs(across) < 1.5 * Math.abs(down)) return
  return across < 0 && !leftward.test(text) ? 180 : 0
}

/** Give each word the place that it has when its line is upright. */
export function placed(words: readonly Word[], page: Grid): readonly Placed[] {
  const lines: Word[][] = []
  for (const word of words) {
    const line = lines[word.line]
    if (line) line.push(word)
    else lines[word.line] = [word]
  }
  const turns = lines.map(turnOf)
  const counts = new Map<Turn, number>()
  for (const [i, turn] of turns.entries())
    if (turn !== undefined) counts.set(turn, (counts.get(turn) ?? 0) + (lines[i]?.length ?? 0))
  const [usual = 0] = [...counts].sort((a, b) => b[1] - a[1])[0] ?? []
  const sideways = (counts.get(270) ?? 0) > (counts.get(90) ?? 0) ? 270 : 90
  const result: Placed[] = []
  for (const word of words) {
    let turn = turns[word.line] ?? (isTall(word) && usual % 180 === 0 ? sideways : usual)
    // A stamp can be upright. A row name or amount has a neighbor in the turned row.
    if (
      usual === 180 &&
      lines[word.line]?.length === 1 &&
      turn % 180 === 0 &&
      /[\p{L}\p{N}]/u.test(word.text)
    ) {
      const beside = words.some(
        (other) =>
          other.line !== word.line &&
          other.y < word.y + word.height &&
          word.y < other.y + other.height &&
          (other.x + other.width <= word.x || word.x + word.width <= other.x) &&
          (turns[other.line] ?? (isTall(other) ? sideways : usual)) === 180,
      )
      turn = beside ? usual : 0
    }
    result.push({ ...word, ...upright(word, page, turn), turn })
  }
  return result
}
