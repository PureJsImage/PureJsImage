import { invalidInput } from '../../../errors.ts'
import type { Plane } from './unpack.ts'

function bad(): never {
  throw invalidInput('Invalid OpenEXR PIZ data')
}

class Bits {
  readonly data: Uint8Array
  pos: number
  end: number
  constructor(data: Uint8Array, start: number, length: number) {
    this.data = data
    this.pos = start * 8
    this.end = this.pos + length
    if (this.end > data.length * 8) bad()
  }
  read(n: number) {
    if (this.pos + n > this.end) bad()
    let value = 0
    while (n-- > 0) {
      const p = this.pos++
      value = value * 2 + (((this.data[p >>> 3] ?? 0) >> (7 - (p & 7))) & 1)
    }
    return value
  }
}

function huffman(data: Uint8Array, size: number) {
  if (data.length < 20) bad()
  const view = new DataView(data.buffer, data.byteOffset, data.length)
  const low = view.getUint32(0, true),
    high = view.getUint32(4, true)
  const bytes = view.getUint32(8, true),
    length = view.getUint32(12, true)
  if (high > 65536 || high <= low || 20 + bytes + Math.ceil(length / 8) !== data.length) bad()
  const table = new Bits(data, 20, bytes * 8)
  const sizes = new Uint8Array(high + 1)
  const counts = new Uint32Array(59)
  for (let i = low; i <= high; ) {
    const n = table.read(6)
    if (n >= 59) {
      i += n === 63 ? 6 + table.read(8) : n - 57
      if (i > high + 1) bad()
    } else {
      sizes[i++] = n
      if (n) counts[n] = (counts[n] ?? 0) + 1
    }
  }
  // Longer codes occupy the lower branches of the prefix tree.
  const first = new Uint32Array(59),
    offsets = new Uint32Array(59)
  let code = 0,
    total = 0
  for (let n = 58; n > 0; n--) {
    const count = counts[n] ?? 0
    first[n] = code
    offsets[n] = total
    total += count
    code += count
    if (code & 1) bad()
    code >>>= 1
  }
  if (code !== 1) bad()
  const symbols = new Uint32Array(total)
  const next = offsets.slice()
  for (let i = low; i <= high; i++) {
    const n = sizes[i] ?? 0
    if (n) {
      const pos = next[n] ?? 0
      symbols[pos] = i
      next[n] = pos + 1
    }
  }
  const bits = new Bits(data, 20 + bytes, length)
  const out = new Uint16Array(size)
  let written = 0
  while (bits.pos < bits.end) {
    if (written >= size) bad()
    let value = 0,
      n = 0
    do {
      if (++n > 58) bad()
      value = value * 2 + bits.read(1)
    } while (value < (first[n] ?? 0))
    const index = value - (first[n] ?? 0)
    if (index >= (counts[n] ?? 0)) bad()
    const symbol = symbols[(offsets[n] ?? 0) + index] ?? bad()
    if (symbol === high) {
      const run = bits.read(8)
      if (!written || written + run > size) bad()
      out.fill(out[written - 1] ?? 0, written, written + run)
      written += run
    } else out[written++] = symbol
  }
  if (written !== size) bad()
  return out
}

function pair(words: Uint16Array, a: number, b: number, small: boolean) {
  const m = words[a] ?? 0,
    d = words[b] ?? 0
  if (small) {
    const delta = (d << 16) >> 16
    const left = ((m << 16) >> 16) + ((delta + 1) >> 1)
    words[a] = left
    words[b] = left - delta
  } else {
    const right = m - (d >>> 1)
    words[a] = right + d - 32768
    words[b] = right
  }
}

function inverse(
  words: Uint16Array,
  base: number,
  width: number,
  height: number,
  step: number,
  small: boolean,
) {
  const stride = width * step
  let scale = 1
  while (2 * scale <= Math.min(width, height)) scale *= 2
  for (let s = scale / 2; s >= 1; s /= 2) {
    for (let y = 0; y + 2 * s <= height; y += 2 * s) {
      for (let x = 0; x + s <= width; x += s)
        pair(words, base + y * stride + x * step, base + (y + s) * stride + x * step, small)
    }
    for (let y = 0; y + s <= height; y += s) {
      for (let x = 0; x + 2 * s <= width; x += 2 * s)
        pair(words, base + y * stride + x * step, base + y * stride + (x + s) * step, small)
    }
  }
}

export function piz(data: Uint8Array, planes: Plane[], size: number) {
  const view = new DataView(data.buffer, data.byteOffset, data.length)
  if (data.length < 8) bad()
  const start = view.getUint16(0, true),
    end = view.getUint16(2, true)
  const pos = 4 + Math.max(0, end - start + 1)
  if (end >= 8192 || pos + 4 > data.length || view.getUint32(pos, true) !== data.length - pos - 4)
    bad()
  const lut = new Uint16Array(65536)
  let entries = 1
  for (let i = 4; i < pos; i++) {
    const byte = data[i] ?? 0
    for (let bit = 0; bit < 8; bit++)
      if (byte & (1 << bit)) lut[entries++] = (i - 4 + start) * 8 + bit
  }
  const words = huffman(data.subarray(pos + 4), size / 2)
  for (const p of planes) {
    const step = p.channel.bytes / 2
    for (let i = 0; i < step; i++)
      inverse(words, p.offset / 2 + i, p.width, p.height, step, entries <= 16384)
  }
  const out = new Uint8Array(size)
  const result = new DataView(out.buffer)
  for (let i = 0; i < words.length; i++) {
    const word = words[i] ?? 0
    if (word >= entries) bad()
    result.setUint16(i * 2, lut[word] ?? 0, true)
  }
  return out
}
