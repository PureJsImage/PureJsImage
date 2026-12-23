import { Course, type Memory, NoRoom, type Uses } from './memory.ts'
import { countTiles, gridOf, pixelBytes, tilesOf } from './tile.ts'
import type { Area, EngineImage, EngineValue } from './types.ts'

/** What was computed. A plan and a real run fill it with the same code, so they can be compared. */
export class Work {
  /** Pixels by the name of the step. */
  readonly pixels: Record<string, number> = {}
  /** Stored tiles decoded and decoder starts, by the key of the source. */
  readonly stored: Record<string, { tiles: number; starts: number }> = {}
  /** The next row that each forward decoder gives, and the rows of tiles that it has decoded. */
  readonly #rows: Map<string, { readonly next: number; readonly done: number }>

  /** `after` is the work before this one. Its decoders can go on where they stopped. */
  constructor(after?: Work) {
    this.#rows = new Map(after ? after.#rows : [])
  }

  add({ name, key, tile, forward, ahead = 0, inputs, width, height }: EngineImage, area: Area) {
    this.pixels[name] = (this.pixels[name] ?? 0) + area.width * area.height
    if (!tile || inputs.length) return
    this.stored[key] ??= { tiles: 0, starts: 0 }
    const stored = this.stored[key]
    if (!forward) {
      stored.tiles += countTiles(tile, area)
      return
    }
    // It also decodes the rows that nobody asked for, and some below the ones that are needed.
    const [wide, tall] = tile
    const next = area.y + area.height
    const done = Math.min(Math.ceil(height / tall), Math.ceil(next / tall) + ahead)
    let row = this.#rows.get(key)
    if (!row || area.y < row.next) {
      stored.starts++
      row = { next: 0, done: 0 }
    }
    stored.tiles += (done - row.done) * Math.ceil(width / wide)
    this.#rows.set(key, { next, done })
  }
}

/** One tile of one value, in the order in which a pass takes them. */
export interface Step {
  readonly value: EngineValue
  readonly area: Area
  readonly last: boolean
}
/** Values that take their images from top to bottom side by side, then values made from values. */
export interface Pass {
  readonly scans: readonly EngineValue[]
  readonly derived: readonly EngineValue[]
  readonly steps: readonly Step[]
}
export interface Plan {
  readonly passes: readonly Pass[]
  readonly uses: Uses
  readonly work: Work
  /** Pixels computed a second time because memory is short. */
  readonly repeated: number
  readonly peakBytes: number
  /** Why the job must not start. `enough` looks for a limit that would do. */
  readonly refusal?: { readonly problem: string; enough(): number | undefined }
}

/** Values that an image needs before its first tile. */
export function valuesOf(image: EngineImage, found = new Set<EngineValue>()) {
  for (const value of image.values) found.add(value)
  for (const input of image.inputs) valuesOf(input, found)
  return found
}
/** Values that must be finished before this one starts. */
export const before = ({ needs, image }: EngineValue) => [
  ...new Set([...needs, ...(image ? valuesOf(image) : [])]),
]

/** Numbers in place of long keys, because every tile is looked up several times. */
export class Keys {
  /** About the side of a kept tile, in pixels. */
  readonly size: number
  readonly #images = new Map<string, number>()
  constructor(size: number) {
    this.size = size
  }
  tile(image: EngineImage, { x, y }: Area) {
    let id = this.#images.get(image.key)
    if (id === undefined) {
      id = this.#images.size
      this.#images.set(image.key, id)
    }
    const [wide, tall] = gridOf(image, this.size)
    return (id * 2 ** 18 + Math.floor(y / tall)) * 2 ** 18 + Math.floor(x / wide)
  }
}

