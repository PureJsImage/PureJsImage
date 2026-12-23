import { invalidInput } from '../errors.ts'
import { htVlc } from './jpeg2000-ht-vlc.ts'
import type { CodeBlockChunk } from './jpeg2000-packets.ts'

const melOrder = Uint8Array.of(0, 0, 0, 1, 1, 1, 2, 2, 2, 3, 3, 4, 5)

// The two ends of the cleanup suffix share a termination byte. MEL
// reads from the left, MSB first. VLC reads from the right, LSB first.
export class HtDecoder {
  readonly samples = new Int32Array(4096)
  data: Uint8Array
  melPos = 0
  melEnd = 0
  melByte = 0
  melBits = 0
  state = 0
  zeros = 0
  event = false
  reverse = 0
  reverseStart = 0
  reverseBits = 0
  reverseValue = 0
  unstuff = false
  forward = 0
  forwardEnd = 0
  forwardBits = 0
  forwardValue = 0
  stuffed = false
  constructor(data: Uint8Array) {
    this.data = data
  }

  readonly joined = new Uint8Array(2048)
  // Each cleanup replaces earlier sets. Placeholder passes still count
  // when locating the coded bit plane. A refinement segment may be
  // split between two packets, one for each pass.
  decode(
    chunks: readonly CodeBlockChunk[],
    width: number,
    height: number,
    magnitudeBits: number,
    zeroPlanes: number,
    causal: boolean,
  ): number {
    let latest = -1
    let passes = 0
    let plane = 0
    for (let i = 0; i < chunks.length; i++) {
      const part = chunks[i]
      if (!part) throw invalidInput('Missing HTJ2K segment')
      if (passes % 3 === 0 && part.end > part.start) {
        latest = i
        plane = magnitudeBits - zeroPlanes - 1 - Math.floor((passes + part.codingPasses - 1) / 3)
      }
      passes += part.codingPasses
    }
    const chunk = chunks[latest]
    if (!chunk) {
      for (const part of chunks)
        if (part.start !== part.end) throw invalidInput('HTJ2K refinement has no cleanup')
      return -1
    }
    if (plane < 0) throw invalidInput('Invalid HTJ2K bit plane')
    this.cleanup(chunk.start, chunk.end, width, height, magnitudeBits - plane)
    const ref = chunks[latest + 1]
    if (!ref) return plane
    const tail = ref.codingPasses === 1 ? chunks[latest + 2] : undefined
    const size = ref.end - ref.start
    const extra = tail ? tail.end - tail.start : 0
    if (!size && !extra) return plane
    if (!plane) throw invalidInput('HTJ2K refinement exceeds the subband precision')
    if (tail && extra) {
      // At most two significance bits and one refinement bit per sample.
      if (size + extra > 2048) throw invalidInput('HTJ2K refinement segment is too long')
      const input = this.data
      for (let i = 0; i < size; i++) this.joined[i] = input[ref.start + i] ?? 0
      for (let i = 0; i < extra; i++) this.joined[size + i] = input[tail.start + i] ?? 0
      this.data = this.joined
      this.refine(width, height, 0, size + extra, true, causal)
      this.data = input
    } else {
      this.refine(width, height, ref.start, ref.end, ref.codingPasses === 2 || !!tail, causal)
    }
    return plane - 1
  }

  melBit(): number {
    if (!this.melBits) {
      this.melBits = this.melByte === 255 ? 7 : 8
      const pos = this.melPos++
      this.melByte = pos >= this.melEnd ? 255 : (this.data[pos] ?? 0)
      if (this.melPos === this.melEnd) this.melByte |= 15
    }
    return (this.melByte >>> --this.melBits) & 1
  }

  mel(): boolean {
    while (!this.zeros && !this.event) {
      const order = melOrder[this.state] ?? 0
      if (this.melBit()) {
        this.zeros = 1 << order
        if (this.state < 12) this.state++
      } else {
        for (let i = 0; i < order; i++) this.zeros = 2 * this.zeros + this.melBit()
        this.event = true
        if (this.state) this.state--
      }
    }
    if (this.zeros) {
      this.zeros--
      return false
    }
    this.event = false
    return true
  }

