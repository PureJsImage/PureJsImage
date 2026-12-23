import { ImageError, limitExceeded } from '../../errors.ts'
import type { OperationJsonObject } from '../../operations/descriptor.ts'
import { drawn, needKind, objectsOf } from '../shared/drawn.ts'
import { skippedNote } from '../shared/reach.ts'
import { Numbers, Runs } from '../shared/runs.ts'
import { type Context, derived, given, type Step, stepKey } from '../step.ts'

type Grow = (bytes: number) => void

/** Bytes that `Work` holds for each pixel of the largest rectangle. */
const pixelWork = 1 + 1 + 7 * 4
/** Every squared distance fits, except where an object has no background at all. */
const farthest = 0xffffffff

/** Buffers for the rectangle around one object. The next object uses them again. */
class Work {
  size = 0
  /** Pixels of the object. */
  own = new Uint8Array(0)
  /** The same, and everything outside the image. Zero is background. */
  solid = new Uint8Array(0)
  /** Squared distance to the nearest background pixel. */
  squared = new Uint32Array(0)
  order = new Uint32Array(0)
  spare = new Uint32Array(0)
  /** The rank of the squared distance among all distances in the object. */
  level = new Uint32Array(0)
  parent = new Int32Array(0)
  part = new Uint32Array(0)
  next = new Int32Array(0)
  readonly count = new Uint32Array(2048)
  readonly #grow: Grow
  constructor(grow: Grow) {
    this.#grow = grow
  }
  fit(size: number) {
    if (size > this.size) {
      this.#grow(pixelWork * (size - this.size))
      this.size = size
      this.own = new Uint8Array(size)
      this.solid = new Uint8Array(size)
      this.squared = new Uint32Array(size)
      this.order = new Uint32Array(size)
      this.spare = new Uint32Array(size)
      this.level = new Uint32Array(size)
      this.parent = new Int32Array(size)
      this.part = new Uint32Array(size)
      this.next = new Int32Array(size)
    }
    this.own.fill(0, 0, size)
    this.solid.fill(0, 0, size)
    this.part.fill(0, 0, size)
    this.parent.fill(-1, 0, size)
  }
}

/**
 * Exact squared distances to the nearest background pixel. First along each column, then along each
 * row with the lowest of the parabolas that the columns give.
 */
function distances({ solid, squared }: Work, wide: number, tall: number) {
  const size = wide * tall
  const none = wide + tall
  for (let i = 0; i < size; i++)
    squared[i] = solid[i] ? Math.min(none, i < wide ? none : (squared[i - wide] ?? 0) + 1) : 0
  for (let i = size - wide - 1; i >= 0; i--)
    squared[i] = Math.min(squared[i] ?? 0, (squared[i + wide] ?? 0) + 1)
  const height = new Float64Array(wide)
  const middle = new Int32Array(wide)
  const from = new Float64Array(wide + 1)
  for (let start = 0; start < size; start += wide) {
    let last = -1
    for (let x = 0; x < wide; x++) {
      const down = squared[start + x] ?? 0
      if (down === none) continue
      const here = down * down
      height[x] = here
      let cross = Number.NEGATIVE_INFINITY
      while (last >= 0) {
        const other = middle[last] ?? 0
        cross = (here + x * x - (height[other] ?? 0) - other * other) / (2 * (x - other))
        if (cross > (from[last] ?? 0)) break
        last--
        cross = Number.NEGATIVE_INFINITY
      }
      middle[++last] = x
      from[last] = cross
    }
    if (last < 0) {
      squared.fill(farthest, start, start + wide)
      continue
    }
    for (let x = 0, at = 0; x < wide; x++) {
      while (at < last && (from[at + 1] ?? 0) < x) at++
      const other = middle[at] ?? 0
      squared[start + x] = (x - other) * (x - other) + (height[other] ?? 0)
    }
  }
}

/** Sort the pixels of the object from the edge inwards, and give each distance its rank. */
function rank(work: Work, size: number) {
  const { own, squared, level, count } = work
  let { order, spare } = work
  let found = 0
  let most = 0
  for (let i = 0; i < size; i++) {
    if (!own[i]) continue
    order[found++] = i
    most = Math.max(most, squared[i] ?? 0)
  }
  for (let shift = 0; shift < 32 && most >>> shift; shift += 11) {
    count.fill(0)
    for (let i = 0; i < found; i++) {
      const digit = ((squared[order[i] ?? 0] ?? 0) >>> shift) & 2047
      count[digit] = (count[digit] ?? 0) + 1
    }
    for (let digit = 0, sum = 0; digit < 2048; digit++) {
      const here = count[digit] ?? 0
      count[digit] = sum
      sum += here
    }
    for (let i = 0; i < found; i++) {
      const at = order[i] ?? 0
      const digit = ((squared[at] ?? 0) >>> shift) & 2047
      const to = count[digit] ?? 0
      count[digit] = to + 1
      spare[to] = at
    }
    const sorted = spare
    spare = order
    order = sorted
  }
  work.order = order
  work.spare = spare
  let levels = 0
  let before = -1
  for (let i = 0; i < found; i++) {
    const at = order[i] ?? 0
    const here = squared[at] ?? 0
    if (here !== before) levels++
    before = here
    level[at] = levels - 1
  }
  return { found, levels }
}

