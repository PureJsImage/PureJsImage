import type { OperationJsonObject } from '../../operations/descriptor.ts'
import { drawn, needKind, rowsOf } from '../shared/drawn.ts'
import { joinRuns, Rows } from '../shared/runs.ts'
import { type Context, derived, given, type Step, stepKey } from '../step.ts'

/** The background as parts of rows. */
function gaps(marks: Rows): Rows {
  const { width, height, first, from, to } = marks
  // A row has at most one gap more than it has runs.
  const starts = new Uint32Array(from.length + height)
  const ends = new Uint32Array(from.length + height)
  const rows = new Uint32Array(height + 1)
  let count = 0
  for (let y = 0; y < height; y++) {
    rows[y] = count
    let x = 0
    const end = first[y + 1] ?? 0
    for (let i = first[y] ?? 0; i <= end; i++) {
      const right = i < end ? (from[i] ?? 0) : width
      if (right > x) {
        starts[count] = x
        ends[count++] = right
      }
      x = to[i] ?? 0
    }
  }
  rows[height] = count
  return new Rows(marks, {
    first: rows,
    from: starts.subarray(0, count),
    to: ends.subarray(0, count),
  })
}

/** Join the gaps over the sides of pixels, and add the small ones that do not reach an edge. */
export function fill(marks: Rows, maxPixels: number, grow: (bytes: number) => void): Rows {
  const { width, height } = marks
  const most = marks.from.length + height
  grow(12 * most)
  const { first, from, to, object, count } = joinRuns(gaps(marks), false)
  // An area above every limit stands for a gap that reaches the edge.
  const area = new Float64Array(count + 1)
  for (let y = 0; y < height; y++)
    for (let i = first[y] ?? 0; i < (first[y + 1] ?? 0); i++) {
      const gap = object[i] ?? 0
      const left = from[i] ?? 0
      const right = to[i] ?? 0
      const outside = y === 0 || y === height - 1 || left === 0 || right === width
      area[gap] = (area[gap] ?? 0) + (outside ? Number.POSITIVE_INFINITY : right - left)
    }
  // What is left of the background decides where the marked runs end.
  const starts = new Uint32Array(marks.from.length)
  const ends = new Uint32Array(marks.from.length)
  const rows = new Uint32Array(height + 1)
  let found = 0
  for (let y = 0; y < height; y++) {
    rows[y] = found
    let x = 0
    for (let i = first[y] ?? 0; i < (first[y + 1] ?? 0); i++) {
      const size = area[object[i] ?? 0] ?? 0
      if (size <= maxPixels && size < Number.POSITIVE_INFINITY) continue
      const left = from[i] ?? 0
      if (left > x) {
        starts[found] = x
        ends[found++] = left
      }
      x = to[i] ?? 0
    }
    if (x < width) {
      starts[found] = x
      ends[found++] = width
    }
  }
  rows[height] = found
  grow(-12 * most)
  return new Rows(marks, { first: rows, from: starts.slice(0, found), to: ends.slice(0, found) })
}

export function connect(input: Step, values: OperationJsonObject, context: Context): Step {
  needKind(context, input.image, ['mask'])
  const { scaleX, scaleY } = input.layout
  const { maxArea } = values
  const limit =
    maxArea === undefined ? Number.POSITIVE_INFINITY : Number(maxArea) / (scaleX * scaleY)
  const key = stepKey(input, context, values)
  const runs = derived(context, `${key}:runs`, [rowsOf(context, input)], ([made], grow) => {
    const marks = given(made, Rows)
    grow(8 * marks.from.length)
    return fill(marks, limit, grow)
  })
  return drawn(context, input, key, runs, 'mask')
}
