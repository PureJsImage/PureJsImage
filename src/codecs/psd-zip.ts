import { throwIfAborted } from '../abort.ts'
import { invalidInput, limitExceeded, truncatedInput } from '../errors.ts'
import type { ImageSource } from '../source.ts'
import type { Span } from './psd-file.ts'

const damaged = () => invalidInput('Invalid ZIP stream in the merged PSD picture')
const cutOff = () => truncatedInput('The ZIP data of this PSD is cut off')

// DecompressionStream rejects trailing data and does not report how many bytes it used.
// Walk the Deflate codes to find the end. The stream decoder checks distances and Adler-32.
class Bits {
  data: Uint8Array = new Uint8Array()
  offset = 0
  bit = 0

  take(n: number) {
    const i = this.bit >>> 3
    const word =
      (this.data[i] ?? 0) | ((this.data[i + 1] ?? 0) << 8) | ((this.data[i + 2] ?? 0) << 16)
    const value = (word >>> (this.bit & 7)) & ((1 << n) - 1)
    this.bit += n
    if (this.bit > this.data.length * 8) throw cutOff()
    return value
  }
}

// Canonical codes in order of length, then symbol.
class Tree {
  readonly counts = new Uint16Array(16)
  readonly symbols = new Uint16Array(288)
  readonly starts = new Uint16Array(16)

  set(lengths: Uint8Array, start: number, end: number) {
    const { counts, starts, symbols } = this
    counts.fill(0)
    for (let i = start; i < end; i++) {
      const n = lengths[i] ?? 0
      if (n) counts[n] = (counts[n] ?? 0) + 1
    }
    let left = 1,
      at = 0
    for (let n = 1; n <= 15; n++) {
      const count = counts[n] ?? 0
      left = 2 * left - count
      if (left < 0) throw damaged()
      starts[n] = at
      at += count
    }
    for (let i = start; i < end; i++) {
      const n = lengths[i] ?? 0
      if (!n) continue
      const index = starts[n] ?? 0
      symbols[index] = i - start
      starts[n] = index + 1
    }
  }

  read(bits: Bits) {
    let code = 0,
      at = 0
    for (let n = 1; n <= 15; n++) {
      code = 2 * code + bits.take(1)
      const count = this.counts[n] ?? 0
      if (code < count) return this.symbols[at + code] ?? 0
      code -= count
      at += count
    }
    throw damaged()
  }
}

const order = Uint8Array.of(16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15)
const lengths = Uint16Array.of(
  3,
  4,
  5,
  6,
  7,
  8,
  9,
  10,
  11,
  13,
  15,
  17,
  19,
  23,
  27,
  31,
  35,
  43,
  51,
  59,
  67,
  83,
  99,
  115,
  131,
  163,
  195,
  227,
  258,
)

function trees(bits: Bits, fixed: boolean, lit: Tree, dist: Tree, sizes: Uint8Array) {
  if (fixed) {
    sizes.fill(8, 0, 144).fill(9, 144, 256).fill(7, 256, 280).fill(8, 280, 288).fill(5, 288)
    lit.set(sizes, 0, 288)
    dist.set(sizes, 288, 320)
    return
  }
  const literals = 257 + bits.take(5),
    distances = 1 + bits.take(5),
    codes = 4 + bits.take(4)
  if (literals > 286 || distances > 30) throw damaged()
  sizes.fill(0, 0, 19)
  for (let i = 0; i < codes; i++) sizes[order[i] ?? 0] = bits.take(3)
  lit.set(sizes, 0, 19)
  const end = literals + distances
  for (let i = 0; i < end; ) {
    const symbol = lit.read(bits)
    if (symbol < 16) sizes[i++] = symbol
    else {
      if (symbol === 16 && !i) throw damaged()
      const n =
        symbol === 16 ? 3 + bits.take(2) : symbol === 17 ? 3 + bits.take(3) : 11 + bits.take(7)
      if (i + n > end) throw damaged()
      sizes.fill(symbol === 16 ? (sizes[i - 1] ?? 0) : 0, i, i + n)
      i += n
    }
  }
  if (!sizes[256]) throw damaged()
  lit.set(sizes, 0, literals)
  dist.set(sizes, literals, end)
}

/** One zlib stream for the whole picture, or one for each plane as in ImageMagick. */
export async function zipSpans(
  source: ImageSource,
  start: number,
  planeBytes: number,
  channels: number,
  signal?: AbortSignal,
): Promise<Span[]> {
  const bits = new Bits()
  const lit = new Tree(),
    dist = new Tree(),
    sizes = new Uint8Array(320)
  const spans: Span[] = []
  let position = start
  let blocks = 0
  for (let channel = 0; channel < channels; channel++) {
    const offset = position
    position += 2 // zlib header
    bits.bit = (position - bits.offset) * 8
    let produced = 0,
      final = 0,
      header = true
    while (true) {
      // A dynamic table needs at most 316 codes of 7 bits and their repeats.
      // A length and distance together need at most 48 bits.
      if (
        position >= bits.offset + bits.data.length ||
        (bits.offset + bits.data.length < source.size &&
          position + (header ? 512 : 7) > bits.offset + bits.data.length)
      ) {
        throwIfAborted(signal)
        if (position >= source.size) throw cutOff()
        bits.data = await source.read(
          position,
          Math.min(65536, source.size - position),
          signal ? { signal } : {},
        )
        bits.offset = position
        bits.bit &= 7
      }
      if (header) {
        if (++blocks > 1_048_576) throw limitExceeded('Too many Deflate blocks in this PSD')
        final = bits.take(1)
        const type = bits.take(2)
        if (type === 3) throw damaged()
        if (type === 0) {
          bits.bit = (bits.bit + 7) & ~7
          const size = bits.take(16)
          if ((size ^ bits.take(16)) !== 65535) throw damaged()
          bits.bit += 8 * size
          produced += size
        } else {
          trees(bits, type === 1, lit, dist, sizes)
          header = false
        }
      } else {
        const symbol = lit.read(bits)
        if (symbol === 256) header = true
        else if (symbol < 256) produced++
        else {
          const index = symbol - 257
          const base = lengths[index]
          if (!base) throw damaged()
          produced += base + bits.take(index === 28 ? 0 : Math.max(0, (index >> 2) - 1))
          const distance = dist.read(bits)
          if (distance > 29) throw damaged()
          bits.take(Math.max(0, (distance >> 1) - 1))
        }
      }
      if (produced > planeBytes) {
        if (channel) throw damaged()
        return [{ offset: start, length: source.size - start }]
      }
      position = bits.offset + (bits.bit >>> 3)
      if (header && final) break
    }
    position = bits.offset + Math.ceil(bits.bit / 8) + 4
    if (position > source.size) throw cutOff()
    if (produced !== planeBytes) throw damaged()
    spans.push({ offset, length: position - offset })
  }
  if (position !== source.size) throw damaged()
  return spans
}
