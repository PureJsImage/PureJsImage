import type { Area } from '../engine/types.ts'
import {
  bottomOf,
  holdsX,
  median,
  middleOf,
  middleX,
  middleY,
  ranked,
  rightOf,
  type Span,
  shared,
  spanOf,
} from './boxes.ts'
import { type Cell, cellOf, type Line, sameLine } from './cells.ts'
import type { Rules } from './rules.ts'
import { type Distance, middleTo, type Runs, runsOf } from './runs.ts'
import { boxOf } from './zone.ts'

/** The columns of a table as the search for headings needs them. */
export interface Columns {
  /** Where the rows have something in each column. */
  readonly held: readonly Span[]
  readonly numeric: ReadonlySet<number>
  readonly align: 'left' | 'right' | 'center'
  readonly rules: Rules
  /** The usual height of a word. */
  readonly letters: number
  /** From the left to the right edge of the table. */
  readonly width: number
}

/** A heading with all of its lines. */
interface Heading {
  readonly cell: Cell
  /** The columns that it holds for, where lines of the drawing say so. */
  readonly reach: Span | undefined
}

/** Two rectangles share a part of their width that is no accident. */
const over = (a: Area, b: Area) => shared(spanOf(a), spanOf(b)) > 0.25 * Math.min(a.width, b.width)

