import type { Box } from './draw.ts'

/** What one question gave. `wrong` counts answers that nobody asked for, such as a false match. */
export interface Answer {
  readonly row: string
  /** Names the pictures and the change, so that one question can be found and asked again. */
  readonly id: string
  /** The source is in the third that is set aside. */
  readonly held: boolean
  readonly asked: number
  readonly right: number
  readonly wrong: number
  /** What was expected and what came back. */
  readonly detail?: string
}
export interface Count {
  asked: number
  right: number
  wrong: number
  /** Questions with something missing or wrong. */
  misses: string[]
}
export type Rows = Record<string, { open: Count; held: Count }>

export function tally(answers: readonly Answer[]): Rows {
  const rows: Rows = {}
  const none = (): Count => ({ asked: 0, right: 0, wrong: 0, misses: [] })
  for (const { row, id, held, asked, right, wrong } of answers) {
    rows[row] ??= { open: none(), held: none() }
    const count = rows[row][held ? 'held' : 'open']
    count.asked += asked
    count.right += right
    count.wrong += wrong
    if (right < asked || wrong > 0) count.misses.push(id)
  }
  for (const { open, held } of Object.values(rows)) {
    open.misses.sort()
    held.misses.sort()
  }
  return rows
}

export interface Verdict {
  readonly worse: string[]
  readonly better: string[]
}

/**
 * Compare with the recorded numbers. A lower number of right answers, a higher number of wrong ones
 * and a different number of questions each make the check fail.
 */
export function judge(rows: Rows, expected: Rows): Verdict {
  const worse: string[] = []
  const better: string[] = []
  for (const row of Object.keys(expected)) if (!rows[row]) worse.push(`${row}: no questions`)
  for (const [row, now] of Object.entries(rows)) {
    const before = expected[row]
    if (!before) {
      worse.push(`${row}: no recorded number`)
      continue
    }
    for (const part of ['open', 'held'] as const) {
      const a = before[part]
      const b = now[part]
      const name = part === 'held' ? `${row}, set aside` : row
      if (a.asked !== b.asked) {
        worse.push(`${name}: ${b.asked} questions, recorded ${a.asked}`)
        continue
      }
      const fresh = b.misses.filter((id) => !a.misses.includes(id))
      const list = fresh.length ? `. New: ${fresh.slice(0, 5).join(', ')}` : ''
      if (b.right < a.right) worse.push(`${name}: ${b.right} right, recorded ${a.right}${list}`)
      if (b.wrong > a.wrong) worse.push(`${name}: ${b.wrong} wrong, recorded ${a.wrong}${list}`)
      if (b.right > a.right) better.push(`${name}: ${b.right} right, recorded ${a.right}`)
      if (b.wrong < a.wrong) better.push(`${name}: ${b.wrong} wrong, recorded ${a.wrong}`)
    }
  }
  return { worse, better }
}

const overlap = (a: Box, b: Box) =>
  Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)) *
  Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y))
const grown = ({ x, y, width, height }: Box, by: number): Box => ({
  x: x - by,
  y: y - by,
  width: width + 2 * by,
  height: height + 2 * by,
})

/** The part of a box that lies in one of the others, from 0 to 1. */
export function covered(box: Box, others: readonly Box[]): number {
  let sum = 0
  // The areas are added in rows between the edges of the boxes, so that overlaps count once.
  const edges = [box.y, box.y + box.height]
  for (const { y, height } of others) edges.push(y, y + height)
  const rows = [...new Set(edges)]
    .filter((y) => y >= box.y && y <= box.y + box.height)
    .sort((a, b) => a - b)
  for (const [i, top] of rows.entries()) {
    const bottom = rows[i + 1]
    if (bottom === undefined) break
    let end = box.x
    for (const other of others
      .filter(({ y, height }) => y <= top && y + height >= bottom)
      .sort((a, b) => a.x - b.x)) {
      const from = Math.max(end, other.x)
      const to = Math.min(box.x + box.width, other.x + other.width)
      if (to > from) {
        sum += (to - from) * (bottom - top)
        end = to
      }
    }
  }
  return sum / (box.width * box.height)
}

/**
 * Changed places of two scans. A change counts as found when the places cover a fifth of it. A place
 * is wrong when less than half of it lies within 20 pixels of a change.
 */
export function scorePlaces(changes: readonly Box[], places: readonly Box[]) {
  const near = changes.map((change) => grown(change, 20))
  const good = places.filter((place) => covered(place, near) >= 0.5)
  return {
    found: changes.map((change) => covered(change, good) >= 0.2),
    wrong: places.filter((place) => !good.includes(place)),
  }
}

/** Small changes. A place counts for one change, and may be at most 20 pixels larger than it. */
export function scoreSmall(changes: readonly Box[], places: readonly Box[]) {
  const left = [...places]
  const found = changes.map((change) => {
    const at = left.findIndex(
      (place) =>
        overlap(place, change) > 0 &&
        place.width <= change.width + 20 &&
        place.height <= change.height + 20,
    )
    if (at >= 0) left.splice(at, 1)
    return at >= 0
  })
  return { found, wrong: left }
}