/**
 * Find the middles of the parts. Pixels are visited from the inside out. Where two middles meet,
 * the lower one stays only when it is `depth` above that place.
 */
function middles(
  { squared, order, parent, part }: Work,
  wide: number,
  found: number,
  depth: number,
) {
  const near = [-wide - 1, -wide, -wide + 1, -1, 1, wide - 1, wide, wide + 1]
  const root = (pixel: number) => {
    let i = pixel
    while (parent[i] !== i) {
      const up = parent[parent[i] ?? 0] ?? 0
      parent[i] = up
      i = up
    }
    return i
  }
  const kept = new Set<number>()
  for (let k = found - 1; k >= 0; k--) {
    const at = order[k] ?? 0
    let best = -1
    for (const step of near) {
      if ((parent[at + step] ?? -1) < 0) continue
      const other = root(at + step)
      if (other === best) continue
      if (best < 0) {
        best = other
        continue
      }
      const a = squared[other] ?? 0
      const b = squared[best] ?? 0
      const higher = a > b || (a === b && other > best)
      const low = higher ? best : other
      if (higher) best = other
      if (Math.sqrt(squared[low] ?? 0) - Math.sqrt(squared[at] ?? 0) < depth) kept.delete(low)
      parent[low] = best
    }
    parent[at] = best < 0 ? at : best
    if (best < 0) kept.add(at)
  }
  if (kept.size < 2) return kept.size
  // Mark the whole flat top of each middle, so that equal distances cannot move a cut.
  let count = 0
  const stack: number[] = []
  for (const middle of [...kept].sort((a, b) => a - b)) {
    count++
    part[middle] = count
    stack.push(middle)
    for (let at = stack.pop(); at !== undefined; at = stack.pop())
      for (const step of near) {
        const other = at + step
        if ((parent[other] ?? -1) < 0 || part[other] || squared[other] !== squared[middle]) continue
        part[other] = count
        stack.push(other)
      }
  }
  return count
}

/** Grow the parts from their middles outwards. The first pixel in line is the first to go on. */
function flood({ own, level, part, next }: Work, wide: number, size: number, levels: number) {
  const near = [-wide - 1, -wide, -wide + 1, -1, 1, wide - 1, wide, wide + 1]
  const first = new Int32Array(levels).fill(-1)
  const last = new Int32Array(levels)
  let current = 0
  const push = (at: number) => {
    const here = level[at] ?? 0
    next[at] = -1
    if ((first[here] ?? -1) < 0) first[here] = at
    else next[last[here] ?? 0] = at
    last[here] = at
    if (here > current) current = here
  }
  for (let i = 0; i < size; i++) if (part[i]) push(i)
  while (current >= 0) {
    const at = first[current] ?? -1
    if (at < 0) {
      current--
      continue
    }
    first[current] = next[at] ?? -1
    const here = part[at] ?? 0
    for (const step of near) {
      const other = at + step
      if (!own[other] || part[other]) continue
      part[other] = here
      push(other)
    }
  }
}

/** The rectangle around each object, and its runs in reading order. */
function outlineOf({ height, first, from, to, object, count }: Runs) {
  const left = new Uint32Array(count + 1)
  const right = new Uint32Array(count + 1)
  const top = new Uint32Array(count + 1)
  const bottom = new Uint32Array(count + 1)
  const start = new Int32Array(count + 1).fill(-1)
  const last = new Uint32Array(count + 1)
  const next = new Int32Array(from.length).fill(-1)
  for (let y = 0; y < height; y++)
    for (let i = first[y] ?? 0; i < (first[y + 1] ?? 0); i++) {
      const id = object[i] ?? 0
      const a = from[i] ?? 0
      const b = to[i] ?? 0
      if ((start[id] ?? -1) < 0) {
        start[id] = i
        left[id] = a
        right[id] = b
        top[id] = y
      } else {
        next[last[id] ?? 0] = i
        left[id] = Math.min(left[id] ?? 0, a)
        right[id] = Math.max(right[id] ?? 0, b)
      }
      last[id] = i
      bottom[id] = y + 1
    }
  return { left, right, top, bottom, start, next }
}

/** Give up with words that help, when the rectangle around one object is too large. */
function reserve(work: Work, size: number, wide: number, tall: number) {
  try {
    work.fit(size)
  } catch (error) {
    if (!(error instanceof ImageError) || error.code !== 'LIMIT_EXCEEDED') throw error
    throw limitExceeded(
      `One object covers ${wide} by ${tall} pixels, which is too large to split within the working memory. It is probably the background. Check the threshold.`,
    )
  }
}

/**
 * Split every object on its own, in the rectangle around it, so that the size of the tiles plays no
 * part. The parts are numbered in reading order.
 */