/** The complete order of work. A value waits for the pass that finishes what it needs. */
export function order(
  wanted: readonly EngineValue[],
  ready: { has(key: string): boolean },
  size: number,
): readonly Pass[] {
  const levels = new Map<string, number>()
  const levelled: EngineValue[][] = []
  const visit = (value: EngineValue): number => {
    if (ready.has(value.key)) return 0
    const known = levels.get(value.key)
    if (known !== undefined) return known
    const level = Math.max(0, ...before(value).map(visit)) + (value.image ? 1 : 0)
    levels.set(value.key, level)
    levelled[level] ??= []
    levelled[level].push(value)
    return level
  }
  wanted.forEach(visit)
  return Array.from(levelled, (values = []) => {
    const scans = values.filter(({ image }) => image)
    return { scans, derived: values.filter(({ image }) => !image), steps: stepsOf(scans, size) }
  })
}

/** Take rows of tiles from every image. The one that reads least far down goes first. */
function stepsOf(scans: readonly EngineValue[], size: number): Step[] {
  const steps: Step[] = []
  const reach = (image: EngineImage, { x, y, width, height }: Area): number => {
    if (!width || !height) return 0
    let area = { x, y, width, height }
    if (image.keep) {
      const [, tall] = gridOf(image, size)
      const top = Math.floor(y / tall) * tall
      const bottom = Math.min(image.height, Math.ceil((y + height) / tall) * tall)
      area = { x, y: top, width, height: bottom - top }
    }
    if (!image.inputs.length) return (area.y + area.height) / image.height
    return Math.max(...image.inputs.map((input, i) => reach(input, image.needs(area, i))))
  }
  const rows = scans.flatMap((value) => {
    const { image, block } = value
    if (!image) return []
    let down = 0
    return Array.from({ length: Math.ceil(image.height / block) }, (_, i) => {
      const y = i * block
      const area = { x: 0, y, width: image.width, height: Math.min(block, image.height - y) }
      // Never less than the row above, so that the rows of one value stay in order.
      down = Math.max(down, reach(image, area))
      return { value, area, bottom: image.height, down }
    })
  })
  rows.sort((a, b) => a.down - b.down || a.area.y - b.area.y)
  for (const { value, area, bottom } of rows)
    for (let x = 0; x < area.width; x += value.block) {
      const width = Math.min(value.block, area.width - x)
      const last = area.y + area.height === bottom && x + width === area.width
      steps.push({ value, area: { ...area, x, width }, last })
    }
  return steps
}

/** How many values and requests still need each value. */
export function claim(claims: Map<string, number>, passes: readonly Pass[]) {
  for (const { scans, derived } of passes)
    for (const value of [...scans, ...derived])
      for (const { key } of before(value)) claims.set(key, (claims.get(key) ?? 0) + 1)
  return claims
}

/**
 * Walk through a job with sizes in place of samples. It takes and gives back memory in the same
 * order as `Engine`, so the same tiles are dropped. Without `uses` it finds out when each tile is
 * needed and drops nothing.
 */
