import type { Area } from '../engine/types.ts'
import { bottomOf, holdsX, median, middleX, middleY, rightOf, type Span } from './boxes.ts'
import { type Cell, cellOf, isValue, isYear, type Line } from './cells.ts'
import { remembered } from './once.ts'
import { lineAt } from './places.ts'
import type { Rules } from './rules.ts'
import type { Look } from './table.ts'
import { isCaption } from './title.ts'
import { within } from './zone.ts'

/** Words, or the number at the end of a name, as in "Phase 2". */
const isMark = ({ text, value }: Cell) => !value || /^\d$/u.test(text)
/** Whether a line has short names, some with their number behind them in a cell of its own. */
export const isOfNames = ({ cells }: Line) =>
  !cells[0]?.value && cells.every((cell) => isMark(cell) && cell.words.length < 5)
/** Years beside words are headings. */
export const hasValues = ({ cells }: Line) => {
  const values = cells.filter(({ value }) => value)
  const years = values.length < cells.length && values.every(({ text }) => isYear(text))
  return cells.length > 1 && !years && values.length >= 0.4 * (cells.length - 1)
}

const columns = remembered<readonly Line[], readonly Span[]>()

/** Where the columns of a table lie. The borders between them are in the middle of the gaps. */
export function columnsOf(
  lines: readonly Line[],
  rules: Rules,
  place: Area,
  zone: Span,
  look: Pick<Look, 'letters' | 'space'>,
): readonly Span[] {
  const drawn = drawnAt(rules, place, zone, look)
  const key = [zone.from, zone.to, look.letters, look.space, ...drawn].join()
  return columns(lines, key, () => columnsBetween(lines, drawn, zone, look))
}

/** The vertical lines at the height of a place. */
function drawnAt(
  rules: Rules,
  place: Area,
  zone: Span,
  { letters }: Pick<Look, 'letters'>,
): readonly number[] {
  const y = middleY(place)
  return rules.down
    .filter(
      ({ at, from, to }) =>
        from <= y && to >= y && at >= zone.from - letters && at <= zone.to + letters,
    )
    .map(({ at }) => at)
    .sort((a, b) => a - b)
}