export function splitRuns(runs: Runs, depth: number, grow: Grow): Runs {
  const { width, height, first, from, to, object, count } = runs
  grow(24 * (count + 1) + 8 * from.length)
  const { left, right, top, bottom, start, next } = outlineOf(runs)
  const work = new Work(grow)
  // For a run that was cut: where its pieces start in `pieces`, plus 1. Each piece is its end and
  // its part, and an end of zero closes the list.
  const cuts = new Uint32Array(from.length)
  const pieces = new Numbers(grow)
  grow(pieces.data.byteLength)
  let parts = count
  for (let id = 1; id <= count; id++) {
    const x0 = left[id] ?? 0
    const y0 = top[id] ?? 0
    const across = (right[id] ?? 0) - x0
    const down = (bottom[id] ?? 0) - y0
    const edges = [x0 === 0, y0 === 0, x0 + across === width, y0 + down === height] as const
    // Two middles need a distance of `depth` more than 1, which small objects do not have.
    const inside = !edges.includes(true)
    if (inside && (Math.min(across, down) + 1) / 2 < 1 + depth) continue
    const wide = across + 2
    const tall = down + 2
    const size = wide * tall
    reserve(work, size, across, down)
    const { solid, own, part } = work
    if (edges[0]) for (let i = 0; i < size; i += wide) solid[i] = 1
    if (edges[1]) solid.fill(1, 0, wide)
    if (edges[2]) for (let i = wide - 1; i < size; i += wide) solid[i] = 1
    if (edges[3]) solid.fill(1, size - wide, size)
    // Where column 0 of the image lies in the rectangle, for the row of run `i`.
    let y = y0
    const lineOf = (i: number) => {
      while ((first[y + 1] ?? 0) <= i) y++
      return (y - y0 + 1) * wide + 1 - x0
    }
    for (let i = start[id] ?? -1; i >= 0; i = next[i] ?? -1) {
      const line = lineOf(i)
      own.fill(1, line + (from[i] ?? 0), line + (to[i] ?? 0))
      solid.fill(1, line + (from[i] ?? 0), line + (to[i] ?? 0))
    }
    distances(work, wide, tall)
    const { found, levels } = rank(work, size)
    const made = middles(work, wide, found, depth)
    if (made < 2) continue
    flood(work, wide, size, levels)
    y = y0
    for (let i = start[id] ?? -1; i >= 0; i = next[i] ?? -1) {
      const line = lineOf(i)
      cuts[i] = pieces.length + 1
      const end = line + (to[i] ?? 0)
      for (let at = line + (from[i] ?? 0); at < end; ) {
        const here = part[at] ?? 0
        while (at < end && part[at] === here) at++
        pieces.push(at - line)
        pieces.push(parts + here)
      }
      pieces.push(0)
    }
    parts += made
  }
  // Read the runs in order, and number each part where it first appears.
  const total = from.length + Math.ceil(pieces.length / 2)
  grow(4 * (parts + 1) + 12 * total)
  const names = new Uint32Array(parts + 1)
  const starts = new Uint32Array(total)
  const ends = new Uint32Array(total)
  const objects = new Uint32Array(total)
  const rows = new Uint32Array(height + 1)
  let made = 0
  let given = 0
  const add = (a: number, b: number, part: number) => {
    if (!names[part]) names[part] = ++given
    starts[made] = a
    ends[made] = b
    objects[made++] = names[part] ?? 0
  }
  for (let y = 0; y < height; y++) {
    rows[y] = made
    for (let i = first[y] ?? 0; i < (first[y + 1] ?? 0); i++) {
      let a = from[i] ?? 0
      const cut = cuts[i] ?? 0
      if (!cut) add(a, to[i] ?? 0, object[i] ?? 0)
      else
        for (let at = cut - 1; pieces.data[at]; at += 2) {
          const b = pieces.data[at] ?? 0
          add(a, b, pieces.data[at + 1] ?? 0)
          a = b
        }
    }
  }
  rows[height] = made
  const spent = pixelWork * work.size + 24 * (count + 1) + 8 * from.length + 4 * (parts + 1)
  grow(-(spent + pieces.data.byteLength))
  const lists = {
    first: rows,
    from: starts.subarray(0, made),
    to: ends.subarray(0, made),
  }
  return new Runs(runs, lists, objects.subarray(0, made), given)
}

export function connect(input: Step, values: OperationJsonObject, context: Context): Step {
  needKind(context, input.image, ['mask', 'labels'])
  const { factorX, factorY } = input.layout
  const depth = Number(values.depth)
  const samples = depth / Math.max(factorX, factorY)
  const key = stepKey(input, context, values)
  const found = objectsOf(context, input, true)
  const skipped = samples < 0.5 && Math.max(factorX, factorY) > 1
  const runs = skipped
    ? found
    : derived(context, `${key}:runs`, [found], ([made], grow) =>
        splitRuns(given(made, Runs), samples, grow),
      )
  const step = drawn(context, input, key, runs, 'labels')
  if (!skipped) return step
  return { ...step, notes: [...step.notes, skippedNote(context, 'depth', depth)] }
}