function rehearse(
  passes: readonly Pass[],
  memory: Memory,
  claims: Map<string, number>,
  keys: Keys,
  uses?: Uses,
  after?: Work,
) {
  const course = new Course(uses ?? new Map())
  const seen = new Map<number, number[]>()
  const work = new Work(after)
  const states = new Map<string, number>()
  memory.courses.add(course)

  function compute(image: EngineImage, area: Area): number {
    let scratch = 0
    const inputs = image.inputs.map((input, i) => {
      const needed = image.needs(area, i)
      scratch += needed.width * needed.height * (image.scratch ?? 0)
      return needed.width && needed.height ? read(input, needed) : () => {}
    })
    const pixels = area.width * area.height
    if (!inputs.length) scratch = pixels * (image.scratch ?? 0)
    const bytes = pixels * pixelBytes(image)
    memory.reserve(bytes + scratch)
    work.add(image, area)
    memory.release(scratch)
    for (const release of inputs) release()
    return bytes
  }
  function read(image: EngineImage, area: Area): () => void {
    if (!image.keep) {
      const bytes = compute(image, area)
      return () => memory.release(bytes)
    }
    const tiles = tilesOf(image, area, keys.size)
    const [first] = tiles
    if (first && tiles.length === 1) return take(image, first)
    const bytes = area.width * area.height * pixelBytes(image)
    memory.reserve(bytes)
    for (const tile of tiles) take(image, tile)()
    return () => memory.release(bytes)
  }
  function take(image: EngineImage, tile: Area) {
    const key = keys.tile(image, tile)
    if (!uses) {
      const steps = seen.get(key)
      if (!steps) seen.set(key, [course.step])
      else if (steps.at(-1) !== course.step) steps.push(course.step)
    }
    if (!memory.take(key)) {
      memory.store(key, undefined, compute(image, tile))
      memory.take(key)
    }
    return () => memory.done(key)
  }
  function begin({ key, bytes }: EngineValue) {
    memory.reserve(bytes)
    states.set(key, bytes)
  }
  function finish(value: EngineValue) {
    for (const { key } of before(value)) {
      const left = (claims.get(key) ?? 0) - 1
      claims.set(key, left)
      if (!left) memory.release(states.get(key) ?? 0)
    }
  }

  for (const { scans, derived, steps } of passes) {
    scans.forEach(begin)
    for (const { value, area, last } of steps) {
      course.step++
      if (uses) memory.sweep(true)
      if (value.image) read(value.image, area)()
      if (last) finish(value)
    }
    for (const value of derived) {
      begin(value)
      finish(value)
    }
  }
  return { uses: seen, work }
}

/** When each tile is needed by the work that is left. */
export const usesOf = (passes: readonly Pass[], memory: Memory, keys: Keys): Uses =>
  rehearse(passes, memory.copy(Number.POSITIVE_INFINITY), new Map(), keys).uses

const pixelSum = ({ pixels }: Work) => Object.values(pixels).reduce((sum, n) => sum + n, 0)

/** With more decodes than this, a job reads the file again for almost every row of tiles. */
const mostDecodes = 8

function timesDecoded(work: Work, free: Work) {
  let times = 0
  for (const [key, { tiles, starts }] of Object.entries(work.stored))
    times = Math.max(times, starts, tiles / (free.stored[key]?.tiles ?? tiles))
  return times
}

export function makePlan(
  passes: readonly Pass[],
  memory: Memory,
  claims: ReadonlyMap<string, number>,
  keys: Keys,
  after?: Work,
): Plan {
  const claimed = () => claim(new Map(claims), passes)
  // First without a limit, to learn when each tile is used. Then as it will really go.
  const endless = memory.copy(Number.POSITIVE_INFINITY)
  const free = rehearse(passes, endless, claimed(), keys, undefined, after)
  function attempt(limit: number) {
    const copy = memory.copy(limit)
    try {
      const { work } = rehearse(passes, copy, claimed(), keys, free.uses, after)
      const times = timesDecoded(work, free.work)
      const problem =
        times > mostDecodes ? `The file would be decoded ${Math.round(times)} times.` : undefined
      return { work, peakBytes: copy.peak, problem }
    } catch (error) {
      if (!(error instanceof NoRoom)) throw error
      return { work: free.work, peakBytes: limit, problem: 'The tiles of one step do not fit.' }
    }
  }
  const { work, peakBytes, problem } = attempt(memory.limit)
  return {
    passes,
    uses: free.uses,
    work,
    repeated: pixelSum(work) - pixelSum(free.work),
    peakBytes,
    ...(problem
      ? {
          refusal: {
            problem,
            enough() {
              // Room for everything that this job reads. An eighth stays free in every limit.
              const most = Math.max(memory.limit, endless.peak * (8 / 7))
              if (most >= 2 ** 40) return
              const factor = Math.max(1.25, (most / memory.limit) ** (1 / 8))
              for (let bytes = memory.limit; bytes < most; bytes *= factor)
                if (!attempt(bytes).problem) return Math.ceil(bytes)
              return Math.ceil(most)
            },
          },
        }
      : {}),
  }
}