function columnsBetween(
  lines: readonly Line[],
  drawn: readonly number[],
  zone: Span,
  { letters, space }: Pick<Look, 'letters' | 'space'>,
): readonly Span[] {
  // Rows with all their cells show the gaps. Headings can join columns or stand beside them.
  const values = lines.filter(hasValues)
  const used = values.length > 1 ? values : lines
  const full = Math.max(...used.map(({ cells }) => cells.length))
  const complete = (share: number) =>
    used.filter(({ cells }) => cells.length > 1 && cells.length >= share * full)
  const best = complete(0.85)
  const rows = best.length > 2 ? best : complete(0.6)
  const cover = new Uint16Array(Math.ceil(zone.to) + 2)
  // Fonts whose letters are all as wide as each other have wide spaces.
  const least = space > 0.4 ? 1.5 * space : 0.4
  for (const { cells } of rows)
    for (const { words } of cells) {
      let x = Math.max(0, Math.floor(words[0]?.x ?? 0))
      for (const [i, word] of words.entries()) {
        // A long name can nearly touch the number behind it. Such a gap counts when other rows have it.
        const next = words[i + 1]
        const right = rightOf(word)
        const isGap = next && next.x - right >= least * word.height && isValue(next.text)
        const end = Math.min(cover.length, next && !isGap ? next.x : right)
        for (; x < end; x++) cover[x] = (cover[x] ?? 0) + 1
        if (next) x = Math.max(x, Math.floor(next.x))
      }
    }
  // Names of several rows can have a line of their own, left of the first values.
  const start = Math.min(
    ...rows.map(({ cells }) => cells.find(({ value }, i) => value && i > 0)?.x ?? Infinity),
  )
  const few = Math.floor(0.1 * rows.length)
  // The names of a second table beside this one can start below each other in a gap of the values.
  const single = lines.filter((line) => !rows.some(({ cells }) => cells === line.cells))
  const starts = single.flatMap(({ cells }) => cells.slice(1).map(({ x }) => x))
  // So can values that hold for several rows. They stand between them, behind the name of the group.
  const high = single
    .map(({ cells }) => cells.slice(1))
    .flatMap((cells) => (cells.every(({ value }) => value) ? cells : []))
  const isAlike = (all: readonly number[], x: number) => {
    let count = 0
    for (const one of all) if (Math.abs(one - x) < 0.3 * letters && ++count === 2) return true
    return false
  }
  const known = cover.slice()
  const [lefts, rights] = [high.map(({ x }) => x), high.map(rightOf)]
  const isInLine = (cell: Cell) =>
    cell.value
      ? high.includes(cell) && (isAlike(lefts, cell.x) || isAlike(rights, rightOf(cell)))
      : isAlike(starts, cell.x)
  const isBetween = (cell: Cell) =>
    isInLine(cell) &&
    !known.subarray(Math.max(0, Math.floor(cell.x)), Math.ceil(rightOf(cell))).some((x) => x > few)
  // Text above and below the table says nothing about its columns.
  const from = lines.findIndex(hasValues)
  if (values.length > 1)
    for (const { cells } of lines.slice(from, lines.findLastIndex(hasValues) + 1))
      for (const cell of cells) {
        const right = rightOf(cell)
        if (
          !rows.some((row) => row.cells === cells) &&
          cell.words.length < 7 &&
          (right < start || isBetween(cell))
        ) {
          // The name of a group, such as "Primary sites", can end right before the first values.
          const isClose = right < start && cells.length === 1 && !/\d/u.test(cell.text)
          const end = isClose ? Math.min(right, start - 3) : right
          for (let x = Math.max(0, Math.floor(cell.x)); x < end; x++) cover[x] = few + 1
        }
      }
  // A vertical line always is a border. Between two of them there can be several columns.
  const edges = drawn.length > 2 ? [zone.from, ...drawn, zone.to] : [zone.from, zone.to]
  return edges.flatMap((start, i) => {
    const end = edges[i + 1] ?? start
    if (end - start < 0.4 * letters) return []
    const spans: { from: number; to: number }[] = []
    for (let x = Math.max(0, Math.floor(start)); x < Math.min(cover.length, end); x++) {
      if ((cover[x] ?? 0) <= few) continue
      const last = spans.at(-1)
      if (last && x - last.to < 2) last.to = x + 1
      else spans.push({ from: x, to: x + 1 })
    }
    if (!spans.length) {
      const inside = lines.some(({ cells }) =>
        cells.some((cell) => middleX(cell) > start && middleX(cell) < end),
      )
      return inside ? [{ from: start, to: end }] : []
    }
    return spans.map(({ from, to }, i) => {
      const before = spans[i - 1]
      const after = spans[i + 1]
      return {
        from: before ? (before.to + from) / 2 : Math.min(from, start),
        to: after ? (to + after.from) / 2 : Math.max(to, end),
      }
    })
  })
}

/** Cells of a row that touch, such as a note right behind a number, part at the borders of the columns. */
export function parted({ y, height, cells }: Line, columns: readonly Span[]): Line {
  const own = cells.flatMap((cell) => {
    const groups = new Map<number, Cell['words'][number][]>()
    for (const word of cell.words) {
      const column = columns.findIndex((span) => holdsX(span, middleX(word)))
      const group = groups.get(column)
      if (group) group.push(word)
      else groups.set(column, [word])
    }
    // A long name can reach into the next column, which has its own cell.
    const taken = [...groups.keys()].some((column) => {
      const span = columns[column]
      return !span || cells.some((other) => other !== cell && holdsX(span, middleX(other)))
    })
    return groups.size > 1 && !taken ? [...groups.values()].map(cellOf) : [cell]
  })
  return { y, height, cells: own }
}

/**
 * The part of the page that holds the table of a place when several tables stand beside each other.
 * Each of them has names of rows on its left and values behind them.
 */
export function sides(block: readonly Line[], look: Look, zone: Span, place: Area): Span {
  const key = [zone.from, zone.to, ...drawnAt(look.rules, place, zone, look)].join()
  for (const x of parts(block, key, () => partsOf(block, look, zone, place))) {
    const own = middleX(place) >= x ? { from: x, to: zone.to } : { from: zone.from, to: x }
    const kept = within(block, own)
    if (lineAt(kept, place) >= 0) return sides(kept, look, own, place)
  }
  return zone
}

const parts = remembered<readonly Line[], readonly number[]>()

