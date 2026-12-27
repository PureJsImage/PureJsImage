import { Jpeg2000MqDecoder } from '../../codecs/jpeg2000-mq.ts'
import { invalidInput, limitExceeded, unsupportedOperation } from '../../errors.ts'

export function bad(reason = 'invalid data'): never {
  throw invalidInput(`JBIG2 has ${reason}. Export the scan again.`)
}
export function unsupported(reason: string): never {
  throw unsupportedOperation(`Use a PDF program for JBIG2 with ${reason}.`)
}
export function bound(ok: boolean) {
  if (!ok) throw limitExceeded('JBIG2 exceeds the size or work limit. Export a smaller scan.')
}

export class Budget {
  bytes = 64 << 20
  /** Pixels to decode and draw. A larger page has more. */
  work = 16_000_000
  spent = 0
  symbols = 65536
  area = 32_000_000
  references = 65536
  segments = 16384
  reserve(bytes: number) {
    this.bytes -= bytes
    bound(bytes >= 0 && this.bytes >= 0)
  }
  spend(work: number) {
    this.spent += work
    bound(work >= 0 && this.spent <= this.work)
  }
}

export class Input {
  data: Uint8Array
  pos = 0
  bit = 0
  constructor(data: Uint8Array) {
    this.data = data
  }
  byte() {
    return this.data[this.pos++] ?? bad('a short segment')
  }
  signed() {
    return (this.byte() << 24) >> 24
  }
  u16() {
    return this.byte() * 256 + this.byte()
  }
  u32() {
    return this.u16() * 65536 + this.u16()
  }
  take(n: number) {
    const start = this.pos
    this.pos += n
    if (n < 0 || this.pos > this.data.length) bad('a short segment')
    return this.data.subarray(start, this.pos)
  }
  rest() {
    return this.take(this.data.length - this.pos)
  }
  bits(n: number) {
    let v = 0
    for (let i = 0; i < n; i++) {
      const b = this.data[this.pos] ?? bad('a short Huffman stream')
      v = v * 2 + ((b >> (7 - this.bit)) & 1)
      if (++this.bit === 8) {
        this.bit = 0
        this.pos++
      }
    }
    return v
  }
  align() {
    if (this.bit) {
      this.pos++
      this.bit = 0
    }
  }
}

// T.88 Annex E uses the same decision procedure as JPEG 2000.
export function arithmetic(data: Uint8Array) {
  if (data.at(-2) !== 255 || data.at(-1) !== 172) bad('no arithmetic end marker')
  for (let i = 0; i < data.length - 2; i++)
    if (data[i] === 255 && (data[i + 1] ?? 0) > 143) bad('an early arithmetic marker')
  return new Jpeg2000MqDecoder(data)
}
export type MQ = Jpeg2000MqDecoder

export const maxPixels = 24_000_000

export class Bitmap {
  w: number
  h: number
  stride: number
  data: Uint8Array
  constructor(b: Budget, w: number, h: number, fill = 0, data?: Uint8Array, limit = maxPixels) {
    if (w <= 0 || h <= 0) bad('an empty bitmap')
    bound(w <= 100000 && h <= 100000 && w * h <= limit)
    this.w = w
    this.h = h
    this.stride = Math.ceil(w / 8)
    const size = this.stride * h
    b.reserve(size)
    this.data = data ?? new Uint8Array(size)
    if (fill) this.data.fill(255)
  }
  get(x: number, y: number) {
    if (x < 0 || x >= this.w || y < 0 || y >= this.h) return 0
    return ((this.data[y * this.stride + (x >> 3)] ?? 0) >> (7 - (x & 7))) & 1
  }
  set(x: number, y: number) {
    const i = y * this.stride + (x >> 3)
    this.data[i] = (this.data[i] ?? 0) | (128 >> (x & 7))
  }
  // Clip both rectangles before reading either row. Each destination byte
  // overlaps at most two source bytes. Preserve bits outside the rectangle.
  draw(b: Budget, src: Bitmap, x: number, y: number, op: number) {
    if (op > 4) bad('an invalid combination operator')
    const left = Math.max(0, x),
      right = Math.min(this.w, x + src.w)
    const top = Math.max(0, y),
      bottom = Math.min(this.h, y + src.h)
    if (right <= left || bottom <= top) return
    b.spend((right - left) * (bottom - top))
    const start = left >> 3,
      end = (right - 1) >> 3,
      shift = x & 7
    for (let row = top; row < bottom; row++) {
      let dst = row * this.stride + start
      const from = (row - y) * src.stride
      let p = from + start - (x >> 3)
      for (let i = start; i <= end; i++, dst++, p++) {
        const mask =
          (i === start ? 255 >> (left & 7) : 255) & (i === end ? 255 << (-right & 7) : 255)
        const s = ((src.data[p - 1] ?? 0) << (8 - shift)) | ((src.data[p] ?? 0) >> shift)
        const d = this.data[dst] ?? 0
        const value =
          op === 0 ? d | s : op === 1 ? d & s : op === 2 ? d ^ s : op === 3 ? ~(d ^ s) : s
        this.data[dst] = (d & ~mask) | (value & mask)
      }
    }
  }
}
