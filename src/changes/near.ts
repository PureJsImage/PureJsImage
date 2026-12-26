import { type Line, phrases, type Token, textOf } from './lines.ts'

/** The head of the column above a cell of a table. */
function columnOf(token: Token, lines: readonly Line[]) {
  const [x, y, w] = token.box
  const above = lines.filter((line) => line.box[1] + line.box[3] / 2 < y)
  for (const line of above.sort((a, b) => b.box[1] - a.box[1]).slice(0, 60)) {
    const cells = phrases([line])
    if (cells.length < 2) continue
    const cell = cells.find(({ box }) => Math.min(x + w, box[0] + box[2]) > Math.max(x, box[0]))
    if (cell && !cell.words.some((word) => /^[-+]?[\d.,]+$/u.test(word.text)))
      return textOf(cell.words)
  }
  return
}

/** Names a changed value by its row and column, or by the words around it. */
export function nearOf(tokens: readonly Token[], pages: ReadonlyMap<number, readonly Line[]>) {
  const [first] = tokens
  const last = tokens.at(-1)
  if (!first || !last) return
  const cells = phrases([first.line])
  if (cells.length > 2) {
    const [label] = cells
    const row = label && label.box[0] < first.box[0] ? textOf(label.words) : ''
    const column = tokens.length < 4 ? columnOf(first, pages.get(first.page) ?? []) : ''
    return [row, column].filter(Boolean).join(', ') || undefined
  }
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
