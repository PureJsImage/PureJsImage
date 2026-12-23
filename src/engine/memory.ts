import { ImageError } from '../errors.ts'
import type { Tile } from './types.ts'

interface Entry {
  readonly tile: Tile | undefined
  readonly bytes: number
  /** Readers that use the tile at this moment. */
  users: number
  /** Counts up with every stored tile. */
  readonly age: number
}

/** A tile that can be dropped, and the step of the plan that needs it next. */
interface Waiting {
  readonly key: number
  readonly age: number
  readonly step: number
}

const dropsFirst = (a: Waiting, b: Waiting) => (a.step === b.step ? a.age < b.age : a.step > b.step)

/** A heap with the tile that is needed last at its start. */
function push(heap: Waiting[], item: Waiting) {
  let at = heap.length
  while (at) {
    const above = (at - 1) >> 1
    const parent = heap[above]
    if (!parent || !dropsFirst(item, parent)) break
    heap[at] = parent
    at = above
  }
  heap[at] = item
}

function pop(heap: Waiting[]) {
  const first = heap[0]
  const item = heap.pop()
  if (!item || !heap.length) return first
  let at = 0
  for (;;) {
    let below = at * 2 + 1
    const [left, right] = [heap[below], heap[below + 1]]
    if (!left) break
    if (right && dropsFirst(right, left)) below++
    const child = heap[below]
    if (!child || !dropsFirst(child, item)) break
    heap[at] = child
    at = below
  }
  heap[at] = item
  return first
}

/** There is no room. A plan finds this out before the start, except when a result grows. */
export class NoRoom extends ImageError {
  constructor(message: string) {
    super('LIMIT_EXCEEDED', message)
    this.name = 'NoRoom'
  }
}

/** For each tile, the steps of a plan that need it. */
export type Uses = ReadonlyMap<number, readonly number[]>

/** Where one plan is now. */
export class Course {
  step = 0
  readonly #uses: Uses
  readonly #passed = new Map<number, number>()
  constructor(uses: Uses) {
    this.#uses = uses
  }
  /** Steps until this plan needs the tile again. Zero means in this step. */
  next(key: number) {
    const uses = this.#uses.get(key)
    if (!uses) return Number.POSITIVE_INFINITY
    let at = this.#passed.get(key) ?? 0
    while (at < uses.length && (uses[at] ?? 0) < this.step) at++
    this.#passed.set(key, at)
    return (uses[at] ?? Number.POSITIVE_INFINITY) - this.step
  }
}

/**
 * One limit for tiles, work in progress and results. When room is needed, the tile that is needed
 * last is dropped first.
 */
export class Memory {
  readonly limit: number
  /** Bytes of tiles that may stay when no plan needs them again. */
  keep: number
  /** Bytes that cannot be dropped: work, results and tiles in use. */
  busy = 0
  /** Bytes of tiles that can be dropped. */
  idle = 0
  /** Bytes by which results are larger than expected. */
  #grown = 0
  peak = 0
  readonly courses = new Set<Course>()
  readonly #tiles = new Map<number, Entry>()
  readonly #touched = new Set<number>()
  #stored = 0
  /** Tiles of one plan in the order to drop them. Tiles that were used since then stay in it. */
  #waiting: Waiting[] = []
  #planned: Course | undefined

  constructor(limit: number, keep = 0) {
    this.limit = limit
    this.keep = keep
  }

  /**
   * An eighth is left for results that turn out larger than expected. While they fit in there, no
   * other tile is dropped than the plan says.
   */
  get #room() {
    const spare = this.limit === Number.POSITIVE_INFINITY ? 0 : this.limit / 8
    return this.limit - Math.max(spare, this.#grown)
  }

