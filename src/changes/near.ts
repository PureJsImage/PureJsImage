import { type Line, phrases, type Token, textOf } from './lines.ts'
import { cellOf, headingOf, rowsOf } from './table.ts'

/** The first cell of the row, and the heading of the column when it is sure. */
function namesOf(tokens: readonly Token[], lines: readonly Line[]) {
  const [first] = tokens
  const rows = rowsOf(lines)
  // A token is a copy of a word of its line.
  const word = first?.line.words[first.at]
  const found = word && cellOf(word, rows)
  const cells = found && rows[found.at]?.cells
  const [label] = cells ?? []
  if (!found || !cells || !label) return
  const { at, cell } = found
  // A column of running text has more words beside the changed ones.
  if (cell.words.length > tokens.length + 2 && phrases([first.line]).length < 3) return
  const row = cell !== label ? textOf(label.words) : ''
  const heading = tokens.length < 4 ? headingOf(cell, at, rows)?.text : undefined
  if (cells.length < 3 && !heading) return
  return { row, heading }
}

/** Names a changed value by its row and column, or by the words around it. */
export function nearOf(tokens: readonly Token[], pages: ReadonlyMap<number, readonly Line[]>) {
  const [first] = tokens
  const last = tokens.at(-1)
  if (!first || !last) return
  const names = namesOf(tokens, pages.get(first.page) ?? [])
  if (names) return [names.row, names.heading].filter(Boolean).join(', ') || undefined
  const { words } = first.line
  const end = last.line === first.line ? last.at + 1 : words.length
  const before = textOf(words.slice(Math.max(0, first.at - 4), first.at))
  const after = textOf(words.slice(end, end + 4))
  const { caption } = first.line
  // The caption names the thing better than the words around the value.
  if (caption && !caption.startsWith(textOf(words).slice(0, 40)))
    return `${caption}: ${before} ... ${after}`.trim()
  return before || after ? `${before} ... ${after}`.trim() : undefined
}

/** The row and the heading of tokens that are one whole cell. */
export function cellNameOf(tokens: readonly Token[], pages: ReadonlyMap<number, readonly Line[]>) {
  const [first] = tokens
  const names = first && namesOf(tokens, pages.get(first.page) ?? [])
  return names?.row && names.heading ? `${names.row}, ${names.heading}` : undefined
}
