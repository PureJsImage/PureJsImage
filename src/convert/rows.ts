import type { EncodeRequest, ImageEncoder } from '../codec.ts'
import { type PixelBlock, pixelStorage } from '../pixel.ts'
import { change } from './report.ts'

export const precisionLoss = (bits: number, kept: number) =>
  change('PRECISION_REDUCED', `${bits} bits for each sample became ${kept}.`)

/** What the final pixels look like, collected while they are written. */
export class SeenRows {
  /** Every pixel so far equals the first one. */
  flat = true
  /** At least one pixel is not opaque, and every pixel is fully transparent. */
  transparent = false
  empty = true
  /** Some pixels are neither opaque nor fully transparent. */
  partial = false
  /** What a damaged file lost. */
  damage: string | undefined
  /** Bits of each sample that the encoder receives. */
  readonly bits: number
  readonly #pixels: number
  readonly #bytes: number
  readonly #alpha: boolean
  readonly #first: Uint8Array
  readonly #count: boolean
  #equal = 0
  #compared = 0
  #rows = 0

  /** `count` also counts the pixels that repeat, which only a choice of format needs. */
  constructor(
    { width, height, pixelFormat }: Pick<EncodeRequest, 'width' | 'height' | 'pixelFormat'>,
    count: boolean,
  ) {
    this.#count = count
    const { channels, bytesPerSample } = pixelStorage(pixelFormat)
    this.bits = 8 * bytesPerSample
    this.#pixels = width * height
    this.#bytes = channels * bytesPerSample
    this.#alpha = channels === 4 && this.bits <= 16
    this.#first = new Uint8Array(this.#bytes)
    if (!this.#alpha) this.empty = false
  }

  /** The share of pixels equal to their left neighbour. High on screenshots, low on photos. */
  get repeated() {
    return this.#compared ? this.#equal / this.#compared : 0
  }

  get blank() {
    return this.#pixels > 1 && this.#rows > 0 && (this.flat || this.empty)
  }

  add({ data, width, height, stride }: PixelBlock) {
    const bytes = this.#bytes
    if (!this.#rows) this.#first.set(data.subarray(0, bytes))
    for (let y = 0; y < height; y++) {
      const start = y * stride
      const end = start + width * bytes
      if (this.#count) this.#equal += equalNeighbours(data, start, end, bytes)
      if (this.flat && !repeats(data, start, end, this.#first)) this.flat = false
      if (this.#alpha && !(this.partial && !this.empty)) this.#addAlpha(data, start, end)
    }
    this.#compared += (width - 1) * height
    this.#rows += height
  }

  #addAlpha(data: Uint8Array, start: number, end: number) {
    const bytes = this.#bytes
    const wide = bytes === 8
    for (let p = start + bytes - 1; p < end; p += bytes) {
      const high = data[p] ?? 0
      const low = wide ? (data[p - 1] ?? 0) : high
      if (high === 255 && low === 255) this.empty = false
      else {
        this.transparent = true
        if (high || low) {
          this.partial = true
          this.empty = false
        }
      }
    }
  }
}

function equalNeighbours(data: Uint8Array, start: number, end: number, bytes: number) {
  let equal = 0
  if (bytes === 1) {
    for (let p = start + 1; p < end; p++) if (data[p] === data[p - 1]) equal++
  } else if (bytes === 3) {
    for (let p = start + 3; p < end; p += 3)
      if (data[p] === data[p - 3] && data[p + 1] === data[p - 2] && data[p + 2] === data[p - 1])
        equal++
  } else {
    for (let p = start + bytes; p < end; p += bytes) {
      let i = 0
      while (i < bytes && data[p + i] === data[p + i - bytes]) i++
      if (i === bytes) equal++
    }
  }
  return equal
}

function repeats(data: Uint8Array, start: number, end: number, first: Uint8Array) {
  const bytes = first.length
  for (let p = start, i = 0; p < end; p++) {
    if (data[p] !== first[i]) return false
    if (++i === bytes) i = 0
  }
  return true
}

/** Look at every row before the encoder gets it. */
export const watched = (encoder: ImageEncoder, seen: SeenRows): ImageEncoder => ({
  async write(block) {
    seen.add(block)
    await encoder.write(block)
  },
  finish: () => encoder.finish(),
  async abort(reason) {
    await encoder.abort?.(reason)
  },
})