/** The places at which another table can start, the same for all places at the same vertical lines. */
function partsOf(block: readonly Line[], look: Look, zone: Span, place: Area): readonly number[] {
  const { rules, letters } = look
  // Text above and below runs over all of the tables.
  const top = block.findIndex(hasValues)
  const lines = block.slice(top, block.findLastIndex(hasValues) + 1)
  const columns = columnsOf(lines, rules, place, zone, look)
  if (columns.length < 4) return []
  const all = columns.map((span) =>
    lines.flatMap(({ cells }) =>
      cells.filter((cell) => holdsX(span, middleX(cell)) && !isCaption(cell.text)),
    ),
  )
  const gaps = columns.map((_, i) => {
    if (!i) return 0
    const left = Math.max(...(all[i - 1] ?? []).map(rightOf))
    return Math.min(...(all[i] ?? []).map(({ x }) => x)) - left
  })
  const named = (cells: readonly Cell[]) =>
    cells.length > 0 && cells.filter(({ value }) => !value).length > 0.5 * cells.length
  const numbers = (from: number, to: number) =>
    all.slice(from, to).some((cells) => cells.length && !named(cells))
  const usual = median(gaps.slice(1)) ?? 0
  const heads = all.map((cells) => cells[0]?.text.toLowerCase() ?? '')
  const head = heads.find((text) => text)
  // "Year | Rain | Year | Rain": the first heading comes again where the names start again.
  const above = columns.map(
    (span) =>
      block[top - 1]?.cells.find((cell) => holdsX(span, middleX(cell)))?.text.toLowerCase() ?? '',
  )
  const found: number[] = []
  for (let i = 2; i < columns.length - 1; i++) {
    const start = columns[i]
    const first = /\p{L}/u.test(above[0] ?? '') && above[i] === above[0]
    // "Ft. | in. | Ft. | in.": the names of the rows have no heading here.
    const rest = above.slice(i)
    const same = rest.some((text) => text) && rest.every((text, j) => text === above[j])
    const repeats = first || (same && named(all[i] ?? []))
    if (!start || !(repeats || named(all[i] ?? []))) continue
    if (!first && (!numbers(1, i) || !numbers(i + 1, columns.length))) continue
    const x = start.from
    const gap = gaps[i] ?? 0
    const sideOf = (cell: Cell) => (rightOf(cell) <= x ? 'left' : cell.x >= x ? 'right' : 'both')
    if (lines.some(({ cells }) => cells.some((cell) => sideOf(cell) === 'both'))) continue
    const crossed = rules.across.some(
      ({ at, from, to }) =>
        from < x - gap / 4 &&
        to > x + gap / 4 &&
        at > (lines[0]?.y ?? 0) - 2 * letters &&
        at < bottomOf(lines.at(-1) ?? { y: 0, height: 0 }) + 2 * letters,
    )
    if (crossed && !repeats) continue
    // Two equal blocks can repeat the name of the item in every row instead
    // of printing headings. Require different labels and readings on both sides.
    const parallel =
      top === 0 &&
      2 * i === columns.length &&
      lines.length >= 2 &&
      lines.every(({ cells }) => {
        const left = cells[0]
        const right = cells[i]
        return (
          cells.length === columns.length &&
          left &&
          right &&
          left.text !== right.text &&
          left.words.length > 1 &&
          right.words.length > 1 &&
          left.words[0]?.text === right.words[0]?.text &&
          cells.every((cell, j) => cell.value === (j !== 0 && j !== i))
        )
      })
    const again = repeats || parallel || (heads[i] !== '' && heads[i] === head)
    // Rows of two tables rarely stand at the same heights.
    const values = lines.map(({ cells }) => ({
      left: cells.some((cell) => cell.value && sideOf(cell) === 'left'),
      right: cells.some((cell) => cell.value && sideOf(cell) === 'right'),
    }))
    const left = values.filter((line) => line.left && !line.right).length
    const right = values.filter((line) => line.right && !line.left).length
    const both = values.filter((line) => line.left && line.right).length
    const uneven = left > 0 && right > 0 && left + right > 2 && left + right > 0.5 * both
    const captions = block
      .flatMap(({ cells }) => cells)
      .filter(({ text }) => isCaption(text))
      .map(sideOf)
    const titled = captions.includes('left') && captions.includes('right')
    if (!again && !uneven && !titled && (gap < 1.8 * usual || gap < 2 * letters)) continue
    found.push(x)
  }
  return found
}
