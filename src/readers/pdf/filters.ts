import { paeth } from '../../codecs/png-common.ts'
import { inflateWebPng } from '../../codecs/png-inflate.ts'
import { ImageError, invalidInput, unsupportedOperation } from '../../errors.ts'
import { bad, bound, type Dict, hex, integer, space } from './syntax.ts'

const aliases = new Map(
  Object.entries({
    Fl: 'FlateDecode',
    AHx: 'ASCIIHexDecode',
    A85: 'ASCII85Decode',
    RL: 'RunLengthDecode',
    LZW: 'LZWDecode',
    CCF: 'CCITTFaxDecode',
    DCT: 'DCTDecode',
  }),
)
export const filterName = (s: string) => aliases.get(s) ?? s

class Output {
  data = new Uint8Array(4096)
  n = 0
  max: number
  constructor(max: number) {
    this.max = max
  }
  reserve(count: number) {
    const size = this.n + count
    bound(size <= this.max)
    if (size > this.data.length) {
      const bigger = new Uint8Array(Math.min(this.max, Math.max(size, this.data.length * 2)))
      bigger.set(this.data)
      this.data = bigger
    }
  }
  bytes() {
    return this.data.subarray(0, this.n)
  }
}
function ascii85(b: Uint8Array, out: Output) {
  let n = 0,
    x = 0
  for (let i = 0; i <= b.length; i++) {
    const c = b[i] ?? 126
    if (space(c)) continue
    if (c === 126) {
      if (n === 1) bad()
      if (!n) break
      for (let k = n; k < 5; k++) x = x * 85 + 84
    } else if (c === 122 && !n) n = 5
    else {
      if (c < 33 || c > 117) bad()
      x = x * 85 + c - 33
      if (++n < 5) continue
    }
    if (x > 0xffffffff) bad()
    out.reserve(n - 1)
    for (let k = 0; k < n - 1; k++) out.data[out.n++] = x >>> (24 - k * 8)
    if (c === 126) break
    n = x = 0
  }
}
function runs(b: Uint8Array, out: Output) {
  for (let i = 0; i < b.length; ) {
    const code = b[i++] ?? 0
    if (code === 128) return
    const count = code < 128 ? code + 1 : 257 - code
    out.reserve(count)
    if (code < 128) {
      if (i + count > b.length) bad()
      out.data.set(b.subarray(i, i + count), out.n)
      i += count
    } else {
      if (i >= b.length) bad()
      out.data.fill(b[i++] ?? 0, out.n, out.n + count)
    }
    out.n += count
  }
}
// PDF streams can have unknown length and either code width convention.
function lzw(b: Uint8Array, out: Output, early: number) {
  const offset = new Uint32Array(4096),
    length = new Uint16Array(4096)
  let bits = 9,
    next = 258,
    p = 0,
    last = -1
  while (p + bits <= b.length * 8) {
    const i = p >> 3
    const code =
      ((((b[i] ?? 0) << 16) | ((b[i + 1] ?? 0) << 8) | (b[i + 2] ?? 0)) >>> (24 - bits - (p & 7))) &
      ((1 << bits) - 1)
    p += bits
    if (code === 257) return
    if (code === 256) {
      bits = 9
      next = 258
      last = -1
      continue
    }
    const start = out.n
    if (code < 256) {
      out.reserve(1)
      out.data[out.n++] = code
    } else {
      if (code > next || last < 0) bad()
      const at = code === next ? last : (offset[code] ?? 0)
      const size = code === next ? start - last + 1 : (length[code] ?? 0)
      out.reserve(size)
      for (let j = 0; j < size; j++) out.data[out.n++] = out.data[at + j] ?? 0
    }
    if (last >= 0 && next < 4096) {
      offset[next] = last
      length[next++] = start - last + 1
      if (bits < 12 && next + early === 1 << bits) bits++
    }
    last = start
  }
  bad()
}
export function sample(b: Uint8Array, bit: number, bits: number) {
  const i = bit >>> 3
  if (bits === 16) return ((b[i] ?? 0) << 8) | (b[i + 1] ?? 0)
  return ((b[i] ?? 0) >>> (8 - bits - (bit & 7))) & ((1 << bits) - 1)
}
export function predictor(d: Dict) {
  const mode = integer(d.get('Predictor') ?? 1)
  if (mode === 1) return
  const colors = integer(d.get('Colors') ?? 1, 1),
    bits = integer(d.get('BitsPerComponent') ?? 8, 1)
  const samples = colors * integer(d.get('Columns') ?? 1, 1)
  const row = Math.ceil((samples * bits) / 8),
    step = Math.ceil((colors * bits) / 8)
  if (![1, 2, 4, 8, 16].includes(bits) || (mode !== 2 && (mode < 10 || mode > 15))) bad()
  const stride = mode === 2 ? row : row + 1
  // Keep the last reconstructed PNG row when a new band arrives.
  let previous: Uint8Array | undefined
  /** Bytes in `count` stored bytes. The last row of PNG filters can end with the picture. */
  const lengthOf = (count: number) => (mode === 2 ? count : count - Math.ceil(count / stride))
  /** With `part`, the result ends before a row that has no known filter. */
  function undo(b: Uint8Array, part = false) {
    if (mode === 2 && b.length % stride) bad()
    if (mode === 2) {
      for (let y = 0; y < b.length; y += row)
        for (let i = colors; i < samples; i++) {
          const bit = y * 8 + i * bits,
            at = bit >> 3
          const v = sample(b, bit, bits) + sample(b, bit - colors * bits, bits)
          if (bits === 16) {
            b[at] = v >> 8
            b[at + 1] = v
          } else {
            const shift = 8 - bits - (bit & 7),
              mask = ((1 << bits) - 1) << shift
            b[at] = ((b[at] ?? 0) & ~mask) | ((v << shift) & mask)
          }
        }
      return b
    }
    let p = 0
    for (let i = 0; i < b.length; ) {
      const f = b[i++] ?? 0
      if (f > 4) {
        if (part) break
        bad()
      }
      const above = p ? b : previous
      let up = p ? p - row : 0
      for (let x = 0; x < row && i < b.length; x++, up++) {
        const a = x >= step ? (b[p - step] ?? 0) : 0,
          u = above?.[up] ?? 0,
          c = x >= step ? (above?.[up - step] ?? 0) : 0
        const v = f === 4 ? paeth(a, u, c) : f === 3 ? (a + u) >> 1 : f === 2 ? u : f === 1 ? a : 0
        b[p++] = (b[i++] ?? 0) + v
      }
    }
    if (p >= row && p % row === 0) {
      previous ??= new Uint8Array(row)
      previous.set(b.subarray(p - row, p))
    }
    return b.subarray(0, p)
  }
  return { row, stride, lengthOf, undo }
}

