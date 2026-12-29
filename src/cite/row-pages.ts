import { throwIfAborted } from '../abort.ts'
import { middleX, rightOf, shared, spanOf } from './boxes.ts'
import { type Cell, linesOf } from './cells.ts'
import { quoted } from './choose.ts'
import { placed } from './direction.ts'
import { type Asked, closestOf, fitIn } from './fits.ts'
import { earlierStart } from './name-search.ts'
import {
  Continuations,
  type Continued,
  continuedCells,
  inContinuation,
  type Named,
  NamedPage,
} from './named-page.ts'
import { indexFor, lastPage } from './page-search.ts'
import type { Paper } from './paper.ts'
import { continuationNote } from './table-pages.ts'
import { uprightSize } from './turn.ts'

/** A name in the first column is often a label only. Its heading is in the corner. */
export function underName({ table: { corner, label } }: Named, name: string) {
  const heads = corner.filter((head) => fitIn([name], head).level === 3)
  const matches = label.filter((cell) =>
    heads.some((head) => shared(spanOf(head), spanOf(cell)) > 0),
  )
  return matches.length === 1 ? matches[0] : undefined
}

/** Replace only the first table. A second table on this page has its own headings. */
export async function column(one: NamedPage, asked: Asked, more: Continued | undefined) {
  const found = await one.find(asked)
  if (!more) return found
  const both = continuedCells(more, asked)
  return {
    ...found,
    both: closestOf([...both, ...found.both.filter((cell) => !inContinuation(more, cell))]),
  }
}

/** Count possible rows even when the page has turned or the columns no longer agree. */
async function leftOut(paper: Paper, page: number, previous: Named) {
  const grid = await paper.grid(page)
  const words = placed((await paper.text(page)).words, grid)
  const [turn = 0] =
    [...Map.groupBy(words, (word) => word.turn)].sort((a, b) => b[1].length - a[1].length)[0] ?? []
  const width = uprightSize(grid, turn).width
  const before = uprightSize(await paper.grid(previous.page), previous.turn).width
  const scale = (previous.scale * before) / width
  const under = (one: Cell, above: Cell) =>
    [
      one.x - above.x / scale,
      rightOf(one) - rightOf(above) / scale,
      middleX(one) - middleX(above) / scale,
    ].some((gap) => Math.abs(gap) < one.height / 2)
  const names: string[] = []
  for (const { cells } of linesOf(
    words.filter((word) => word.turn === turn),
    [],
  )) {
    const [first, ...rest] = cells
    if (!first || !rest.length) continue
    if (!rest.some((one) => one.value)) {
      if (!names.length) return
      break
    }
    const label = previous.table.label.at(-1)
    if (
      !rest.some((one) => under(one, previous.cell)) &&
      !(label && under(first, label)) &&
      turn === previous.turn &&
      rest.length + 1 !== previous.table.row.length
    )
      continue
    names.push(first.text)
  }
  const first = names[0]
  if (!first) return
  return `${names.length} ${names.length > 1 ? 'rows' : 'row'} on page ${page} from ${quoted(first)} to ${quoted(names.at(-1) ?? first)}`
}

/** Walk the pages once. A search for a single cell can stop after 40 pages, a list cannot. */
export async function* rowPages(
  paper: Paper,
  asked: Asked,
  page: number | undefined,
  signal: AbortSignal | undefined,
  notes: string[],
) {
  const chain = new Continuations(paper)
  let last: Named | undefined
  const skipped: string[] = []
  for (let number = page ?? 1; number <= (page ?? paper.count); number++) {
    throwIfAborted(signal)
    try {
      const text = await paper.text(number)
      if (text.unread) notes.push(`Page ${number} could not be read. ${text.unread}`)
      else if (!text.words.length && !text.blank)
        notes.push(`Page ${number} has no stored words. Check the picture.`)
      if (!text.words.length) {
        last = undefined
        continue
      }
      const { fit: matches } = indexFor(text)
      const has = matches(asked.heading)
      const from = page && page > 1 ? await earlierStart(paper, page, asked, signal) : undefined
      const more = from
        ? await chain.through(from, number)
        : !page && paper.count > 1 && (has || chain.carried)
          ? await chain.read(number)
          : undefined
      if (has || more) {
        const previous = lastPage.get(paper)
        const one = await NamedPage.open(paper, number)
        const found = await column(one, asked, more)
        if (found.more) notes.push(`Some cells on page ${number} were left out. Check the page.`)
        const { goesOn } = more?.more ?? {}
        // With just a couple of lines and room above the break, keep the count for a reader.
        const weak =
          goesOn?.headingsOn &&
          !goesOn.isSure &&
          !goesOn.rest &&
          more &&
          more.more.model.rows.length < 3
        const values = weak ? found.both.filter((cell) => !cell.continued) : found.both
        if (values.length) {
          const check = more && continuationNote(more.before, more.more, text)
          yield { number, one, values, more, check }
          last = values.at(-1)
          continue
        }
        // A mention of the heading in the introduction should not evict the table.
        if (previous) lastPage.set(paper, previous)
      }
      if (last) {
        const left = await leftOut(paper, number, last)
        if (left) skipped.push(left)
        else last = undefined
      }
    } finally {
      paper.forget(number)
    }
  }
  if (skipped.length)
    notes.push(
      `The table can go on without its headings. Check ${skipped.join(', and ')}. These values are not here.`,
    )
}