  peek(): number {
    if (this.reverseBits < 7) {
      const pos = this.reverse--
      const byte = pos >= this.reverseStart ? (this.data[pos] ?? 0) : 0
      this.reverseValue |= byte << this.reverseBits
      this.reverseBits += this.unstuff && (byte & 127) === 127 ? 7 : 8
      this.unstuff = byte > 143
    }
    return this.reverseValue & 127
  }

  take(n: number): number {
    const bits = this.peek() & ((1 << n) - 1)
    this.reverseValue >>>= n
    this.reverseBits -= n
    return bits
  }

  prefix(): number {
    const bits = this.peek()
    const n = bits & 1 ? 1 : bits & 2 ? 2 : 3
    this.reverseValue >>>= n
    this.reverseBits -= n
    return (bits & 7) === 0 ? 5 : n
  }

  suffix(base: number): number {
    return base < 3 ? base : base + this.take(base === 3 ? 1 : 5)
  }

  symbol(context: number): number {
    if (!(context & 7) && !this.mel()) return 0
    const word = htVlc[context * 128 + this.peek()] ?? 0
    const length = word & 7
    this.reverseValue >>>= length
    this.reverseBits -= length
    return word
  }

  magnitude(n: number, fill: number): number {
    if (n > 24) {
      const low = this.magnitude(16, fill)
      return low | (this.magnitude(n - 16, fill) << 16)
    }
    while (this.forwardBits < n) {
      const pos = this.forward++
      const byte = pos < this.forwardEnd ? (this.data[pos] ?? 0) : fill
      this.forwardValue |= byte << this.forwardBits
      this.forwardBits += this.stuffed ? 7 : 8
      this.stuffed = byte === 255
    }
    const value = this.forwardValue & ((1 << n) - 1)
    this.forwardValue >>>= n
    this.forwardBits -= n
    return value
  }

  // Each quad lists the two left samples before the two right ones.
  // With two or more significant samples, predict the magnitude length
  // from the four adjacent coefficients in the preceding row.
  quad(
    index: number,
    x: number,
    width: number,
    height: number,
    symbol: number,
    u: number,
    limit: number,
  ): void {
    const rho = (symbol >> 3) & 15
    if (!rho) return
    let k = 1
    const a = this.samples
    if (index >= width && rho & (rho - 1)) {
      const p = index - width
      const max = Math.max(
        x ? Math.abs(a[p - 1] ?? 0) : 0,
        Math.abs(a[p] ?? 0),
        x + 1 < width ? Math.abs(a[p + 1] ?? 0) : 0,
        x + 2 < width ? Math.abs(a[p + 2] ?? 0) : 0,
      )
      if (max) k = Math.max(1, 31 - Math.clz32(2 * max - 1))
    }
    const bits = u + k
    if (bits > limit + 1 || bits > 31)
      throw invalidInput('HTJ2K magnitude exceeds the subband precision')
    for (let i = 0; i < 4; i++) {
      if (!(rho & (1 << i))) continue
      const pos = index + (i >> 1) + (i & 1) * width
      if (x + (i >> 1) >= width || pos >= width * height)
        throw invalidInput('HTJ2K significance falls outside the block')
      const n = bits - ((symbol >> (8 + i)) & 1)
      const v = this.magnitude(n, 255) | (((symbol >> (12 + i)) & 1) << n)
      const m = (v >>> 1) + 1
      a[pos] = v & 1 ? -m : m
    }
  }

  context(x: number, y: number, width: number, west: number): number {
    if (!y) return ((west >> 1) & 6) | (west & 3 ? 1 : 0)
    const p = (y - 1) * width + x
    const a = this.samples
    return (
      8 |
      ((x && a[p - 1]) || a[p] ? 1 : 0) |
      (west & 12 ? 2 : 0) |
      ((x + 1 < width && a[p + 1]) || (x + 2 < width && a[p + 2]) ? 4 : 0)
    )
  }

  // In a stripe of four rows, each group of four columns sends
  // significance decisions first, then signs in the same order.
  onlyPropagation = false
  readonly signs = new Uint16Array(16)

