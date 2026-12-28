import type { DeflateEncoder } from '../runtime.ts'

// Deflate with a zlib header (RFC 1950 and 1951), for JavaScript engines without a compressor.

const windowSize = 32768
const longest = 258
const tokensPerBlock = 32768
/** A block can then also be stored as it is. */
const bytesPerBlock = 65535 - longest
/** Older positions with the same three bytes that are compared. */
const depth = 24

const lengthBase = Uint16Array.of(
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
const lengthExtra = Uint8Array.of(
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  1,
  1,
  1,
  1,
  2,
  2,
  2,
  2,
  3,
  3,
  3,
  3,
  4,
  4,
  4,
  4,
  5,
  5,
  5,
  5,
  0,
)
const distanceExtra = (code: number) => Math.max(0, (code >> 1) - 1)
const lengthOrder = Uint8Array.of(16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15)

const lengthCodes = new Uint8Array(longest + 1)
for (let code = 0, length = 3; length <= longest; length++) {
  while (length >= (lengthBase[code + 1] ?? Number.POSITIVE_INFINITY)) code++
  lengthCodes[length] = code
}
const distanceCode = (distance: number) => {
  if (distance < 5) return distance - 1
  const bits = 30 - Math.clz32(distance - 1)
  return 2 * bits + 2 + (((distance - 1) >> bits) & 1)
}

const increment = (counts: Uint32Array, symbol: number) => {
  counts[symbol] = (counts[symbol] ?? 0) + 1
}

/** Lengths of the best prefix codes that need no more than `limit` bits. */
function codeLengths(counts: Uint32Array, limit: number): Uint8Array {
  const lengths = new Uint8Array(counts.length)
  // Decoders want complete codes, which take two symbols.
  for (let symbol = 0, used = counts.filter(Boolean).length; used < 2; symbol++)
    if (!counts[symbol]) {
      counts[symbol] = 1
      used++
    }
  const symbols = Uint16Array.from(counts.keys()).filter((symbol) => counts[symbol])
  symbols.sort((a, b) => (counts[a] ?? 0) - (counts[b] ?? 0) || a - b)
  const leaves = symbols.length
  const weights = new Float64Array(2 * leaves - 1)
  const parents = new Uint16Array(2 * leaves - 1)
  for (let i = 0; i < leaves; i++) weights[i] = counts[symbols[i] ?? 0] ?? 0
  // Leaves and joined nodes are both in order, so the two smallest are at the front of either.
  let leaf = 0
  let node = leaves
  for (let next = leaves; next < weights.length; next++) {
    let sum = 0
    for (let i = 0; i < 2; i++) {
      const joined = node < next ? (weights[node] ?? 0) : Number.POSITIVE_INFINITY
      const at = leaf < leaves && (weights[leaf] ?? 0) <= joined ? leaf++ : node++
      sum += weights[at] ?? 0
      parents[at] = next
    }
    weights[next] = sum
  }
  const depths = new Uint8Array(weights.length)
  for (let i = weights.length - 2; i >= 0; i--) depths[i] = (depths[parents[i] ?? 0] ?? 0) + 1
  if ((depths[0] ?? 0) > limit)
    return codeLengths(
      counts.map((count) => (count ? (count >> 1) + 1 : 0)),
      limit,
    )
  for (let i = 0; i < leaves; i++) lengths[symbols[i] ?? 0] = depths[i] ?? 0
  return lengths
}

/** Codes with their first bit lowest. */
function codesOf(lengths: Uint8Array) {
  const next = new Uint16Array(17)
  const count = new Uint16Array(17)
  for (const length of lengths) if (length) count[length] = (count[length] ?? 0) + 1
  for (let bits = 1; bits < 16; bits++)
    next[bits + 1] = ((next[bits] ?? 0) + (count[bits] ?? 0)) << 1
  return Uint16Array.from(lengths, (length) => {
    let code = length ? (next[length] ?? 0) : 0
    if (length) next[length] = code + 1
    let reversed = 0
    for (let bit = 0; bit < length; bit++, code >>= 1) reversed = (reversed << 1) | (code & 1)
    return reversed
  })
}

/** Code lengths with their runs: pairs of a symbol and its extra bits. */
function runLengths(lengths: Uint8Array) {
  const output = new Uint8Array(2 * lengths.length)
  let at = 0
  for (let i = 0; i < lengths.length; ) {
    const value = lengths[i] ?? 0
    let run = 1
    while (i + run < lengths.length && lengths[i + run] === value) run++
    i += run
    if (value) {
      output[at] = value
      at += 2
      run--
    }
    while (run >= 3) {
      const part = Math.min(run, value ? 6 : 138)
      output[at++] = value ? 16 : part > 10 ? 18 : 17
      output[at++] = part - (value || part <= 10 ? 3 : 11)
      run -= part
    }
    for (; run > 0; run--, at += 2) output[at] = value
  }
  return output.subarray(0, at)
}

function compressor() {
  const head = new Int32Array(windowSize)
  const previous = new Int32Array(windowSize)
  const tokens = new Uint32Array(tokensPerBlock)
  const symbolCounts = new Uint32Array(286)
  const distanceCounts = new Uint32Array(30)

  return function encode(data: Uint8Array, output: Uint8Array, header: boolean, final: boolean) {
    head.fill(-1)
    if (header) output.set([0x78, 0x9c])
    let at = header ? 2 : 0
    let held = 0
    let bits = 0
    const put = (value: number, count: number) => {
      held |= value << bits
      bits += count
      while (bits >= 8) {
        output[at++] = held
        held >>>= 8
        bits -= 8
      }
    }

    function writeBlock(from: number, to: number, count: number, last: boolean) {
      symbolCounts[256] = 1
      const symbols = codeLengths(symbolCounts, 15)
      const distances = codeLengths(distanceCounts, 15)
      const usedSymbols = Math.max(257, symbols.findLastIndex(Boolean) + 1)
      const usedDistances = Math.max(1, distances.findLastIndex(Boolean) + 1)
      const both = new Uint8Array(usedSymbols + usedDistances)
      both.set(symbols.subarray(0, usedSymbols))
      both.set(distances.subarray(0, usedDistances), usedSymbols)
      const runs = runLengths(both)
      const runCounts = new Uint32Array(19)
      for (let i = 0; i < runs.length; i += 2) increment(runCounts, runs[i] ?? 0)
      const runBits = codeLengths(runCounts, 7)
      let orders = 19
      while (orders > 4 && !runBits[lengthOrder[orders - 1] ?? 0]) orders--

      let size = 17 + 3 * orders
      for (let i = 0; i < runs.length; i += 2) {
        const symbol = runs[i] ?? 0
        size +=
          (runBits[symbol] ?? 0) + (symbol < 16 ? 0 : symbol === 16 ? 2 : symbol === 17 ? 3 : 7)
      }
      for (let i = 0; i < 286; i++)
        size +=
          (symbolCounts[i] ?? 0) * ((symbols[i] ?? 0) + (i > 256 ? (lengthExtra[i - 257] ?? 0) : 0))
      for (let i = 0; i < 30; i++)
        size += (distanceCounts[i] ?? 0) * ((distances[i] ?? 0) + distanceExtra(i))

      put(last ? 1 : 0, 1)
      if (size >= 8 * (to - from + 4)) {
        put(0, 2)
        if (bits) put(0, 8 - bits)
        put(to - from, 16)
        put(~(to - from) & 0xffff, 16)
        output.set(data.subarray(from, to), at)
        at += to - from
      } else {
        put(2, 2)
        put(usedSymbols - 257, 5)
        put(usedDistances - 1, 5)
        put(orders - 4, 4)
        for (let i = 0; i < orders; i++) put(runBits[lengthOrder[i] ?? 0] ?? 0, 3)
        const runCodes = codesOf(runBits)
        for (let i = 0; i < runs.length; i += 2) {
          const symbol = runs[i] ?? 0
          put(runCodes[symbol] ?? 0, runBits[symbol] ?? 0)
          if (symbol > 15) put(runs[i + 1] ?? 0, symbol === 16 ? 2 : symbol === 17 ? 3 : 7)
        }
        const codes = codesOf(symbols)
        const distanceCodes = codesOf(distances)
        for (let i = 0; i < count; i++) {
          const token = tokens[i] ?? 0
          const distance = token >>> 9
          if (distance === 0) {
            put(codes[token] ?? 0, symbols[token] ?? 0)
            continue
          }
          const length = token & 511
          const code = lengthCodes[length] ?? 0
          put(codes[257 + code] ?? 0, symbols[257 + code] ?? 0)
          put(length - (lengthBase[code] ?? 0), lengthExtra[code] ?? 0)
          const far = distanceCode(distance)
          const extra = distanceExtra(far)
          put(distanceCodes[far] ?? 0, distances[far] ?? 0)
          put((distance - 1) & ((1 << extra) - 1), extra)
        }
        put(codes[256] ?? 0, symbols[256] ?? 0)
      }
      symbolCounts.fill(0)
      distanceCounts.fill(0)
    }

    const end = data.length
    let start = 0
    let count = 0
    for (let i = 0; i < end; ) {
      let length = 0
      let distance = 0
      if (i + 2 < end) {
        const hash = hashAt(data, i)
        const limit = Math.min(longest, end - i)
        let from = head[hash] ?? -1
        for (let tries = depth; tries > 0 && from >= 0 && i - from <= windowSize; tries--) {
          // Look at the byte that would make this match the longest first.
          if (data[from + length] === data[i + length]) {
            let same = 0
            while (same < limit && data[from + same] === data[i + same]) same++
            if (same > length) {
              length = same
              distance = i - from
              if (same === limit) break
            }
          }
          const older = previous[from & (windowSize - 1)] ?? -1
          if (older >= from) break
          from = older
        }
      }
      if (length > 2) {
        tokens[count++] = (distance << 9) | length
        increment(symbolCounts, 257 + (lengthCodes[length] ?? 0))
        increment(distanceCounts, distanceCode(distance))
      } else {
        length = 1
        const byte = data[i] ?? 0
        tokens[count++] = byte
        increment(symbolCounts, byte)
      }
      for (const stop = i + length; i < stop; i++)
        if (i + 2 < end) {
          const hash = hashAt(data, i)
          previous[i & (windowSize - 1)] = head[hash] ?? -1
          head[hash] = i
        }
      if (count === tokensPerBlock || i - start >= bytesPerBlock || i === end) {
        writeBlock(start, i, count, final && i === end)
        start = i
        count = 0
      }
    }
    if (end === 0) writeBlock(0, 0, 0, true)
    // End each non-final input block at a byte boundary with an empty stored block.
    if (!final) put(0, 3)
    if (bits) put(0, 8 - bits)
    if (!final) {
      put(0, 16)
      put(65535, 16)
    }
    return at
  }
}

function adler(data: Uint8Array, initial: number) {
  const end = data.length
  let low = initial & 65535
  let high = initial >>> 16
  for (let i = 0; i < end; ) {
    for (const stop = Math.min(end, i + 5552); i < stop; i++) {
      low += data[i] ?? 0
      high += low
    }
    low %= 65521
    high %= 65521
  }
  return (high << 16) | low
}

function trailer(output: Uint8Array, at: number, sum: number) {
  output.set([sum >>> 24, sum >>> 16, sum >>> 8, sum], at)
}

export function zlibDeflate(data: Uint8Array): Uint8Array<ArrayBuffer> {
  const blocks = Math.ceil(data.length / Math.min(tokensPerBlock, bytesPerBlock)) + 1
  const output = new Uint8Array(data.length + 5 * blocks + 16)
  const at = compressor()(data, output, true, true)
  trailer(output, at, adler(data, 1))
  return output.slice(0, at + 4)
}

const hashAt = (data: Uint8Array, i: number) =>
  (((data[i] ?? 0) << 10) ^ ((data[i + 1] ?? 0) << 5) ^ (data[i + 2] ?? 0)) & (windowSize - 1)

// 384 KiB for hash chains and tokens, 32 KiB input, 32 KiB + 32 bytes output,
// and under 64 KiB for frequencies and block-local Huffman tables.
export const deflateWorkingBytes = 524288

export function createDeflateEncoder(onData: (chunk: Uint8Array) => Promise<void>): DeflateEncoder {
  const encode = compressor()
  const block = new Uint8Array(windowSize)
  let count = 0,
    sum = 1,
    header = true,
    finished = false
  async function flush(last: boolean) {
    const input = block.subarray(0, count)
    const output = new Uint8Array(count + 32)
    const at = encode(input, output, header, last)
    sum = adler(input, sum)
    if (last) trailer(output, at, sum)
    count = 0
    header = false
    await onData(output.subarray(0, last ? at + 4 : at))
  }
  function check() {
    if (finished) throw Error('Deflate encoder is already finished')
  }
  return {
    async write(data) {
      check()
      for (let i = 0; i < data.length; ) {
        if (count === windowSize) {
          await flush(false)
          check()
        }
        const n = Math.min(windowSize - count, data.length - i)
        block.set(data.subarray(i, i + n), count)
        count += n
        i += n
      }
    },
    async finish() {
      check()
      finished = true
      await flush(true)
    },
    async abort() {
      finished = true
    },
  }
}
