import type { Stream } from './syntax.ts'

interface Entry {
  readonly bytes: Uint8Array
  readonly key: readonly unknown[]
}

/** Smaller data is quick to read again. */
const leastBytes = 1 << 20

/**
 * Decoded streams of a file, for the next time that the same page is read or drawn. The memory has a
 * fixed limit, and the oldest ones make room for others. `key` holds all else that they depend on.
 */
export class Kept {
  readonly #most: number
  /** Each one by its place in the file. */
  readonly #entries = new Map<number, Entry>()
  #used = 0

  constructor(most: number) {
    this.#most = most
  }

  find({ start }: Stream, ...key: readonly unknown[]): Uint8Array | undefined {
    const entry = this.#entries.get(start)
    return entry?.key.every((value, i) => value === key[i]) ? entry.bytes : undefined
  }

  /** Whether data of this size is worth it and fits. Then there is room for it. */
  claim({ inline, start }: Stream, size: number): boolean {
    if (inline || size < leastBytes || size > this.#most) return false
    this.#drop(start)
    for (const [other] of this.#entries) {
      if (this.#used + size <= this.#most) break
      this.#drop(other)
    }
    return true
  }

  add({ start }: Stream, bytes: Uint8Array, ...key: readonly unknown[]) {
    this.#drop(start)
    this.#entries.set(start, { bytes, key })
    this.#used += bytes.length
  }

  clear() {
    this.#entries.clear()
    this.#used = 0
  }

  #drop(start: number) {
    this.#used -= this.#entries.get(start)?.bytes.length ?? 0
    this.#entries.delete(start)
  }
}
