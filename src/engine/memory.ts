import { limitExceeded } from '../errors.ts'
import type { Tile } from './types.ts'

interface Entry {
  readonly tile: Tile | undefined
  readonly bytes: number
  /** Readers that use the tile at this moment. */
  users: number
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
  readonly keep: number
  /** Bytes that cannot be dropped: work, results and tiles in use. */
  busy = 0
  /** Bytes of tiles that can be dropped. */
  idle = 0
  peak = 0
  readonly courses = new Set<Course>()
  readonly #tiles = new Map<number, Entry>()
  readonly #touched = new Set<number>()

  constructor(limit: number, keep = 0) {
    this.limit = limit
    this.keep = keep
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

  #dropLast() {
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

  /** Take memory that stays until `release`. */
  reserve(bytes: number) {
    while (this.busy + this.idle + bytes > this.limit && this.#dropLast());
    if (this.busy + bytes > this.limit)
      throw limitExceeded(
        `This needs ${bytes.toLocaleString('en-US')} more bytes and ${(this.limit - this.busy).toLocaleString('en-US')} are left within the working memory.`,
      )
    this.busy += bytes
    this.peak = Math.max(this.peak, this.busy + this.idle)
  }

  release(bytes: number) {
    this.busy -= bytes
  }

  /** Store a finished tile whose bytes are already reserved. It is dropped when room is needed. */
  store(key: number, tile: Tile | undefined, bytes: number) {
    this.busy -= bytes
    if (this.#tiles.has(key)) return
    this.#tiles.set(key, { tile, bytes, users: 0 })
    this.#touched.add(key)
    this.idle += bytes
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
  }

  /**
   * Tiles without a further use leave, oldest first. Between the steps of a plan only the tiles of
   * the last step can have lost their use.
   */
  sweep(between = false) {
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
    for (const [key, { bytes, users }] of this.#tiles)
      copy.#tiles.set(key, { tile: undefined, bytes, users })
    return copy
  }
}