  refine(
    width: number,
    height: number,
    start: number,
    end: number,
    hasMrp: boolean,
    causal: boolean,
  ): void {
    this.forward = start
    this.forwardEnd = end
    this.forwardBits = this.forwardValue = 0
    this.stuffed = false
    this.reverse = end - 1
    this.reverseStart = start
    this.reverseBits = this.reverseValue = 0
    this.unstuff = true
    this.onlyPropagation = !hasMrp
    const a = this.samples
    for (let y = 0; y < height; y += 4) {
      const bottom = Math.min(y + 4, height)
      for (let x = 0; x < width; x += 4) {
        let count = 0
        const right = Math.min(x + 4, width)
        for (let col = x; col < right; col++) {
          for (let row = y; row < bottom; row++) {
            const p = row * width + col
            const value = a[p] ?? 0
            if (value) {
              // Cleanup samples without an MRP stay at the bin midpoint.
              const low = hasMrp ? this.take(1) : 1
              a[p] = value * 2 + (value > 0 ? low : -low)
              continue
            }
            const west = col > 0
            const east = col + 1 < width
            const above = p - width
            const below = p + width
            const neighbor =
              (west && a[p - 1]) ||
              (east && a[p + 1]) ||
              (row > 0 && (a[above] || (west && a[above - 1]) || (east && a[above + 1]))) ||
              (row + 1 < (causal ? bottom : height) &&
                (a[below] || (west && a[below - 1]) || (east && a[below + 1])))
            if (neighbor && this.magnitude(1, 0)) {
              a[p] = 1
              this.signs[count++] = p
            }
          }
        }
        for (let i = 0; i < count; i++) if (this.magnitude(1, 0)) a[this.signs[i] ?? 0] = -1
      }
    }
  }

  cleanup(start: number, end: number, width: number, height: number, limit: number): void {
    const last = this.data[end - 2] ?? 0
    const size = ((this.data[end - 1] ?? 0) << 4) + (last & 15)
    if (size < 2 || size > 4079 || size > end - start || limit < 1 || width * height > 4096)
      throw invalidInput('Invalid HTJ2K cleanup length or precision')
    this.onlyPropagation = false
    this.melPos = this.forwardEnd = this.reverseStart = end - size
    this.melEnd = end - 1
    this.melBits = this.melByte = this.state = this.zeros = 0
    this.event = false
    this.forward = start
    this.forwardBits = this.forwardValue = 0
    this.stuffed = false
    this.reverse = end - 3
    this.unstuff = last >= 144
    this.reverseBits = (last & 112) === 112 ? 3 : 4
    this.reverseValue = (last >> 4) & ((1 << this.reverseBits) - 1)
    this.samples.fill(0, 0, width * height)
    for (let y = 0; y < height; y += 2) {
      let west = 0
      for (let x = 0; x < width; x += 4) {
        const left = this.symbol(this.context(x, y, width, west))
        const right =
          x + 2 < width ? this.symbol(this.context(x + 2, y, width, (left >> 3) & 15)) : 0
        west = (right >> 3) & 15
        let u = 0
        let v = 0
        // UVLC codes the pair of prefixes before either suffix.
        // On the first row a MEL event selects the joint offset of two.
        if (left & right & 128 && !y) {
          const bothLarge = this.mel()
          const first = this.prefix()
          if (!bothLarge && first >= 3) {
            v = 1 + this.take(1)
            u = this.suffix(first)
          } else {
            const second = this.prefix()
            u = this.suffix(first) + (bothLarge ? 2 : 0)
            v = this.suffix(second) + (bothLarge ? 2 : 0)
          }
        } else {
          const first = left & 128 ? this.prefix() : 0
          const second = right & 128 ? this.prefix() : 0
          u = this.suffix(first)
          v = this.suffix(second)
        }
        const index = y * width + x
        this.quad(index, x, width, height, left, u, limit)
        this.quad(index + 2, x + 2, width, height, right, v, limit)
      }
    }
    // MEL and VLC may share one byte. A seven-bit VLC lookup may also
    // have prefetched a byte. MagSgn may omit a final all-ones byte.
    if (
      this.forward > this.forwardEnd + 1 ||
      this.melPos - this.reverse > 2 + Number(this.reverseBits >= 7)
    )
      throw invalidInput('HTJ2K cleanup streams exceed their segment')
  }
}
