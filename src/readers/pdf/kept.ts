import type { Dict, Stream, Value } from './syntax.ts'

interface Entry {
  readonly resources: Dict
  readonly space: Value | undefined
  readonly scale: number
  readonly pixels: Uint8Array
}

/** Smaller pictures are quick to read again. */
const leastBytes = 1 << 20

/**
 * The colors of large JPEG and JPEG 2000 pictures, for the next drawing of the same page. A citation
 * draws a scan at three sizes, and most of that time goes into decoding.
 */
export class KeptPictures {
  readonly #most: number
  /** Each picture by its place in the file. */
  readonly #entries = new Map<number, Entry>()
  #used = 0

  constructor(most: number) {
    this.#most = most
  }

  find({ start, dict }: Stream, resources: Dict, scale: number): Uint8Array | undefined {
    const entry = this.#entries.get(start)
    const same =
      entry?.resources === resources &&
      entry.space === dict.get('ColorSpace') &&
      entry.scale === scale
    return same ? entry.pixels : undefined
  }

  /** Memory for a picture that is read now, if it is worth it. Older pictures make room for it. */
  claim({ inline, start }: Stream, bytes: number): Uint8Array | undefined {
    if (inline || bytes < leastBytes || bytes > this.#most) return
    this.#drop(start)
    for (const [other] of this.#entries) {
      if (this.#used + bytes <= this.#most) break
      this.#drop(other)
    }
    return new Uint8Array(bytes)
  }

  add({ start, dict }: Stream, resources: Dict, scale: number, pixels: Uint8Array) {
    this.#drop(start)
    this.#entries.set(start, { resources, space: dict.get('ColorSpace'), scale, pixels })
    this.#used += pixels.length
  }

  /** What was read from damaged data needs its warning again. */
  clear() {
    this.#entries.clear()
    this.#used = 0
  }

  #drop(start: number) {
    this.#used -= this.#entries.get(start)?.pixels.length ?? 0
    this.#entries.delete(start)
  }
}