async function* pieces(b: Uint8Array, end: number) {
  const step = end < 1 << 20 ? 2048 : 8192
  for (let i = 0; i < end; i += step) yield Uint8Array.from(b.subarray(i, Math.min(end, i + step)))
}

export const damageNote = 'Damaged data. The part after the damage is missing or wrong.'
export const damagedData = () =>
  invalidInput('A compressed part of the PDF is damaged. Save a new copy with a PDF program.')
export const isDamage = (error: unknown): error is ImageError =>
  error instanceof ImageError && error.code === 'INVALID_INPUT'

// Some writers include the line ending in Length. A checksum can also end
// in whitespace. Retry only on failure and never emit the same prefix twice.
export async function* inflate(b: Uint8Array, max: number) {
  const chunks =
    typeof DecompressionStream === 'function'
      ? undefined
      : (await import('../../compression/inflate.ts')).inflateChunks
  let sent = 0
  for (let end = b.length; ; end--) {
    let skip = sent
    try {
      const input = pieces(b, end)
      const stream = !chunks ? inflateWebPng(input, max) : chunks(input, 'deflate', max, 'PDF')
      for await (const chunk of stream) {
        if (skip >= chunk.length) {
          skip -= chunk.length
          continue
        }
        sent += chunk.length - skip
        yield skip ? chunk.subarray(skip) : chunk
        skip = 0
      }
      if (skip) bad()
      return
    } catch (error) {
      if (!isDamage(error)) {
        if (error instanceof ImageError && error.code === 'LIMIT_EXCEEDED') bound(false)
        throw error
      }
      if (b.length - end === 2 || !space(b[end - 1] ?? 1)) throw damagedData()
    }
  }
}

export async function decodeFilter(
  b: Uint8Array,
  filter: string,
  d: Dict,
  max: number,
  expected?: number,
  /** Without it, damaged data is an error. With it, the result is what comes before the damage. */
  damaged?: () => void,
): Promise<Uint8Array> {
  const out = new Output(max)
  let whole = true
  if (filter === 'ASCIIHexDecode') {
    bound(b.length <= 2 * max)
    return hex(b)
  }
  try {
    if (filter === 'ASCII85Decode') ascii85(b, out)
    else if (filter === 'RunLengthDecode') runs(b, out)
    else if (filter === 'LZWDecode') lzw(b, out, integer(d.get('EarlyChange') ?? 1))
    else if (filter === 'FlateDecode') {
      if (expected && expected <= max) out.data = new Uint8Array(expected)
      for await (const chunk of inflate(b, max)) {
        out.reserve(chunk.length)
        out.data.set(chunk, out.n)
        out.n += chunk.length
      }
    } else
      throw unsupportedOperation(
        'Unsupported PDF stream filter. Export this picture with a PDF program.',
      )
  } catch (error) {
    if (!damaged || !isDamage(error)) throw error
    whole = false
    damaged()
  }
  const data = out.bytes()
  if (filter !== 'FlateDecode' && filter !== 'LZWDecode') return data
  const rows = predictor(d)
  if (!rows) return data
  // Damage can end in the middle of a row. Before that, it can give rows that make no sense.
  const full = whole ? data.length : data.length - (data.length % rows.stride)
  const result = rows.undo(data.subarray(0, full), !!damaged)
  if (whole && result.length < rows.lengthOf(full)) damaged?.()
  return result
}
