import { throwIfAborted, waitForPromise } from '../abort.ts'
import { ImageError, invalidInput, limitExceeded } from '../errors.ts'

// 32 KiB history, one 32 KiB output chunk and under 4 KiB for the two trees and lengths.
// Input belongs to the caller.
export const inflateWorkingBytes = 69632

// Let timers and events of the host run before the chunk goes on. Bare V8 has no timer.
const afterTurn = async <T>(chunk: T, signal?: AbortSignal) => {
  if (typeof setTimeout === 'function') await new Promise((resolve) => setTimeout(resolve, 0))
  throwIfAborted(signal)
  return chunk
}

function bad(): never {
  throw invalidInput('Invalid or incomplete Deflate stream')
}

// RFC 1951. Keep the next bit at the low end. Only suspend to cross an input boundary.
class Bits {
  readonly input: AsyncIterator<Uint8Array>
  bytes: Uint8Array = new Uint8Array(0)
  at = 0
  done = false
  busy = false
  left = 0
  value = 0
  readonly signal: AbortSignal | undefined
  constructor(input: AsyncIterable<Uint8Array>, signal?: AbortSignal) {
    this.signal = signal
    this.input = input[Symbol.asyncIterator]()
  }

  fill(n: number) {
    while (this.left < n && this.at < this.bytes.length) {
      this.value |= (this.bytes[this.at++] ?? 0) << this.left
      this.left += 8
    }
    return this.left >= n
  }

  async more(n: number) {
    while (!this.done && !this.fill(n)) {
      this.busy = true
      const next = await waitForPromise(this.input.next(), this.signal)
      this.busy = false
      if (next.done) this.done = true
      else {
        this.bytes = next.value
        this.at = 0
      }
    }
  }

  async close(failed: boolean) {
    try {
      const closed = this.input.return?.()
      // A generator closes only after its open read. An abort does not wait for that.
      if (this.busy && this.signal?.aborted) closed?.catch(() => undefined)
      else await closed
    } catch (error) {
      if (!failed) throw error
    }
  }

  take(n: number) {
    if (this.left < n) bad()
    const v = this.value & ((1 << n) - 1)
    this.left -= n
    this.value >>>= n
    return v
  }
  async read(n: number) {
    if (!this.fill(n)) await this.more(n)
    return this.take(n)
  }
}

// Canonical codes in symbol order within each length. A distance tree can be empty
// when a block has no matches. A one-symbol tree has just the one-bit code 0.
class Tree {
  readonly counts = new Uint16Array(16)
  readonly symbols = new Uint16Array(288)
  readonly offsets = new Uint16Array(16)
  longest = 0

  build(lengths: Uint8Array, start: number, end: number, kind: 'lengths' | 'literal' | 'distance') {
    const { counts, offsets, symbols } = this
    counts.fill(0)
    this.longest = 0
    for (let i = start; i < end; i++) {
      const n = lengths[i] ?? 0
      counts[n] = (counts[n] ?? 0) + 1
      if (n > this.longest) this.longest = n
    }
    let free = 1
    let at = 0
    for (let n = 1; n <= 15; n++) {
      const count = counts[n] ?? 0
      free = free * 2 - count
      if (free < 0) bad()
      offsets[n] = at
      at += count
    }
    if (free && (kind === 'lengths' || this.longest > 1 || (!at && kind === 'literal'))) bad()
    for (let i = start; i < end; i++) {
      const n = lengths[i] ?? 0
      if (n) {
        const slot = offsets[n] ?? 0
        symbols[slot] = i - start
        offsets[n] = slot + 1
      }
    }
  }

  symbol(bits: Bits) {
    let code = 0,
      at = 0
    for (let n = 1; n <= this.longest; n++) {
      code = 2 * code + bits.take(1)
      const count = this.counts[n] ?? 0
      if (code < count) return this.symbols[at + code] ?? bad()
      code -= count
      at += count
    }
    return bad()
  }
}

