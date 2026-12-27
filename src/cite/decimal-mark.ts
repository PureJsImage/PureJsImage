import type { Area } from '../engine/types.ts'
import { middleX, middleY } from './boxes.ts'
import type { Paper, Word } from './paper.ts'

/** The sign before the decimals. The other one parts thousands. */
export type DecimalMark = '.' | ','
/** What some numbers say about it together. */
export type Marks = DecimalMark | 'both' | undefined

/** A number with nothing but signs before it, and no other digits behind. */
const single = /^[^\p{L}\d.,]*(\d[\d.,]*\d)(?:[.,;:]?|[^\d.,]\D*)$/u
/** "1,2" can be two footnotes, and 802.11 is the name of a standard. */
const saysNothing = /^\d,\d$|^802\.1\d?$/u
const thousands = { '.': /^[1-9]\d{0,2}(?:,\d{3})+$/u, ',': /^[1-9]\d{0,2}(?:\.\d{3})+$/u }

/** The decimal mark of a number that can only be read in one way, such as 60.83, 1.234,5 or 1,234,567. */
export function markIn(text: string): DecimalMark | undefined {
  const [, number = ''] = single.exec(text) ?? []
  if (!number || saysNothing.test(number)) return
  for (const [mark, other] of [
    ['.', ','],
    [',', '.'],
  ] as const) {
    const [whole = '', decimals, ...more] = number.split(mark)
    if (more.length) continue
    if (decimals === undefined) {
      if (whole.split(other).length > 2 && thousands[mark].test(whole)) return mark
    } else if (!/^\d+$/u.test(decimals)) continue
    else if (whole.includes(other) ? thousands[mark].test(whole) : !isOpen(number)) return mark
  }
  return
}

const isOpen = (number: string) => /^[1-9]\d{0,2}[.,]\d{3}$/u.test(number)

export const together = (all: Iterable<Marks>): Marks => {
  let mark: Marks
  for (const one of all) {
    if (one === undefined || one === mark) continue
    if (mark) return 'both'
    mark = one
  }
  return mark
}

/** "Table 5.1" and "version 5.1" count something, and so does "5.1 Output power". */
const counted =
  /^(?:table|figure|fig\.?|section|clause|chapter|part|annex|version|ver\.?|v|rev\.?|bluetooth|tabelle|abb\.?|kapitel|abschnitt|tableau|tabla|figura)$/iu

interface PageMarks {
  /** Of all numbers. */
  readonly any: Marks
  /** Of two different numbers or more that are no numbers of chapters. */
  readonly likely: Marks
}

const known = new WeakMap<readonly Word[], PageMarks>()

/** What the numbers of a page say. */
export function pageMarks(words: readonly Word[]): PageMarks {
  const before = known.get(words)
  if (before) return before
  const all: Marks[] = []
  const likely = new Map<string, Marks>()
  for (const [i, word] of words.entries()) {
    const mark = markIn(word.text)
    if (!mark) continue
    all.push(mark)
    const [last, next] = [words[i - 1], words[i + 1]]
    const isFirst = last?.line !== word.line
    if (isFirst ? next?.line === word.line && /\p{L}{2}/u.test(next.text) : counted.test(last.text))
      continue
    likely.set(word.text, mark)
  }
  const made = {
    any: together(all),
    likely: likely.size > 1 ? together(likely.values()) : undefined,
  }
  known.set(words, made)
  return made
}

/** The numbers of the table count more than those of the page. */
export const markFor = (table: Marks, page: PageMarks): DecimalMark | undefined => {
  const mark = table ?? page.likely
  return mark === 'both' ? undefined : mark
}

/** The decimal mark for a text at a place of a page. The tables are read only when it needs them. */
export async function decimalMarkAt(
  paper: Paper,
  page: number,
  place: Area | undefined,
  text: string,
): Promise<DecimalMark | undefined> {
  if (!place || !/\d,\d|\.\d{3}(?!\d)/u.test(text)) return
  const marks = pageMarks((await paper.text(page)).words)
  if (!marks.any) return
  if (marks.any !== 'both' && marks.likely === marks.any) return marks.any
  const { tableMarks } = await import('./tables.ts')
  const [x, y] = [middleX(place), middleY(place)]
  const own = (await tableMarks(paper, page)).find(
    ({ region }) =>
      x >= region.x &&
      x <= region.x + region.width &&
      y >= region.y &&
      y <= region.y + region.height,
  )
  return markFor(own?.marks, marks)
}
