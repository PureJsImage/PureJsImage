import { bottomOf, middleX, middleY, rightOf } from './boxes.ts'
import { type Cell, sameLine } from './cells.ts'
import { Grid } from './drawn.ts'
import type { Read } from './fits.ts'
import type { Look } from './table.ts'

/** A line without a label can be the start or the end of the value beside a label. */
function wraps(look: Look, name: Cell, value: Cell) {
  const h = value.words[0]?.height ?? value.height
  for (const { cells } of look.lines) {
    const [first] = cells
    if (
      cells.length !== 1 ||
      !first ||
      sameLine(first, value) ||
      Math.abs(first.height - h) > 0.3 * h
    )
      continue
    const below = first.y > value.y
    const gap = below ? first.y - bottomOf(value) : value.y - bottomOf(first)
    if (gap > 0.55 * h || gap < -0.4 * h || /[:：=]/u.test(first.text)) continue
    const aligned = Math.abs(first.x - value.x) < 0.5 * h
    const margin = below && Math.abs(first.x - name.x) < h && value.words.length >= 5
    if (!aligned && !margin) continue
    const x = first.x
    if (
      look.rules.across.some(
        ({ at, from, to }) =>
          from <= x &&
          to >= x &&
          at > middleY(below ? value : first) &&
          at < middleY(below ? first : value),
      )
    )
      continue
    return true
  }
  return false
}

/** A row name alone does not tell a form field from a heading, a description or part of a sentence. */
export function fieldNote(look: Look, { cell, table, empty }: Read): string | undefined {
  const [name, other] = table.label
  const { text, words } = cell
  if (!name || other || empty || table.headings.length) return
  if (
    (table.list || /[:：=]$/u.test(name.text)) &&
    text.split(/[)\]）]/u).length > text.split(/[([（]/u).length
  )
    return 'A bracket ends here that does not start here. Check where the field starts and ends.'
  if (cell.value || !/\p{L}/u.test(text)) return
  const [first, second] = words
  if (!first) return
  if (!table.list && !/[:：=]$/u.test(name.text)) {
    const grid = Grid.of(look)
    const box = grid.at(middleX(cell), middleY(cell))
    if (box && !grid.next(box, 'up', middleX(cell))) {
      const below = grid.next(box, 'down', middleX(cell))
      if (
        below &&
        (cell.height > 1.5 * first.height ||
          (!/\d/u.test(text) && /\d/u.test(grid.cell(below)?.text ?? '')))
      )
        return 'This is the first row of a box. Check whether it holds headings or a description.'
    }
    return
  }
  // A range can have a colon before the reading and words after its unit.
  const number = /^[-+−]?\d+(?:[.,]\d+)?$/u.test(first.text)
  if (
    (!number && /[:：=](?!\d)/u.test(text)) ||
    table.others().some((other) => other.text === text)
  )
    return 'These words can name another field. Check where the first field ends.'
  if (
    second &&
    words.length <= 3 &&
    /[\d-]/u.test(text) &&
    words.some((word, i) => {
      const last = words[i - 1]
      return (
        last &&
        sameLine(last, word) &&
        word.x - rightOf(last) < 0.12 * first.height &&
        /[\p{Lu}\d-]$/u.test(last.text) &&
        /^[\p{Lu}\d-]/u.test(word.text)
      )
    })
  )
    return 'Parts of a code touch. Check the letters and spaces in the picture.'
  if (
    second &&
    /\d/u.test(first.text) &&
    /\p{L}/u.test(first.text) &&
    words.some((word, i) => i > 0 && /^\p{Ll}{2}/u.test(word.text))
  )
    return 'A sentence may follow the code. Check where the code ends.'
  if (
    words.length > 1 &&
    words.length <= 12 &&
    name.words.some((word) => {
      const part = word.text.replace(/[:：]$/u, '').toLowerCase()
      return part.length >= 4 && words.some((one) => one.text.toLowerCase() === part)
    })
  )
    return 'The text repeats the name of the field. Check whether it describes the field.'
  if (
    !(number && /^[-+−]/u.test(first.text)) &&
    cell.height < 1.5 * first.height &&
    (second || !/\d/u.test(text)) &&
    wraps(look, name, cell)
  )
    return 'Another line may belong to this value. Check the lines above and below it.'
  return
}