const order = Uint8Array.of(16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15)

async function dynamic(bits: Bits, lengths: Uint8Array, literal: Tree, distance: Tree) {
  const a = 257 + (await bits.read(5))
  const b = 1 + (await bits.read(5))
  const c = 4 + (await bits.read(4))
  if (a > 286 || b > 30) bad()
  lengths.fill(0, 0, 19)
  for (let i = 0; i < c; i++) lengths[order[i] ?? 0] = await bits.read(3)
  literal.build(lengths, 0, 19, 'lengths')
  for (let i = 0; i < a + b; ) {
    if (!bits.fill(7)) await bits.more(7)
    const n = literal.symbol(bits)
    if (n < 16) lengths[i++] = n
    else {
      if (n === 16 && !i) bad()
      const repeat = (n === 18 ? 11 : 3) + (await bits.read(n === 16 ? 2 : n === 17 ? 3 : 7))
      if (i + repeat > a + b) bad()
      lengths.fill(n === 16 ? (lengths[i - 1] ?? 0) : 0, i, i + repeat)
      i += repeat
    }
  }
  if (!lengths[256]) bad()
  literal.build(lengths, 0, a, 'literal')
  distance.build(lengths, a, a + b, 'distance')
}

// Use the same byte update for the optional gzip header and the data. No CRC tables.
function crcByte(crc: number, byte: number) {
  crc ^= byte
  for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0)
  return crc
}

// RFC 1952. Scan optional fields without retaining a name, comment or extra data.
async function gzipHeader(bits: Bits) {
  let crc = 0xffffffff
  const update = (b: number) => {
    crc = crcByte(crc, b)
    return b
  }
  const byte = async () => update(await bits.read(8))
  if ((await byte()) !== 31 || (await byte()) !== 139 || (await byte()) !== 8) bad()
  const flags = await byte()
  if (flags & 224) bad()
  for (let i = 0; i < 6; i++) await byte()
  if (flags & 4) {
    const size = (await byte()) + 256 * (await byte())
    for (let i = 0; i < size; i++) {
      if (!bits.fill(8)) await bits.more(8)
      update(bits.take(8))
    }
  }
  for (const flag of [8, 16])
    if (flags & flag) {
      do {
        if (!bits.fill(8)) await bits.more(8)
      } while (update(bits.take(8)))
    }
  if (flags & 2 && (await bits.read(16)) !== (~crc & 65535)) bad()
}