/** Whether a line of a heading continues in the next one, as in "Current" and "(mA)". */
export const goesOn = (upper: string, lower: string) =>
  /^(?:[(%/&]|\p{Ll}{2})/u.test(lower) ||
  /(?:[-\u2010\u00ad,&/]|\b(?:of|and|the|for|to|in|with|per|or|at|by))$/iu.test(upper)

/** Lines of the drawing around a heading, or the short line below it, say which columns it is for. */
function reachOf(
  cell: Cell,
  beside: readonly Cell[],
  { rules, letters, width }: Columns,
): Span | undefined {
  // A line of the drawing can be missing. Then the heading stands at no usual place between them.
  const alone = (span: Span) =>
    (cell.x - span.from < 1.3 * letters ||
      span.to - rightOf(cell) < 1.3 * letters ||
      Math.abs(middleX(cell) - middleOf(span)) < 0.04 * (span.to - span.from) + 2) &&
    !beside.some((other) => !over(other, cell) && holdsX(span, middleX(other)))
  const { left, right } = boxOf(rules, cell)
  if (left && right && alone({ from: left.at, to: right.at }))
    return { from: left.at, to: right.at }
  const x = middleX(cell)
  const under = rules.across.find(
    ({ at, from, to }) =>
      at > middleY(cell) &&
      at < bottomOf(cell) + 0.8 * letters &&
      from <= x &&
      to >= x &&
      to - from < 0.92 * width &&
      alone({ from, to }) &&
      to - from > 0.9 * cell.width,
  )
  return under && { from: under.from, to: under.to }
}

/** Headings of narrow columns can stand as close as words. They part at the borders of the columns. */
export function split(
  cell: Cell,
  below: readonly Line[],
  {
    held,
    letters,
    space,
    rules,
  }: Pick<Columns, 'held' | 'letters' | 'rules'> & { readonly space: number },
): readonly Cell[] {
  const under = held.filter((span) => shared(span, spanOf(cell)) > 0)
  if (under.length < 2 || cell.words.length < 2) return [cell]
  // A line of its own below a wide heading runs over all columns that it stands for.
  const width = (held.at(-1)?.to ?? 0) - (held[0]?.from ?? 0)
  const isWide = rules.across.some(
    ({ at, from, to }) =>
      at > middleY(cell) &&
      at < bottomOf(cell) + 0.8 * letters &&
      from < cell.x + 1 &&
      to > rightOf(cell) - 1 &&
      to - from < 0.8 * width &&
      under.every((span) => shared(span, { from, to }) > 0.7 * (span.to - span.from)),
  )
  if (isWide) return [cell]
  const gaps = cell.words.slice(1).map((word, i) => word.x - rightOf(cell.words[i] ?? word))
  const cut = (at: readonly number[]) => {
    const all = [0, ...at, cell.words.length]
    return all.slice(1).map((end, i) => cellOf(cell.words.slice(all[i], end)))
  }
  const columnOf = (one: Area) => {
    const common = under.map((span) => shared(span, spanOf(one)))
    const off = under.map((span) => Math.abs(middleOf(span) - middleX(one)))
    const most = Math.max(...common)
    return most > 0 ? common.indexOf(most) : off.indexOf(Math.min(...off))
  }
  const isRight = (parts: readonly Cell[]) => {
    const at = parts.map(columnOf)
    return at.every((column, i) => !i || column > (at[i - 1] ?? 0))
  }
  const height = median(cell.words.map((word) => word.height)) ?? cell.height
  // Gaps between headings are wider than the ones in them.
  const least = Math.max(0.27 * letters, space * height)
  const sorted = [least, ...gaps].sort((a, b) => a - b)
  const jumps = sorted
    .slice(1)
    .map((gap, i) => ({ gap, ratio: gap / Math.max(sorted[i] ?? 0, 0.2 * letters) }))
    .filter(({ gap, ratio }) => gap > least && ratio > 1.3)
    .sort((a, b) => b.ratio - a.ratio)
  for (const { gap } of jumps) {
    const parts = cut(gaps.flatMap((one, i) => (one >= gap ? [i + 1] : [])))
    if (parts.length <= under.length && isRight(parts)) return parts
  }
  const isLowest = !below.some(({ cells }) => cells.some((other) => over(other, cell)))
  // Two headings that nearly touch stand exactly over two columns, or over the names below.
  const names = below[0]?.cells.filter((other) => over(other, cell)) ?? []
  const rows = [names.map(spanOf), under].filter((one) => one.length > 1)
  for (const row of rows)
    for (let i = 1; i < cell.words.length; i++) {
      const single = row.length === 2
      if (!single && (i > 1 || cell.words.length !== row.length)) break
      const parts = cut(single ? [i] : gaps.map((_, k) => k + 1))
      // "Phase 2" can stand over two columns in the same way.
      if (single && !parts.every(({ text }) => /^(?!\p{Ll})\p{L}{2}/u.test(text))) continue
      const off = parts.map((part, k) => {
        const one = row[k]
        return one ? [part.x - one.from, rightOf(part) - one.to, middleX(part) - middleOf(one)] : []
      })
      const exact = [0, 1, 2].some((edge) =>
        off.every((all) => Math.abs(all[edge] ?? Infinity) < 0.08 * letters),
      )
      if (exact) return parts
    }
  const each = isLowest && cell.words.length === under.length ? cut(gaps.map((_, i) => i + 1)) : []
  if (!each.length || !isRight(each)) return [cell]
  const fits = each.every((one) => {
    const span = under[columnOf(one)]
    return (
      span &&
      Math.min(
        Math.abs(span.from - one.x),
        Math.abs(span.to - rightOf(one)),
        Math.abs(middleOf(span) - middleX(one)),
      ) <
        0.15 * letters
    )
  })
  // "Phase 2" is one name, unless each word stands exactly at its column.
  const isName = each.some(({ text }) => /^[\p{L}\d]$/u.test(text))
  return isName && !fits ? [cell] : each
}

/**
 * How many headings stand below each wide one, when the same ones come again: "Before | After" over
 * "Cost | Depth | Cost | Depth" gives 2.
 */
function periodOf(wide: number, texts: readonly string[]) {
  const size = texts.length / wide
  const isAgain = (text: string, i: number) => text === texts[i % size]
  return wide > 1 && size > 1 && Number.isInteger(size) && texts.every(isAgain) ? size : undefined
}

/** Join the lines of each heading. A heading over several others stays apart from them. */
function joined(lines: readonly Line[], columns: Columns): Heading[] {
  const { rules, letters } = columns
  const chains: Cell[][] = []
  const drawnBetween = (upper: Cell, lower: Cell) => {
    const x = middleX(upper.width < lower.width ? upper : lower)
    return rules.across.some(
      ({ at, from, to }) => at > middleY(upper) && at < middleY(lower) && from <= x && to >= x,
    )
  }
  const beside = (cells: readonly Cell[]) =>
    lines.flatMap((line) => (line.cells.some((one) => cells.includes(one)) ? line.cells : []))
  /** Lines of the drawing can show that a heading holds for several cells of the next line. */
  const reaches = (upper: Cell, cells: readonly Cell[]) => {
    const reach = reachOf(upper, beside([upper]), columns)
    return !!reach && cells.filter((one) => holdsX(reach, middleX(one))).length > 1
  }
  const isOfValues = (cell: Cell) =>
    !columns.held.some(
      (span, i) => !columns.numeric.has(i) && shared(span, spanOf(cell)) > 0.5 * cell.width,
    )
  for (const [i, line] of lines.entries()) {
    const below = line.cells.filter(isOfValues).map(({ text }) => text)
    const isWide = (cell: Cell, next: Cell) =>
      // "Limit" goes on with "(kg)" when the name beside that one is "Mean".
      (!goesOn(cell.text, next.text) || below.every((text) => goesOn(cell.text, text))) &&
      lines
        .slice(0, i)
        .some(
          ({ cells }) => cells.includes(cell) && !!periodOf(cells.filter(isOfValues).length, below),
        )
    for (const cell of line.cells) {
      const chain = chains.findLast((one) => {
        const last = one.at(-1)
        return last && !line.cells.includes(last) && last.y < cell.y && over(last, cell)
      })
      const last = chain?.at(-1)
      const apart =
        !chain ||
        !last ||
        cell.y - bottomOf(last) > 0.6 * letters ||
        drawnBetween(last, cell) ||
        isWide(last, cell) ||
        Math.abs(cell.height - last.height) > 0.4 * last.height ||
        line.cells.filter((one) => over(last, one)).length > 1 ||
        (!goesOn(last.text, cell.text) && reaches(last, line.cells))
      if (apart) chains.push([cell])
      else chain.push(cell)
    }
  }
  return chains.map((cells) => {
    const cell = cellOf(cells.flatMap(({ words }) => words))
    return { cell, reach: reachOf(cell, beside(cells), columns) }
  })
}

interface Placement extends Runs {
  /** Whether the headings stand in the middle of their columns. */
  readonly centered: boolean
  readonly distance: Distance
  /** The column at the edge of which the heading of a run stands. */
  readonly edge: (run: Span) => number
}

/**
 * The columns that wide headings of one line hold for. They stand in the middle of their columns, or
 * at the left or right edge of them. All distances count in the usual distance of two columns.
 */
function placed(
  cells: readonly Cell[],
  items: readonly Span[],
  /** Where the words of the columns start and end. */
  sides: readonly Span[],
  letters: number,
  skip: (item: number) => number,
) {
  const steps = items.slice(1).map((item, i) => middleOf(item) - middleOf(items[i] ?? item))
  const pitch = ranked(steps, 0.3) || 1
  const middle = middleTo(cells.map(middleX), items)
  const kinds: readonly Distance[] = [
    middle,
    (name, first) => Math.abs((cells[name]?.x ?? 0) - (sides[first]?.from ?? 0)),
    (name, _, last) =>
      Math.abs(rightOf(cells[name] ?? { x: 0, width: 0 }) - (sides[last]?.to ?? 0)),
  ]
  const all = kinds.flatMap((kind, i): Placement[] => {
    const cost: Distance = (name, first, last) => kind(name, first, last) / pitch
    const found = runsOf(cells.length, items, cost, skip)
    const edge = (run: Span) => (i === 1 ? run.from : run.to - 1)
    return found ? [{ ...found, centered: !i, distance: cost, edge }] : []
  })
  const none: Placement = {
    runs: [],
    off: Infinity,
    cost: Infinity,
    centered: true,
    distance: middle,
    edge: () => -1,
  }
  // Several headings that all start or all end exactly at columns share them up to the next one.
  const isExact = ({ runs, distance }: Placement) =>
    runs.every(({ from, to }, i) => distance(i, from, to - 1) * pitch < 0.15 * letters)
  const [center = none, ...edges] = all
  const exact = cells.length > 1 && !isExact(center) && edges.find(isExact)
  if (exact) return exact
  // At an edge nothing shows how far a heading reaches, so the middle comes first.
  return all.reduce(
    (a, b) => (b.off < Math.min(a.off - 0.12 * cells.length, 0.1 * cells.length) ? b : a),
    all[0] ?? none,
  )
}

/** The cells of columns, which are wider than their numbers. Only the free side is not known. */
function cellsOf(items: readonly Span[], align: Columns['align']): readonly Span[] {
  const gaps = items.slice(1).map(({ from }, i) => from - (items[i]?.to ?? from))
  const pad = Math.max(0, Math.min(...gaps)) / 2
  return items.map(({ from, to }, i) => {
    if (align === 'right') return { from: (items[i - 1]?.to ?? from - 2 * pad) + pad, to: to + pad }
    if (align === 'left')
      return { from: from - pad, to: (items[i + 1]?.from ?? to + 2 * pad) - pad }
    return { from, to }
  })
}

/** Pair the lowest headings with the columns, from left to right. */
function aligned(leaves: readonly Heading[], { held, numeric, letters }: Columns) {
  const [n, m] = [leaves.length, held.length]
  const width = m + 1
  const costs = new Float64Array((n + 1) * width).fill(Number.POSITIVE_INFINITY)
  /** 0: no heading for this column, 1: this heading, 2: the same one as before, 3: heading left out. */
  const steps = new Int8Array((n + 1) * width).fill(-1)
  const cost = ({ cell, reach }: Heading, column: number) => {
    const own = held[column]
    if (!own) return Number.POSITIVE_INFINITY
    if (reach) return holdsX(reach, middleOf(own)) ? 0 : Number.POSITIVE_INFINITY
    const span = spanOf(cell)
    const common = shared(own, span)
    if (common <= 0) return 0.5 - (0.15 * common) / letters
    const off = Math.min(
      Math.abs(own.from - span.from),
      Math.abs(own.to - span.to),
      Math.abs(middleOf(own) - middleOf(span)),
    )
    return (0.05 * off) / letters
  }
  costs[0] = 0
  for (let i = 0; i <= n; i++)
    for (let j = 0; j <= m; j++) {
      const at = i * width + j
      const take = (value: number, step: number) => {
        if (value < (costs[at] ?? 0)) {
          costs[at] = value
          steps[at] = step
        }
      }
      if (j) take((costs[at - 1] ?? 0) + (numeric.has(j - 1) ? 1.2 : 0.3), 0)
      const leaf = leaves[i - 1]
      if (!leaf) continue
      take((costs[at - width] ?? 0) + 1.5, 3)
      if (!j) continue
      const own = held[j - 1]
      take((costs[at - width - 1] ?? 0) + cost(leaf, j - 1), 1)
      const before = steps[at - 1]
      const wide = own && shared(own, spanOf(leaf.cell)) > 0.5 * (own.to - own.from)
      if ((before === 1 || before === 2) && (leaf.reach ? cost(leaf, j - 1) === 0 : wide))
        take((costs[at - 1] ?? 0) + 0.3, 2)
    }
  const result: (Heading | undefined)[] = held.map(() => undefined)
  const left = new Set<Heading>()
  for (let i = n, j = m; i > 0 || j > 0; ) {
    const step = steps[i * width + j]
    const leaf = leaves[i - 1]
    if (step === 1 || step === 2) {
      result[j - 1] = leaf
      j--
      if (step === 1) i--
    } else if (step === 3) {
      if (leaf) left.add(leaf)
      i--
    } else if (j) j--
    else break
  }
  return { result, left }
}

/** Headings that stand in one line. */
function levelsOf(headings: readonly Heading[]): readonly (readonly Heading[])[] {
  const levels: Heading[][] = []
  for (const heading of [...headings].sort((a, b) => a.cell.y - b.cell.y)) {
    const level = levels.at(-1)
    if (level?.some(({ cell }) => sameLine(cell, heading.cell))) level.push(heading)
    else levels.push([heading])
  }
  return levels.map((level) => level.sort((a, b) => a.cell.x - b.cell.x))
}

/** The headings over a column, from the top. */
export function headingsOver(
  lines: readonly Line[],
  column: number,
  columns: Columns,
): {
  readonly cells: readonly Cell[]
  /** Set when a wide heading is left out. */
  readonly unsure: boolean
} {
  const { held, numeric, letters } = columns
  const own = held[column]
  if (!own || held.length > 80) return { cells: [], unsure: false }
  const all = joined(lines, columns)
  const isAbove = (upper: Heading, lower: Heading) =>
    upper !== lower &&
    lower.cell.y > bottomOf(upper.cell) - 0.4 * letters &&
    (over(upper.cell, lower.cell) || (!!upper.reach && holdsX(upper.reach, middleX(lower.cell))))
  const lowest = all.filter((one) => !all.some((other) => isAbove(one, other)))
  const leaves = lowest
    .filter((one) => {
      // A heading beside the ones below it is no name of a column when each column has its own.
      const below = lowest.filter(({ cell }) => cell.y > bottomOf(one.cell) - 0.3 * letters)
      return below.length < Math.max(2, numeric.size)
    })
    .sort((a, b) => a.cell.x - b.cell.x)
  const { result, left } = aligned(leaves, columns)
  const leaf = result[column]
  // A heading in the line of the others is not above them, also when its own column is empty.
  const top = Math.min(...result.flatMap((one) => (one ? [one.cell.y] : [])))
  /** In the middle of a line below it that runs over several columns. */
  const isWide = ({ cell, reach }: Heading) =>
    !!reach &&
    Math.abs(middleX(cell) - middleOf(reach)) < 0.1 * (reach.to - reach.from) &&
    held.filter((span) => holdsX(reach, middleOf(span))).length > 1
  const isName = (one: Heading) =>
    !isWide(one) &&
    held.some((span, i) => !numeric.has(i) && shared(span, spanOf(one.cell)) > 0.5 * one.cell.width)
  const upper = all.filter(
    (one) => !isName(one) && (!leaves.includes(one) || (left.has(one) && middleY(one.cell) < top)),
  )
  /** What a wide heading stands in the middle of: the headings below it, and the values. */
  const sides = held.map((span, i): Span => {
    const one = result[i]?.cell
    return one ? { from: Math.min(span.from, one.x), to: Math.max(span.to, rightOf(one)) } : span
  })
  const items = cellsOf(sides, columns.align)
  let unsure = false
  const found: Cell[] = []
  for (const level of levelsOf(upper)) {
    const x = leaf ? middleX(leaf.cell) : middleOf(own)
    const drawn = level.find(
      ({ reach }) => reach && (holdsX(reach, x) || holdsX(reach, middleOf(own))),
    )
    if (drawn) {
      found.push(drawn.cell)
      continue
    }
    // Headings beyond the last column belong to a table beside this one.
    const end = (held.at(-1)?.to ?? 0) + letters
    const open = level.filter(({ reach, cell }) => !reach && cell.x < end)
    if (!open.length) continue
    const cells = open.map(({ cell }) => cell)
    const bottom = Math.min(...cells.map(bottomOf))
    const skip = (item: number) => {
      const one = result[item]?.cell
      // A name of rows has no wide heading, and neither has a heading that starts as high as these.
      const alone = !numeric.has(item) || (one && one.y < bottom - 0.3 * letters)
      return alone ? 0.01 : 0.2
    }
    const below = held.flatMap((_, i) => {
      const one = numeric.has(i) ? result[i]?.cell : undefined
      return one && one.y > bottom - 0.3 * letters ? [{ i, text: one.text }] : []
    })
    const size = periodOf(
      cells.length,
      below.map(({ text }) => text),
    )
    const place = below.findIndex(({ i }) => i === column)
    const repeated = size && place >= 0 ? cells[Math.floor(place / size)] : undefined
    if (repeated) {
      found.push(repeated)
      continue
    }
    const best = placed(cells, items, sides, letters, skip)
    const at = best.runs.findIndex(({ from, to }) => column >= from && column < to)
    const cell = cells[at]
    const run = best.runs[at]
    if (!cell || !run) {
      // It nearly reaches this column.
      const near = !best.runs.length || cells.some((one) => shared(spanOf(one), own) > 0)
      // A wide heading over a single column can stand in the middle of three of them.
      const single = best.runs.some(
        ({ from, to }) => to - from === 1 && (column === to || column === from - 1),
      )
      if (near || (single && skip(column) > 0.1)) unsure = true
      continue
    }
    // Another way to share the columns must fit much less.
    const other = runsOf(
      cells.length,
      items,
      (name, first, last) =>
        name === at && first <= column && last >= column
          ? Infinity
          : best.distance(name, first, last),
      skip,
    )
    const clear = !other || other.cost - best.cost > 0.12
    const lengths = new Set(best.runs.map(({ from, to }) => to - from))
    // A heading at an edge can start or end anywhere, unless all of them have as many columns.
    const known =
      best.centered || column === best.edge(run) || (cells.length > 1 && lengths.size === 1)
    if (clear && known && best.distance(at, run.from, run.to - 1) < 0.6) found.push(cell)
    else unsure = true
  }
  if (leaf) found.push(leaf.cell)
  return { cells: found, unsure }
}