  #next(key: number) {
    let next = Number.POSITIVE_INFINITY
    for (const course of this.courses) next = Math.min(next, course.next(key))
    return next
  }

  #drop(key: number, { bytes }: Entry) {
    this.idle -= bytes
    this.#tiles.delete(key)
  }

  #wait(key: number) {
    const entry = this.#tiles.get(key)
    const course = this.#planned
    if (!entry || entry.users || !course) return
    push(this.#waiting, { key, age: entry.age, step: course.step + course.next(key) })
    // Too many old entries. The next drop starts the list again.
    if (this.#waiting.length > this.#tiles.size * 4 + 64) this.#planned = undefined
  }

  /** Drop the tile that is needed last. A single plan does not have to look at every tile. */
  #dropLast() {
    const [course] = this.courses
    if (!course || this.courses.size > 1) return this.#dropLastOfAll()
    if (this.#planned !== course) {
      this.#planned = course
      this.#waiting = []
      for (const key of this.#tiles.keys()) this.#wait(key)
    }
    for (let item = pop(this.#waiting); item; item = pop(this.#waiting)) {
      const { key, age, step } = item
      const entry = this.#tiles.get(key)
      if (!entry || entry.users || entry.age !== age) continue
      if (step === course.step + course.next(key)) {
        this.#drop(key, entry)
        return true
      }
      this.#wait(key)
    }
    return false
  }

  #dropLastOfAll() {
    let last: number | undefined
    let far = -1
    for (const [key, { users }] of this.#tiles) {
      if (users) continue
      const next = this.#next(key)
      if (next <= far) continue
      last = key
      far = next
      if (next === Number.POSITIVE_INFINITY) break
    }
    const entry = last === undefined ? undefined : this.#tiles.get(last)
    if (last === undefined || !entry) return false
    this.#drop(last, entry)
    return true
  }

  #makeRoom(bytes: number) {
    const room = this.#room - bytes
    while (this.busy + this.idle > room && this.#dropLast());
    if (this.busy > room) {
      const needed = Math.ceil((this.limit + this.busy - room) / 2 ** 20)
      throw new NoRoom(
        `This needs about ${needed} MiB of working memory, and ${Math.floor(this.limit / 2 ** 20)} MiB are allowed.`,
      )
    }
  }

  /** Take memory that stays until `release`. */
  reserve(bytes: number) {
    this.#makeRoom(bytes)
    this.busy += bytes
    this.#measure()
  }

  /** A result needs more than expected. A negative number gives memory back. */
  grow(bytes: number) {
    this.#grown += bytes
    try {
      this.#makeRoom(0)
    } catch (error) {
      this.#grown -= bytes
      throw error
    }
    this.#measure()
  }

  #measure() {
    this.peak = Math.max(this.peak, this.busy + this.idle + this.#grown)
  }

  release(bytes: number) {
    this.busy -= bytes
  }

  /** Store a finished tile whose bytes are already reserved. It is dropped when room is needed. */
  store(key: number, tile: Tile | undefined, bytes: number) {
    this.busy -= bytes
    if (this.#tiles.has(key)) return
    this.#tiles.set(key, { tile, bytes, users: 0, age: this.#stored++ })
    this.#touched.add(key)
    this.idle += bytes
    this.#wait(key)
  }

  /** Use a stored tile. It cannot be dropped until `done`. */
  take(key: number): { readonly tile: Tile | undefined } | undefined {
    const entry = this.#tiles.get(key)
    if (!entry) return
    if (entry.users++ === 0) {
      this.idle -= entry.bytes
      this.busy += entry.bytes
    }
    this.#touched.add(key)
    return entry
  }

  done(key: number) {
    const entry = this.#tiles.get(key)
    if (!entry || --entry.users) return
    this.idle += entry.bytes
    this.busy -= entry.bytes
    this.#wait(key)
  }

  /**
   * Tiles without a further use leave, oldest first. Between the steps of a plan only the tiles of
   * the last step can have lost their use.
   */
  sweep(between = false) {
    // The step that used these tiles is over, so each has a later use now, or none.
    if (this.#planned) for (const key of this.#touched) this.#wait(key)
    for (const key of between && !this.keep ? this.#touched : this.#tiles.keys()) {
      if (this.idle <= this.keep) break
      const entry = this.#tiles.get(key)
      if (entry && !entry.users && this.#next(key) === Number.POSITIVE_INFINITY)
        this.#drop(key, entry)
    }
    this.#touched.clear()
  }

  /** The same state without samples, to rehearse a plan. */
  copy(limit: number) {
    const copy = new Memory(limit, this.keep)
    copy.busy = this.busy
    copy.idle = this.idle
    copy.#grown = this.#grown
    copy.#stored = this.#stored
    for (const [key, { bytes, users, age }] of this.#tiles)
      copy.#tiles.set(key, { tile: undefined, bytes, users, age })
    return copy
  }
}
