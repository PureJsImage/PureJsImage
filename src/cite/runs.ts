import { middleOf, type Span } from './boxes.ts'

export interface Runs {
  /** For each name the first item and the one after its last. */
  readonly runs: readonly { readonly from: number; readonly to: number }[]
  /** Distance between the names and their places at the items, in all. */
  readonly off: number
  /** The same with the cost of the items that have no name. */
  readonly cost: number
}

/** Distance of a name from its place at a run of items, from the first item to the last one. */
export type Distance = (name: number, first: number, last: number) => number

/** Names in the middle of their runs. */
export const middleTo =
  (names: readonly number[], items: readonly Span[]): Distance =>
  (name, first, last) => {
    const [a, b] = [items[first], items[last]]
    return a && b ? Math.abs((names[name] ?? 0) - middleOf({ from: a.from, to: b.to })) : Infinity
  }

/**
 * Give each name a run of neighboring items, in the same order. This finds the columns under a wide
 * heading and the rows of a name that is centered beside them. `skip` is the cost of an item without
 * a name.
 */
export function runsOf(
  count: number,
  items: readonly Span[],
  distance: Distance,
  skip: (item: number) => number,
): Runs | undefined {
  const all = items.length
  if (!count || count > all || count * all * all > 4_000_000) return
  const width = all + 1
  /** Least cost of the first names on the first items, and where the last run starts. -1: skipped. */
  const cost = new Float64Array((count + 1) * width).fill(Number.POSITIVE_INFINITY)
  const start = new Int32Array((count + 1) * width).fill(-1)
  cost[0] = 0
  for (let i = 0; i <= count; i++)
    for (let end = i ? 1 : 0; end <= all; end++) {
      const at = i * width + end
      if (end) {
        const skipped = (cost[at - 1] ?? 0) + skip(end - 1)
        if (skipped < (cost[at] ?? 0)) {
          cost[at] = skipped
          start[at] = -1
        }
      }
      if (!i) continue
      for (let from = end - 1; from >= i - 1; from--) {
        const sum = (cost[(i - 1) * width + from] ?? 0) + distance(i - 1, from, end - 1)
        if (sum < (cost[at] ?? 0)) {
          cost[at] = sum
          start[at] = from
        }
      }
    }
  const least = cost[count * width + all] ?? Number.POSITIVE_INFINITY
  if (!Number.isFinite(least)) return
  const runs: { from: number; to: number }[] = []
  let off = 0
  for (let i = count, end = all; i > 0; ) {
    const from = start[i * width + end] ?? -1
    if (from < 0) end--
    else {
      runs.unshift({ from, to: end })
      off += distance(i - 1, from, end - 1)
      end = from
      i--
    }
  }
  return { runs, off, cost: least }
}