export async function* inflateChunks(
  compressed: AsyncIterable<Uint8Array>,
  format: CompressionFormat,
  maximum: number,
  label: string,
  signal?: AbortSignal,
): AsyncGenerator<Uint8Array<ArrayBuffer>> {
  throwIfAborted(signal)
  const bits = new Bits(compressed, signal)
  const window = new Uint8Array(Math.min(32768, maximum))
  let total = 0,
    open = true,
    failed = false
  try {
    if (format === 'deflate') {
      const cmf = await bits.read(8),
        flags = await bits.read(8)
      if ((cmf & 15) !== 8 || cmf > 120 || flags & 32 || (cmf * 256 + flags) % 31) bad()
    } else if (format === 'gzip') await gzipHeader(bits)
    else if (format !== 'deflate-raw') bad()

    const literal = new Tree(),
      distance = new Tree()
    const lengths = new Uint8Array(320)
    let low = 1,
      high = 0,
      crc = 0xffffffff
    const output = (size: number, turn = false) => {
      const chunk = window.slice(0, size)
      if (format === 'gzip') {
        for (let i = 0; i < size; i++) crc = crcByte(crc, chunk[i] ?? 0)
      }
      if (format === 'deflate') {
        let a = low,
          b = high
        for (let i = 0; i < size; i++) {
          a += chunk[i] ?? 0
          b += a
        }
        low = a % 65521
        high = b % 65521
      }
      // The yield waits for this promise. An await in the loop below would cost 10% time.
      return turn ? afterTurn(chunk, signal) : chunk
    }
    let last = 0,
      fixed = false
    do {
      throwIfAborted(signal)
      if (!bits.fill(3)) await bits.more(3)
      last = bits.take(1)
      const kind = bits.take(2)
      let stored = 0
      if (kind === 0) {
        bits.take(bits.left & 7)
        stored = await bits.read(16)
        if ((stored ^ (await bits.read(16))) !== 65535) bad()
      } else if (kind === 1) {
        // A fixed block can have only ten bits. Keep the codes for the next one.
        if (!fixed) {
          lengths.fill(8, 0, 144).fill(9, 144, 256).fill(7, 256, 280).fill(8, 280, 288).fill(5, 288)
          literal.build(lengths, 0, 288, 'literal')
          distance.build(lengths, 288, 320, 'distance')
          fixed = true
        }
      } else if (kind === 2) {
        fixed = false
        await dynamic(bits, lengths, literal, distance)
      } else bad()
      while (kind || stored) {
        let value: number
        if (!kind) {
          stored--
          if (!bits.fill(8)) await bits.more(8)
          value = bits.take(8)
        } else {
          if (!bits.fill(literal.longest)) await bits.more(literal.longest)
          value = literal.symbol(bits)
        }
        if (value === 256) break
        let count = 1,
          back = 0
        if (value > 256) {
          if (value > 285) bad()
          const n = value - 257,
            extra = (n >> 2) - 1
          if (!bits.fill(20)) await bits.more(20)
          count = n < 8 ? 3 + n : n === 28 ? 258 : 3 + ((4 + (n & 3)) << extra) + bits.take(extra)
          const d = distance.symbol(bits)
          if (d > 29) bad()
          const shift = (d >> 1) - 1
          if (shift > 0 && !bits.fill(shift)) await bits.more(shift)
          back = d < 4 ? d + 1 : 1 + ((2 + (d & 1)) << shift) + bits.take(shift)
          if (back > total) bad()
        }
        if (total + count > maximum)
          throw limitExceeded(
            label === 'PNG'
              ? `PNG decompressed data exceeds maxDecodedBytes ${maximum}`
              : `${label} output exceeds ${maximum} bytes`,
          )
        for (let stop = total + count; total < stop; ) {
          window[total & 32767] = back ? (window[(total - back) & 32767] ?? 0) : value
          if ((++total & 32767) === 0) {
            throwIfAborted(signal)
            // Give the host a turn after each 8 MiB.
            yield output(32768, (total & 0x7fffff) === 0)
          }
        }
      }
    } while (!last)
    bits.take(bits.left & 7)
    throwIfAborted(signal)
    open = false
    if (total & 32767) yield output(total & 32767)
    if (format === 'deflate') {
      for (const byte of [high >>> 8, high & 255, low >>> 8, low & 255])
        if ((await bits.read(8)) !== byte) bad()
    } else if (format === 'gzip') {
      for (const word of [~crc, total]) {
        if ((await bits.read(16)) !== (word & 65535) || (await bits.read(16)) !== word >>> 16) bad()
      }
    }
    await bits.more(1)
    if (bits.left) bad()
    throwIfAborted(signal)
  } catch (error) {
    failed = true
    // Hand out the bytes before the damage, like a native stream.
    if (
      !signal?.aborted &&
      open &&
      total & 32767 &&
      error instanceof ImageError &&
      error.code === 'INVALID_INPUT'
    )
      yield window.slice(0, total & 32767)
    throw error
  } finally {
    if (!bits.done) await bits.close(failed)
  }
}

export async function inflateBuffer(
  bytes: Uint8Array,
  format: CompressionFormat,
  maximum: number,
  label: string,
  write: (chunk: Uint8Array) => void,
  signal?: AbortSignal,
) {
  async function* input() {
    yield bytes
  }
  for await (const chunk of inflateChunks(input(), format, maximum, label, signal)) write(chunk)
}
