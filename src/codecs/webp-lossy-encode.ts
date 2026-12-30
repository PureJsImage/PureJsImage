import type { ImageEncoder, PreservedMetadata } from '../codec.ts'
import { ImageError, invalidInput } from '../errors.ts'
import { iccColorSpace } from '../metadata.ts'
import type { PixelBlock, PixelFormat } from '../pixel.ts'
import type { ImageSink } from '../sink.ts'
import { addInverseVp8Block, vp8AcQuantizers, vp8DcQuantizers } from './vp8.ts'
import {
  coefficientUpdateProbabilities,
  defaultCoefficientProbabilities,
  keyframeBlockModeProbabilities,
} from './vp8-tables.ts'
import type { WebpKernel } from './webp-acceleration.ts'

const blockPrediction = 4
const macroToSubMode = Uint8Array.of(0, 2, 3, 1) // DC, vertical, horizontal, true motion
const maxPredictionPartitionLength = (1 << 19) - 1

const yModeProbabilities = Uint8Array.of(145, 156, 163, 128)
const uvModeProbabilities = Uint8Array.of(142, 114, 183)
const bands = Uint8Array.of(0, 1, 2, 3, 6, 4, 5, 6, 6, 6, 6, 6, 6, 6, 6, 7)
const zigzag = Uint8Array.of(0, 1, 4, 8, 5, 2, 3, 6, 9, 12, 13, 10, 7, 11, 14, 15)
const leftIndexes = Uint8Array.of(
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
  5,
  5,
  6,
  6,
  7,
  7,
)
const aboveIndexes = Uint8Array.of(
  0,
  1,
  2,
  3,
  0,
  1,
  2,
  3,
  0,
  1,
  2,
  3,
  0,
  1,
  2,
  3,
  4,
  5,
  4,
  5,
  6,
  7,
  6,
  7,
)

class BooleanEncoder {
  #bytes: Uint8Array
  readonly #pageLimit: number
  readonly pages: Uint8Array[] = []

  constructor(pageSize = 4096, pageLimit = 0) {
    this.#bytes = new Uint8Array(pageSize)
    this.#pageLimit = pageLimit
  }
  #length = 0
  #range = 255
  #bottom = 0
  #bitCount = 24

  get byteLength(): number {
    return this.pages.length * this.#bytes.length + this.#length
  }

  bit(value: number, probability = 128): void {
    const split = 1 + (((this.#range - 1) * probability) >> 8)
    const range = value ? this.#range - split : split
    this.#bottom = (this.#bottom + (value ? split : 0)) >>> 0
    const shift = Math.clz32(range) - 24
    this.#range = range << shift
    if (shift < this.#bitCount) {
      this.#bottom = (this.#bottom << shift) >>> 0
      this.#bitCount -= shift
      return
    }
    this.#emit(shift)
  }

  #emit(shift: number): void {
    // The coder emits at most one byte per symbol. Carry into the prior
    // byte before exposing the next eight bits of the lower interval bound.
    if (this.#bottom >>> (32 - this.#bitCount)) this.#carry()
    const shifted = (this.#bottom << this.#bitCount) >>> 0
    this.#append(shifted >>> 24)
    const remaining = shift - this.#bitCount
    this.#bottom = ((shifted & 0x00ffffff) << remaining) >>> 0
    this.#bitCount = 8 - remaining
  }

  uint(value: number, bits: number): void {
    for (let bit = bits - 1; bit >= 0; bit -= 1) this.bit((value >>> bit) & 1)
  }

  finish(minimumBytes = 0): Uint8Array {
    let count = this.#bitCount
    let value = this.#bottom
    if ((value & (2 ** (32 - count))) !== 0) this.#carry()
    value = (value << (count & 7)) >>> 0
    count >>= 3
    while (--count >= 0) value = (value << 8) >>> 0
    for (let index = 0; index < 4; index += 1) {
      this.#append(value >>> 24)
      value = (value << 8) >>> 0
    }
    while (this.#length < minimumBytes) this.#append(0)
    return this.#bytes.subarray(0, this.#length)
  }

  #carry(): void {
    let index = this.#length - 1
    while (index >= 0 && this.#bytes[index] === 255) {
      this.#bytes[index] = 0
      index -= 1
    }
    if (index >= 0) {
      this.#bytes[index] = (this.#bytes[index] ?? 0) + 1
      return
    }
    // A carry can cross a run of 0xff bytes into an earlier page.
    for (let i = this.pages.length - 1; i >= 0; i--) {
      const page = this.pages[i]
      if (!page) continue
      for (let j = page.length - 1; j >= 0; j--) {
        page[j] = (page[j] ?? 0) + 1
        if (page[j]) return
      }
    }
    throw invalidInput('VP8 boolean encoder carry underflow')
  }

  #append(value: number): void {
    if (this.#length === this.#bytes.length) {
      if (this.#pageLimit) {
        if (this.pages.length + 1 >= this.#pageLimit) {
          throw new ImageError('LIMIT_EXCEEDED', 'WebP partition exceeds its reserved capacity', {
            details: { stage: 'encode', limit: 'maxManagedBytes', unit: 'bytes', bytesWritten: 0 },
          })
        }
        this.pages.push(this.#bytes)
        this.#bytes = new Uint8Array(this.#bytes.length)
        this.#length = 0
      } else {
        const grown = new Uint8Array(this.#bytes.length * 2)
        grown.set(this.#bytes)
        this.#bytes = grown
      }
    }
    this.#bytes[this.#length] = value
    this.#length += 1
  }
}

// Freeze the model at a macroblock boundary. After these limits the
// remaining modes and coefficients go directly to the arithmetic coders.
const maxTrainingTokens = 65536
const maxTrainingModes = 16384
const logProbability = Float64Array.from({ length: 257 }, (_, p) => Math.log2(p / 256))
const skippedToken = 1 << 13
const emptyBlock = 1 << 12
const emptyMacroblock = 1 << 14

// One word per macroblock plus one per predicted 4x4 block. This retains
// only mode choices and their contexts, independent of their tree depths.
class ModePrefix {
  data = new Uint16Array(1024)
  length = 0

  append(record: number, subModes: Uint16Array): void {
    if (this.length + 17 > this.data.length) {
      const grown = new Uint16Array(Math.min(maxTrainingModes + 17, this.data.length * 2))
      grown.set(this.data)
      this.data = grown
    }
    this.data[this.length++] = record
    if ((record & 7) === blockPrediction) {
      this.data.set(subModes, this.length)
      this.length += 16
    }
  }

  replay(header: BooleanEncoder, segment: number, skip: number): void {
    for (let i = 0; i < this.length; ) {
      const record = this.data[i++] ?? 0
      writeModes(header, record, this.data, i, segment, skip)
      if ((record & 7) === blockPrediction) i += 16
    }
  }
}

// Only synchronous encodes may share the cached training workspace.
let trainingScratch: { tokens: TokenPrefix; modes: ModePrefix } | undefined

const selectProbabilities = (
  counts: Uint32Array,
  header: BooleanEncoder,
  prior: number,
): Uint8Array => {
  const probabilities = defaultCoefficientProbabilities.slice()
  for (let i = 0; i < probabilities.length; i++) {
    const zero = counts[i * 2] ?? 0
    const one = counts[i * 2 + 1] ?? 0
    const old = probabilities[i] ?? 128
    // An unused node keeps the default and pays only its update flag.
    // A replacement must also pay for the eight-bit literal.
    const next =
      zero + one === 0
        ? old
        : Math.max(1, Math.min(255, Math.round((256 * zero + prior * old) / (zero + one + prior))))
    const updateProb = coefficientUpdateProbabilities[i] ?? 255
    const saved =
      zero * ((logProbability[next] ?? 0) - (logProbability[old] ?? 0)) +
      one * ((logProbability[256 - next] ?? 0) - (logProbability[256 - old] ?? 0))
    const update =
      saved > 8 + (logProbability[updateProb] ?? 0) - (logProbability[256 - updateProb] ?? 0)
    header.bit(Number(update), updateProb)
    if (update) {
      header.uint(next, 8)
      probabilities[i] = next
    }
  }
  return probabilities
}

// Once the complete frame fits in the training prefix, the skip decision
// has an exact census. Price its flags against the EOBs they replace using
// the selected coefficient model. Leave a margin for coder rounding.
const selectSkipProbability = (
  tokens: TokenPrefix,
  probabilities: Uint8Array,
  skipped: number,
  total: number,
): number => {
  if (skipped === 0) return 0
  const probability = Math.max(1, Math.min(255, Math.round((256 * (total - skipped)) / total)))
  const uv = logProbability[probabilities[probabilityOffset(2, 0, 0)] ?? 128] ?? 0
  const y2 = logProbability[probabilities[probabilityOffset(1, 0, 0)] ?? 128] ?? 0
  const y16 = logProbability[probabilities[probabilityOffset(0, 1, 0)] ?? 128] ?? 0
  const y4 = logProbability[probabilities[probabilityOffset(3, 0, 0)] ?? 128] ?? 0
  let saved = -16 - skipped * bitCost(1, probability) - (total - skipped) * bitCost(0, probability)
  for (let i = 0; i < tokens.length; ) {
    const block = tokens.data[i++] ?? 0
    if (block & emptyMacroblock) {
      saved -= 8 * uv + (block & 1 ? 16 * y4 : 16 * y16 + y2)
      continue
    }
    if (block & skippedToken) saved -= logProbability[probabilities[block & 2047] ?? 128] ?? 0
    if (!(block & emptyBlock)) i += (block >> 4) - ((block & 3) === 0 ? 1 : 0)
  }
  return saved > 0 ? probability : 0
}

const probabilityOffset = (type: number, coefficient: number, context: number): number =>
  ((type * 8 + (bands[coefficient] ?? 0)) * 3 + context) * 11

const categories = [
  { base: 5, probabilities: [159] },
  { base: 7, probabilities: [145, 165] },
  { base: 11, probabilities: [140, 148, 173] },
  { base: 19, probabilities: [135, 140, 155, 176] },
  { base: 35, probabilities: [130, 134, 141, 157, 180] },
  { base: 67, probabilities: [129, 130, 133, 140, 153, 177, 196, 230, 243, 254, 254] },
]

const writeMagnitude = (
  encoder: Pick<BooleanEncoder, 'bit'>,
  probabilities: Uint8Array,
  offset: number,
  magnitude: number,
): void => {
  if (magnitude === 1) {
    encoder.bit(0, probabilities[offset + 2])
    return
  }
  encoder.bit(1, probabilities[offset + 2])
  if (magnitude <= 4) {
    encoder.bit(0, probabilities[offset + 3])
    encoder.bit(Number(magnitude !== 2), probabilities[offset + 4])
    if (magnitude !== 2) encoder.bit(Number(magnitude === 4), probabilities[offset + 5])
    return
  }
  encoder.bit(1, probabilities[offset + 3])
  const category =
    magnitude <= 6
      ? 0
      : magnitude <= 10
        ? 1
        : magnitude <= 18
          ? 2
          : magnitude <= 34
            ? 3
            : magnitude <= 66
              ? 4
              : 5
  encoder.bit(Number(category >= 2), probabilities[offset + 6])
  if (category < 2) encoder.bit(category, probabilities[offset + 7])
  else {
    encoder.bit(Number(category >= 4), probabilities[offset + 8])
    if (category < 4) encoder.bit(category - 2, probabilities[offset + 9])
    else encoder.bit(category - 4, probabilities[offset + 10])
  }
  const descriptor = categories[category]
  if (!descriptor) throw invalidInput('VP8 coefficient category is invalid')
  const extra = magnitude - descriptor.base
  for (let bit = descriptor.probabilities.length - 1; bit >= 0; bit -= 1) {
    encoder.bit((extra >>> bit) & 1, descriptor.probabilities[bit])
  }
}

// For nodes 1..10 of the RFC coefficient tree these are the first,
// split and past-the-end token buckets: ZERO, ONE..FOUR, CAT1..CAT6.
// Node 0 counts EOB separately because it is omitted after a zero.
const coefficientTreeBuckets = Uint8Array.of(
  1,
  2,
  12,
  2,
  3,
  12,
  3,
  6,
  12,
  3,
  4,
  6,
  4,
  5,
  6,
  6,
  8,
  12,
  6,
  7,
  8,
  8,
  10,
  12,
  8,
  9,
  10,
  10,
  11,
  12,
)

// A block descriptor carries the initial context, type and last nonzero
// position, followed by signed levels in scan order. An empty block needs
// just its EOB tree offset. Nothing is stored for trailing zero coefficients.
class TokenPrefix {
  limit = maxTrainingTokens
  data = new Int16Array(1024)
  length = 0
  readonly histogram = new Uint32Array(96 * 13)

  block(coefficients: Int32Array, start: number, end: number, type: number, context: number): void {
    let checkEnd = true
    let pos = type === 0 ? 1 : 0
    if (this.length + 17 > this.data.length) {
      const grown = new Int16Array(Math.min(this.limit + 25 * 17, this.data.length * 2))
      grown.set(this.data)
      this.data = grown
    }
    if (end <= pos) {
      const offset = probabilityOffset(type, pos, context)
      this.data[this.length++] = emptyBlock | offset
      const bucket = (offset / 11) * 13
      this.histogram[bucket] = (this.histogram[bucket] ?? 0) + 1
      return
    }
    this.data[this.length++] = (end << 4) | (context << 2) | type
    for (; pos < end; pos++) {
      const group = (type * 8 + (bands[pos] ?? 0)) * 3 + context
      const index = group * 13
      if (checkEnd) this.histogram[index + 12] = (this.histogram[index + 12] ?? 0) + 1
      const value = coefficients[start + (zigzag[pos] ?? 0)] ?? 0
      this.data[this.length++] = value
      const mag = Math.abs(value)
      const bucket =
        mag <= 4
          ? mag + 1
          : mag <= 6
            ? 6
            : mag <= 10
              ? 7
              : mag <= 18
                ? 8
                : mag <= 34
                  ? 9
                  : mag <= 66
                    ? 10
                    : 11
      this.histogram[index + bucket] = (this.histogram[index + bucket] ?? 0) + 1
      checkEnd = mag !== 0
      context = mag === 0 ? 0 : mag === 1 ? 1 : 2
    }
    if (end < 16) {
      const bucket = ((type * 8 + (bands[end] ?? 0)) * 3 + context) * 13
      this.histogram[bucket] = (this.histogram[bucket] ?? 0) + 1
    }
  }

  counts(): Uint32Array {
    const counts = new Uint32Array(96 * 22)
    const sums = new Uint32Array(13)
    for (let group = 0; group < 96; group++) {
      const start = group * 13
      const target = group * 22
      counts[target] = this.histogram[start] ?? 0
      counts[target + 1] = this.histogram[start + 12] ?? 0
      for (let i = 1; i < 12; i++) sums[i + 1] = (sums[i] ?? 0) + (this.histogram[start + i] ?? 0)
      for (let i = 0; i < 10; i++) {
        const first = coefficientTreeBuckets[i * 3] ?? 0
        const split = coefficientTreeBuckets[i * 3 + 1] ?? 0
        const end = coefficientTreeBuckets[i * 3 + 2] ?? 0
        counts[target + 2 * i + 2] = (sums[split] ?? 0) - (sums[first] ?? 0)
        counts[target + 2 * i + 3] = (sums[end] ?? 0) - (sums[split] ?? 0)
      }
    }
    return counts
  }

  replay(encoder: BooleanEncoder, probabilities: Uint8Array, skip: number): void {
    const coefficients = new Int32Array(16)
    for (let i = 0; i < this.length; ) {
      const block = this.data[i++] ?? 0
      if (block & emptyMacroblock) {
        if (skip === 0) {
          const small = block & 1
          if (!small) encoder.bit(0, probabilities[probabilityOffset(1, 0, 0)])
          const yProb =
            probabilities[small ? probabilityOffset(3, 0, 0) : probabilityOffset(0, 1, 0)]
          for (let j = 0; j < 16; j++) encoder.bit(0, yProb)
          const uvProb = probabilities[probabilityOffset(2, 0, 0)]
          for (let j = 0; j < 8; j++) encoder.bit(0, uvProb)
        }
        continue
      }
      if (block & emptyBlock) {
        if (skip === 0 || !(block & skippedToken)) encoder.bit(0, probabilities[block & 2047])
        continue
      }
      const type = block & 3
      const end = block >> 4
      for (let pos = type === 0 ? 1 : 0; pos < end; pos++)
        coefficients[zigzag[pos] ?? 0] = this.data[i++] ?? 0
      writeCoefficientBlock(
        encoder,
        probabilities,
        coefficients,
        0,
        undefined,
        end,
        type,
        (block >> 2) & 3,
      )
    }
  }
}

const writeCoefficientBlock = (
  encoder: Pick<BooleanEncoder, 'bit'>,
  probabilities: Uint8Array,
  coefficients: Int32Array,
  coefficientOffset: number,
  prefix: TokenPrefix | undefined,
  end: number,
  type: number,
  context: number,
): boolean => {
  let coefficient = type === 0 ? 1 : 0
  if (prefix) {
    prefix.block(coefficients, coefficientOffset, end, type, context)
    return end > coefficient
  }
  let nextContext = context
  let checkEnd = true
  if (end <= coefficient) {
    encoder.bit(0, probabilities[probabilityOffset(type, coefficient, context)])
    return false
  }
  while (coefficient < 16) {
    const offset = probabilityOffset(type, coefficient, nextContext)
    if (checkEnd) {
      encoder.bit(Number(coefficient < end), probabilities[offset])
      if (coefficient >= end) break
    }
    const value = coefficients[coefficientOffset + (zigzag[coefficient] ?? 0)] ?? 0
    if (value === 0) {
      encoder.bit(0, probabilities[offset + 1])
      coefficient += 1
      nextContext = 0
      checkEnd = false
      continue
    }
    encoder.bit(1, probabilities[offset + 1])
    const magnitude = Math.abs(value)
    writeMagnitude(encoder, probabilities, offset, magnitude)
    encoder.bit(Number(value < 0))
    coefficient += 1
    nextContext = magnitude === 1 ? 1 : 2
    checkEnd = true
  }
  return true
}

const clampByte = (value: number): number => Math.max(0, Math.min(255, value))

const forwardDct = (residual: Int16Array, temporary: Int32Array, output: Int32Array): void => {
  for (let row = 0; row < 4; row += 1) {
    const offset = row * 4
    const a = ((residual[offset] ?? 0) + (residual[offset + 3] ?? 0)) << 3
    const b = ((residual[offset + 1] ?? 0) + (residual[offset + 2] ?? 0)) << 3
    const c = ((residual[offset + 1] ?? 0) - (residual[offset + 2] ?? 0)) << 3
    const d = ((residual[offset] ?? 0) - (residual[offset + 3] ?? 0)) << 3
    temporary[offset] = a + b
    temporary[offset + 2] = a - b
    temporary[offset + 1] = (c * 2217 + d * 5352 + 14500) >> 12
    temporary[offset + 3] = (d * 2217 - c * 5352 + 7500) >> 12
  }
  for (let column = 0; column < 4; column += 1) {
    const a = (temporary[column] ?? 0) + (temporary[12 + column] ?? 0)
    const b = (temporary[4 + column] ?? 0) + (temporary[8 + column] ?? 0)
    const c = (temporary[4 + column] ?? 0) - (temporary[8 + column] ?? 0)
    const d = (temporary[column] ?? 0) - (temporary[12 + column] ?? 0)
    output[column] = (a + b + 7) >> 4
    output[8 + column] = (a - b + 7) >> 4
    output[4 + column] = ((c * 2217 + d * 5352 + 12000) >> 16) + Number(d !== 0)
    output[12 + column] = (d * 2217 - c * 5352 + 51000) >> 16
  }
}

// A lone AC level costs a continuation, any intervening zeros and a sign.
// Require a little more energy to start coding it. Use the same threshold
// when comparing predictors. DC, chroma and the Walsh block round normally.
const lumaCutoff = (ac: number) => Math.ceil(ac * 0.65)

const quantize = (
  input: Int32Array,
  inverseDc: number,
  inverseAc: number,
  output: Int32Array,
  outputOffset: number,
  cutoff = 0,
): number => {
  const dc = input[0] ?? 0
  const first = (dc * inverseDc + ((dc >> 31) | 1) * 0.5) | 0
  output[outputOffset] = first
  let mask = Number(first !== 0)
  for (let index = 1; index < 16; index++) {
    const value = input[index] ?? 0
    const level =
      ((value * inverseAc + ((value >> 31) | 1) * 0.5) | 0) * Number(Math.abs(value) >= cutoff)
    output[outputOffset + index] = level
    mask |= Number(level !== 0) * (scanMasks[index] ?? 0)
  }
  return 32 - Math.clz32(mask)
}

// Quantize in memory order. The highest set bit gives the last nonzero
// position in zigzag order, and an empty block gives a length of zero.
const scanMasks = new Uint16Array(16)
for (let i = 0; i < 16; i++) scanMasks[zigzag[i] ?? 0] = 1 << i

interface ReconstructionPlane {
  readonly data: Uint8Array
  readonly stride: number
  readonly origin: number
}

const createPlane = (width: number, height: number): ReconstructionPlane => {
  const stride = width + 6
  return { data: new Uint8Array((height + 2) * stride), stride, origin: stride + 1 }
}

// Extend only the edge macroblocks. Aligned interior rows use the source
// directly; the final row (or an unaligned width) fits in a single band.
const padBand = (
  source: Uint8Array,
  width: number,
  height: number,
  y: number,
  stride: number,
  size: number,
  scratch: Uint8Array,
): Uint8Array => {
  if (width === stride && y + size <= height) return source
  for (let i = 0; i < size; i++) {
    const start = Math.min(height - 1, y + i) * width
    scratch.set(source.subarray(start, start + width), i * stride)
    scratch.fill(source[start + width - 1] ?? 0, i * stride + width, (i + 1) * stride)
  }
  return scratch
}

// Average each group of four sRGB pixels in linear light before deriving
// U and V. Four 12-bit samples fit in a 16-bit sum, even across writes.
const linear = Uint16Array.from({ length: 256 }, (_, i) => {
  const x = i / 255
  return Math.round(4095 * (x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4))
})
// Keep eight fractional bits until U and V are rounded.
const srgb = Uint16Array.from({ length: 4096 }, (_, i) => {
  const x = i / 4095
  return Math.round(65280 * (x <= 0.0031308 ? x * 12.92 : 1.055 * x ** (1 / 2.4) - 0.055))
})

const luma601 = (red: number, green: number, blue: number): number =>
  ((16829 * red + 33039 * green + 6416 * blue + 32768) >> 16) + 16

const writeChroma = (
  u: Uint8Array,
  v: Uint8Array,
  index: number,
  r: number,
  g: number,
  b: number,
): void => {
  const red = srgb[(r + 2) >> 2] ?? 0
  const green = srgb[(g + 2) >> 2] ?? 0
  const blue = srgb[(b + 2) >> 2] ?? 0
  // Limited-range BT.601 weights with 14 fractional bits.
  u[index] = 128 + ((7196 * (blue - green) - 2428 * (red - green) + 2097152) >> 22)
  v[index] = 128 + ((7196 * (red - green) - 1170 * (blue - green) + 2097152) >> 22)
}

const finalizeChroma = (
  sums: Uint16Array,
  u: Uint8Array,
  v: Uint8Array,
  offset: number,
  width: number,
  height: number,
  chromaWidth: number,
): void => {
  let i = 0
  for (let y = 0; y < height; y += 2) {
    const repeat = y + 1 === height ? 2 : 1
    for (let x = 0; x < width; x += 2) {
      const n = x + 1 === width ? 2 * repeat : repeat
      writeChroma(
        u,
        v,
        offset + (y >> 1) * chromaWidth + (x >> 1),
        (sums[i] ?? 0) * n,
        (sums[i + 1] ?? 0) * n,
        (sums[i + 2] ?? 0) * n,
      )
      i += 3
    }
  }
  sums.fill(0)
}

// A bright background pulls the linear average toward white. Restore
// chroma in proportion to the luma range. Give near-white pixels room
// above nominal white so the stronger chroma does not tint the paper.
const balanceHighlights = (
  y: Uint8Array,
  u: Uint8Array,
  v: Uint8Array,
  width: number,
  height: number,
): void => {
  const stride = (width + 1) >> 1
  for (let row = 0; row + 1 < height; row += 2) {
    let j = (row >> 1) * stride
    const start = row * width
    for (let x = 0; x + 1 < width; x += 2, j++) {
      const i = start + x
      const a = y[i] ?? 0
      const b = y[i + 1] ?? 0
      const c = y[i + width] ?? 0
      const d = y[i + width + 1] ?? 0
      const high = Math.max(a, b, c, d)
      if (high < 225) continue
      const range = high - Math.min(a, b, c, d)
      if (range < 40) continue
      const gain = 1 + (2 * range) / 219
      const blue = Math.round(((u[j] ?? 128) - 128) * gain)
      const red = Math.round(((v[j] ?? 128) - 128) * gain)
      u[j] = clampByte(128 + blue)
      v[j] = clampByte(128 + red)
      const lift = Math.round((Math.abs(blue) + Math.abs(red)) * 0.35)
      if (a >= 230) y[i] = Math.min(255, a + lift)
      if (b >= 230) y[i + 1] = Math.min(255, b + lift)
      if (c >= 230) y[i + width] = Math.min(255, c + lift)
      if (d >= 230) y[i + width + 1] = Math.min(255, d + lift)
    }
  }
}

const prepareEdges = (
  plane: ReconstructionPlane,
  offset: number,
  size: number,
  row: number,
  column: number,
): void => {
  if (column === 0) {
    for (let index = -1; index < size; index += 1)
      plane.data[offset - 1 + index * plane.stride] = 129
  }
  if (row === 0) plane.data.fill(127, offset - plane.stride - 1, offset - plane.stride + size)
}

const reconstructCoefficients = (
  coefficients: Int32Array,
  coefficientOffset: number,
  dc: number,
  ac: number,
  output: Int32Array,
): void => {
  output[0] = (coefficients[coefficientOffset] ?? 0) * dc
  for (let index = 1; index < 16; index += 1) {
    output[index] = (coefficients[coefficientOffset + index] ?? 0) * ac
  }
}

const squareDc = (
  plane: ReconstructionPlane,
  offset: number,
  row: number,
  column: number,
  size: number,
): number => {
  let total = 0
  if (row > 0) {
    for (let index = 0; index < size; index += 1) {
      total += plane.data[offset - plane.stride + index] ?? 0
    }
  }
  if (column > 0) {
    for (let index = 0; index < size; index += 1) {
      total += plane.data[offset - 1 + index * plane.stride] ?? 0
    }
  }
  return row === 0 && column === 0
    ? 128
    : (total + (row > 0 && column > 0 ? size : size >> 1)) >>
        ((size === 8 ? 3 : 4) + Number(row > 0 && column > 0))
}

// RFC 6386 sections 11 and 12. The bit strings are paths through the
// keyframe mode trees. Costs are measured in bits at the same probabilities.
const squarePaths = ['0', '10', '110', '111']
const bitCost = (bit: number, probability: number): number =>
  -Math.log2((bit === 0 ? probability : 256 - probability) / 256)

const squareModeCost = Float64Array.from(squarePaths, (path) => {
  let bits = 0
  for (let i = 0; i < path.length; i++)
    bits += bitCost(Number(path[i]), uvModeProbabilities[i] ?? 128)
  return bits
})

const chromaZero = bitCost(0, defaultCoefficientProbabilities[probabilityOffset(2, 0, 0)] ?? 128)
const chromaNonzero = bitCost(1, defaultCoefficientProbabilities[probabilityOffset(2, 0, 0)] ?? 128)
// Four samples from one 4x4 chroma block have a signed sum in
// [-1020, 1020]. The DC reconstruction and its estimated rate depend
// only on that sum and the frame quantizer.
const chromaDcCosts = (step: number): Float64Array => {
  const costs = new Float64Array(2041)
  const lambda = (step * step) / 96
  for (let sum = -1020; sum <= 1020; sum++) {
    const level = Math.round((2 * Math.abs(sum)) / step) * Math.sign(sum)
    const reconstructed = (level * step + 4) >> 3
    const bits = level === 0 ? chromaZero : chromaNonzero + 1 + Math.log2(Math.abs(level))
    costs[sum + 1020] = 4 * reconstructed * reconstructed - 2 * sum * reconstructed + lambda * bits
  }
  return costs
}

// Share four samples per block across all four predictors. Keep the order
// of additions within each mode so that ties still resolve the same way.
const scoreChromaModes = (
  scores: Float64Array,
  source: Uint8Array,
  start: number,
  width: number,
  plane: ReconstructionPlane,
  out: number,
  costs: Float64Array,
  dc: number,
): void => {
  const top = out - plane.stride
  const corner = plane.data[top - 1] ?? 0
  for (let y = 0; y < 8; y += 4) {
    const l0 = plane.data[out + y * plane.stride - 1] ?? 0
    const l1 = plane.data[out + (y + 2) * plane.stride - 1] ?? 0
    for (let x = 0; x < 8; x += 4) {
      const a = plane.data[top + x] ?? 0,
        b = plane.data[top + x + 2] ?? 0
      const p = start + y * width + x
      const u = source[p] ?? 0,
        v = source[p + 2] ?? 0,
        w = source[p + width * 2] ?? 0,
        z = source[p + width * 2 + 2] ?? 0
      scores[0] = (scores[0] ?? 0) + chromaCost(u - dc, v - dc, w - dc, z - dc, costs)
      scores[1] = (scores[1] ?? 0) + chromaCost(u - a, v - b, w - a, z - b, costs)
      scores[2] = (scores[2] ?? 0) + chromaCost(u - l0, v - l0, w - l1, z - l1, costs)
      scores[3] =
        (scores[3] ?? 0) +
        chromaCost(
          u - clampByte(a + l0 - corner),
          v - clampByte(b + l0 - corner),
          w - clampByte(a + l1 - corner),
          z - clampByte(b + l1 - corner),
          costs,
        )
    }
  }
}

const chromaCost = (a: number, b: number, c: number, d: number, costs: Float64Array) =>
  a * a + b * b + c * c + d * d + (costs[1020 + a + b + c + d] ?? 0)

const predictSquareInto = (
  plane: ReconstructionPlane,
  offset: number,
  size: number,
  mode: number,
  dc: number,
): void => {
  const data = plane.data
  const top = offset - plane.stride
  const corner = data[top - 1] ?? 0
  for (let y = 0; y < size; y++) {
    const row = offset + y * plane.stride
    const left = data[row - 1] ?? 0
    if (mode === 0 || mode === 2) {
      const value = mode === 0 ? dc : left
      for (let j = row; j < row + size; j += 4)
        data[j] = data[j + 1] = data[j + 2] = data[j + 3] = value
    } else if (mode === 1) data.copyWithin(row, top, top + size)
    else
      for (let x = 0; x < size; x++) data[row + x] = clampByte(left + (data[top + x] ?? 0) - corner)
  }
}

// An invisible macroblock has no residuals. Later predictors read only
// its right column and bottom row from the reconstruction plane.
const storeDcEdges = (
  plane: ReconstructionPlane,
  offset: number,
  size: number,
  dc: number,
): void => {
  for (let y = 0; y < size - 1; y++) {
    plane.data[offset + size - 1] = dc
    offset += plane.stride
  }
  plane.data.fill(dc, offset, offset + size)
}

const residual4 = (
  source: Uint8Array,
  start: number,
  width: number,
  plane: ReconstructionPlane,
  output: number,
  residual: Int16Array,
): number => {
  let nonzero = 0
  for (let y = 0; y < 4; y++) {
    const src = start + y * width
    const dst = output + y * plane.stride
    const a = (source[src] ?? 0) - (plane.data[dst] ?? 0)
    const b = (source[src + 1] ?? 0) - (plane.data[dst + 1] ?? 0)
    const c = (source[src + 2] ?? 0) - (plane.data[dst + 2] ?? 0)
    const d = (source[src + 3] ?? 0) - (plane.data[dst + 3] ?? 0)
    residual[4 * y] = a
    residual[4 * y + 1] = b
    residual[4 * y + 2] = c
    residual[4 * y + 3] = d
    nonzero |= a | b | c | d
  }
  return nonzero
}

// Transform the 16 luma DC coefficients by rows and columns. Scale the
// two-pass forward result by 1/2 and the inverse by 1/8 (RFC 6386, 14.3).
const walsh4x4 = (
  input: Int32Array,
  work: Int32Array,
  result: Int32Array,
  inverse: boolean,
): void => {
  for (let i = 0; i < 4; i++) {
    const a = (input[i] ?? 0) + (input[i + 12] ?? 0)
    const b = (input[i + 4] ?? 0) + (input[i + 8] ?? 0)
    const c = (input[i + 4] ?? 0) - (input[i + 8] ?? 0)
    const d = (input[i] ?? 0) - (input[i + 12] ?? 0)
    work[i] = a + b
    work[i + 4] = d + c
    work[i + 8] = a - b
    work[i + 12] = d - c
  }
  const bias = inverse ? 3 : 1
  const shift = inverse ? 3 : 1
  for (let i = 0; i < 16; i += 4) {
    const a = (work[i] ?? 0) + (work[i + 3] ?? 0)
    const b = (work[i + 1] ?? 0) + (work[i + 2] ?? 0)
    const c = (work[i + 1] ?? 0) - (work[i + 2] ?? 0)
    const d = (work[i] ?? 0) - (work[i + 3] ?? 0)
    result[i] = (a + b + bias) >> shift
    result[i + 1] = (d + c + bias) >> shift
    result[i + 2] = (a - b + bias) >> shift
    result[i + 3] = (d - c + bias) >> shift
  }
}

const lumaModeCost = Float64Array.from([0, 1, 2, 3, 4], (mode) =>
  mode === 4
    ? bitCost(0, 145)
    : bitCost(1, 145) + bitCost(mode >> 1, 156) + bitCost(mode & 1, mode < 2 ? 163 : 128),
)

// Estimate residual rate from the default EOB probabilities at the first
// coefficient of each block type. The predictor error and one sample per
// 4x4 block let us compare partitions before transforming the winner.
const firstTokenCost = (type: number, nonzero: number): number =>
  bitCost(
    nonzero,
    defaultCoefficientProbabilities[probabilityOffset(type, type === 0 ? 1 : 0, 0)] ?? 128,
  )

const macroZeroCost = firstTokenCost(0, 0)
const macroNonzeroCost = firstTokenCost(0, 1)

const subblockZeroCost = firstTokenCost(3, 0)
const subblockNonzeroCost = firstTokenCost(3, 1)

const subblockPartitionBits =
  (lumaModeCost[4] ?? 0) + 16 * bitCost(0, keyframeBlockModeProbabilities[0] ?? 128)

const flatBlock = (src: Uint8Array, start: number, width: number): boolean => {
  const first = src[start]
  for (let y = 0; y < 16; y++)
    for (let i = start + y * width, end = i + 16; i < end; i++) if (src[i] !== first) return false
  return true
}

const chooseLumaMode = (
  src: Uint8Array,
  start: number,
  width: number,
  plane: ReconstructionPlane,
  out: number,
  dc: number,
  ac: number,
  stagger: boolean,
  scores: Float64Array,
  flat: boolean,
): number => {
  const lambda = (ac * ac) / 64
  for (let mode = 0; mode < 4; mode++) scores[mode] = (lumaModeCost[mode] ?? 0) * lambda
  let small = subblockPartitionBits * lambda
  const top = out - plane.stride
  const corner = plane.data[top - 1] ?? 0

  // A fixed phase misses thin lines between samples. Stagger the phases
  // on sparse-edge graphics so all four rows and columns are represented.
  const threshold = (ac / 8) ** 2
  for (let y = 0; y < 16; y += 4) {
    for (let x = 0; x < 16; x += 4) {
      const dx = stagger ? ((y >> 2) + (x >> 2)) & 3 : 1
      const dy = stagger ? ((x >> 2) - (y >> 2)) & 3 : 1
      const left = plane.data[out + (y + dy) * plane.stride - 1] ?? 0
      const above = plane.data[top + x + dx] ?? 0
      const p = start + (y + dy) * width + x + dx
      const value = src[p] ?? 0
      const d0 = (value - dc) ** 2
      const d1 = (value - above) ** 2
      const d2 = (value - left) ** 2
      const d3 = (value - clampByte(above + left - corner)) ** 2
      scores[0] =
        (scores[0] ?? 0) + d0 + lambda * (d0 > threshold ? macroNonzeroCost : macroZeroCost)
      scores[1] =
        (scores[1] ?? 0) + d1 + lambda * (d1 > threshold ? macroNonzeroCost : macroZeroCost)
      scores[2] =
        (scores[2] ?? 0) + d2 + lambda * (d2 > threshold ? macroNonzeroCost : macroZeroCost)
      scores[3] =
        (scores[3] ?? 0) + d3 + lambda * (d3 > threshold ? macroNonzeroCost : macroZeroCost)
      const localTop = y === 0 ? above : (src[start + (y - 1) * width + x + dx] ?? 0)
      const localLeft = x === 0 ? left : (src[p - dx - 1] ?? 0)
      const err = (value - ((localTop + localLeft + 1) >> 1)) ** 2
      small += err + lambda * (err > threshold ? subblockNonzeroCost : subblockZeroCost)
    }
  }
  // Reserve the 16x16 partition for smooth prediction. Textured blocks
  // pay a larger token cost when their DC values move into Y2.
  let winner = blockPrediction
  let best = Math.min(small, 16 * (ac / 5) ** 2)
  // One Y2 coefficient carries the distance of a flat block to its DC
  // predictor. Small blocks would round that distance to their own step.
  if (flat)
    scores[0] = Math.min(scores[0] ?? 0, lambda * ((lumaModeCost[0] ?? 0) + 16 * macroZeroCost + 8))
  for (let mode = 0; mode < 4; mode++)
    if ((scores[mode] ?? 0) < best) {
      best = scores[mode] ?? 0
      winner = mode
    }
  return winner
}

// Nodes and leaves of the RFC 6386 keyframe subblock tree (section 11.2).
const subTree = Int8Array.of(0, 2, -1, 4, -2, 6, 8, 12, -3, 10, -5, -6, -4, 14, -7, 16, -8, -9)
const subBits = new Uint8Array(10)
const subLengths = new Uint8Array(10)
const subCosts = new Float64Array(1000)
const initSubTree = (node: number, bits: number, length: number): void => {
  for (let bit = 0; bit <= 1; bit++) {
    const child = subTree[node + bit] ?? 0
    const code = (bits << 1) | bit
    if (child > 0) initSubTree(child, code, length + 1)
    else {
      const mode = -child
      subBits[mode] = code
      subLengths[mode] = length + 1
      for (let context = 0; context < 100; context++) {
        let cost = 0
        let index = 0
        for (let shift = length; shift >= 0; shift--) {
          const branch = (code >> shift) & 1
          cost += bitCost(branch, keyframeBlockModeProbabilities[context * 9 + (index >> 1)] ?? 128)
          index = subTree[index + branch] ?? 0
        }
        subCosts[context * 10 + mode] = cost
      }
    }
  }
}
initSubTree(0, 0, 0)

const writeSubMode = (header: BooleanEncoder, context: number, mode: number): void => {
  const code = subBits[mode] ?? 0
  let node = 0
  for (let shift = (subLengths[mode] ?? 0) - 1; shift >= 0; shift--) {
    const bit = (code >> shift) & 1
    header.bit(bit, keyframeBlockModeProbabilities[context * 9 + (node >> 1)])
    node = subTree[node + bit] ?? 0
  }
}

// Boundary coordinates run from L (0) through the corner (4) to H (12).
// Slots 0..12 hold weighted three-tap averages. Slots 13..25 hold adjacent
// pair averages and slot 26 repeats the bottom left sample.
const directionalSamples = new Uint8Array(8 * 16)
for (let y = 0; y < 4; y++)
  for (let x = 0; x < 4; x++) {
    const p = y * 4 + x
    directionalSamples[p] = 5 + x // VE
    directionalSamples[16 + p] = 3 - y // HE
    directionalSamples[32 + p] = Math.min(12, 6 + x + y) // LD
    directionalSamples[48 + p] = 4 + x - y // RD
    const vr = 2 * x - y
    directionalSamples[64 + p] =
      vr < 0 ? 4 + vr + 1 : vr % 2 === 0 ? 13 + 4 + (vr >> 1) : 5 + (vr >> 1)
    const vl = 2 * x + y
    directionalSamples[80 + p] =
      vl >= 8 ? 6 + (vl - 8) + 4 : vl % 2 === 0 ? 13 + 5 + (vl >> 1) : 6 + (vl >> 1)
    const hd = 2 * y - x
    directionalSamples[96 + p] =
      hd < 0 ? 4 - hd - 1 : hd % 2 === 0 ? 13 + 3 - (hd >> 1) : 3 - (hd >> 1)
    const hu = 2 * y + x
    directionalSamples[112 + p] = hu >= 6 ? 26 : hu % 2 === 0 ? 13 + 2 - (hu >> 1) : 2 - (hu >> 1)
  }

// Estimates in the coefficient domain. Each slot includes the zero/nonzero
// decision, the small-magnitude token and its sign, under the default context.
const tokenCosts = new Float32Array(16 * 3 * 32)
const endCosts = new Float32Array(16 * 3)
const continueCosts = new Float32Array(16 * 3)
for (let i = 0; i < 16; i++)
  for (let c = 0; c < 3; c++) {
    const key = i * 3 + c
    const offset = probabilityOffset(3, i, c)
    const prob = defaultCoefficientProbabilities
    endCosts[key] = bitCost(0, prob[offset] ?? 128)
    continueCosts[key] = bitCost(1, prob[offset] ?? 128)
    for (let m = 0; m < 32; m++) {
      let cost = bitCost(Number(m !== 0), prob[offset + 1] ?? 128)
      if (m) {
        cost += 1 + bitCost(Number(m !== 1), prob[offset + 2] ?? 128)
        if (m > 1) {
          cost += bitCost(Number(m > 4), prob[offset + 3] ?? 128)
          if (m <= 4) {
            cost += bitCost(Number(m !== 2), prob[offset + 4] ?? 128)
            if (m > 2) cost += bitCost(Number(m === 4), prob[offset + 5] ?? 128)
          } else cost += 2 + Math.log2(m)
        }
      }
      tokenCosts[key * 32 + m] = cost
    }
  }

// For a nonzero at scan position i, include the continuation and any
// preceding run of zeros. A trailing run costs only the end marker.
const runCosts = new Float64Array(16 * 3 * 16)
for (let key = 0; key < continueCosts.length; key++) {
  const start = Math.floor(key / 3)
  let cost = continueCosts[key] ?? 0
  for (let i = start; i < 16; i++) {
    runCosts[key * 16 + i] = cost
    cost += tokenCosts[(i === start ? key : i * 3) * 32] ?? 0
  }
}

const scoreQuantized = (
  dct: Int32Array,
  scratch: MacroblockScratch,
  lambda: number,
  modeCost: number,
): number => {
  let distortion = 0
  let bits = modeCost
  let key = 0
  const { yDc, yAc, inverseYDc, inverseYAc, cutoff } = scratch.quantizers
  for (let i = 0; i < 16; i++) {
    const value = Math.abs(dct[zigzag[i] ?? 0] ?? 0)
    if (i ? value < cutoff : value * 2 < yDc) {
      distortion += value * value
      continue
    }
    const m = (value * (i ? inverseYAc : inverseYDc) + 0.5) | 0
    const error = value - m * (i ? yAc : yDc)
    distortion += error * error
    // After a run of zeros the token uses context zero.
    const index = Math.max(i * 3, key) * 32
    bits += (runCosts[key * 16 + i] ?? 0) + (tokenCosts[index + Math.min(31, m)] ?? 0)
    key = (i + 1) * 3 + (m === 1 ? 1 : 2)
  }
  bits += endCosts[key] ?? 0
  return distortion + lambda * bits
}

// Price shortlisted predictions with the current coefficient
// probabilities. The frame updates them once, after the training prefix.
class ModePrices {
  readonly #end = new Float64Array(24)
  readonly #more = new Float64Array(24)
  readonly #levels = new Float64Array(24 * 32)
  readonly #runs = new Float64Array(16 * 3 * 16)
  #model: Uint8Array | undefined
  #left: Int8Array | undefined
  #above: Int8Array | undefined
  #context = 0
  #bits = 0

  bit(value: number, probability = 128) {
    this.#bits -= logProbability[value ? 256 - probability : Math.max(1, probability)] ?? 0
  }

  #level(p: Uint8Array, key: number, m: number) {
    // Type 3 follows three sets of eight bands with three contexts each.
    const offset = (72 + key) * 11
    this.#bits = 0
    this.bit(Number(m !== 0), p[offset + 1])
    if (m) {
      writeMagnitude(this, p, offset, m)
      this.#bits++
    }
    return this.#bits
  }

  prepare(p: Uint8Array, left: Int8Array, above: Int8Array) {
    this.#left = left
    this.#above = above
    if (this.#model === p) return
    this.#model = p
    for (let key = 0; key < 24; key++) {
      const prob = Math.max(1, p[(72 + key) * 11] ?? 128)
      this.#end[key] = bitCost(0, prob)
      this.#more[key] = bitCost(1, prob)
      for (let m = 0; m < 32; m++) this.#levels[key * 32 + m] = this.#level(p, key, m)
    }
    // Include the continuation token and all intervening zeros. A run
    // of zeros resets the context for its next nonzero coefficient.
    for (let key = 0; key < 48; key++) {
      const start = Math.floor(key / 3)
      const first = (bands[start] ?? 0) * 3 + (key % 3)
      let cost = this.#more[first] ?? 0
      for (let i = start; i < 16; i++) {
        this.#runs[key * 16 + i] = cost
        cost += this.#levels[(i === start ? first : (bands[i] ?? 0) * 3) * 32] ?? 0
      }
    }
  }

  // Three contexts at each coefficient and two rows of suffix costs.
  readonly #path = new Int16Array(48)
  readonly #cost = new Float64Array(6)
  // Work backwards from the last possible nonzero. State zero after
  // an AC zero must continue, while contexts one and two may stop.
  refine(
    input: Int32Array,
    q: ReturnType<typeof macroblockQuantizers>,
    out: Int32Array,
    start: number,
    lambda: number,
  ) {
    // Past the last rounded level only the end token can improve the cost.
    let last = 15
    while (last >= 0 && 2 * Math.abs(input[zigzag[last] ?? 0] ?? 0) < (last ? q.yAc : q.yDc)) last--
    if (last < 0) return 0
    const costs = this.#cost,
      path = this.#path
    let suffix = 0
    if (last < 15) {
      const next = (1 - (last & 1)) * 3
      const band = (bands[last + 1] ?? 0) * 3
      costs[next] = Infinity
      costs[next + 1] = lambda * (this.#end[band + 1] ?? 0)
      costs[next + 2] = lambda * (this.#end[band + 2] ?? 0)
    } else costs.fill(0)
    for (let i = last; i >= 0; i--) {
      const v = Math.abs(input[zigzag[i] ?? 0] ?? 0)
      const step = i ? q.yAc : q.yDc
      const m = (v * (i ? q.inverseYAc : q.inverseYDc) + 0.5) | 0
      const here = 3 * (i & 1),
        next = 3 - here
      const zero = i === last ? Infinity : v * v + (costs[next] ?? 0)
      const high = squared(v - m * step) + (costs[next + Math.min(2, m)] ?? 0)
      const low =
        m > 1 ? squared(v - (m - 1) * step) + (costs[next + Math.min(2, m - 1)] ?? 0) : Infinity
      suffix += v * v
      // At DC only the actual neighbor context is reachable.
      const count = i === 0 ? 1 : 3
      for (let context = 0; context < count; context++) {
        const c = i === 0 ? this.#context : context
        const k = (bands[i] ?? 0) * 3 + c
        let best = zero + lambda * (this.#levels[k * 32] ?? 0),
          choice = 0
        if (m) {
          const upper =
            high +
            lambda *
              (m < 32
                ? (this.#levels[k * 32 + m] ?? 0)
                : this.#level(this.#model ?? defaultCoefficientProbabilities, k, m))
          if (upper < best) {
            best = upper
            choice = m
          }
          if (m > 1) {
            const lower =
              low +
              lambda *
                (m <= 32
                  ? (this.#levels[k * 32 + m - 1] ?? 0)
                  : this.#level(this.#model ?? defaultCoefficientProbabilities, k, m - 1))
            if (lower < best) {
              best = lower
              choice = m - 1
            }
          }
        }
        if (c || i === 0) {
          best += lambda * (this.#more[k] ?? 0)
          const end = suffix + lambda * (this.#end[k] ?? 0)
          if (end <= best) {
            best = end
            choice = -1
          }
        }
        costs[here + c] = best
        path[i * 3 + c] = choice
      }
    }
    // Follow the cheapest path in scan order. A negative choice ends the block.
    let c = this.#context,
      end = 0
    out.fill(0, start, start + 16)
    for (let i = 0; i <= last; i++) {
      const m = path[3 * i + c] ?? -1
      if (m < 0) break
      const idx = zigzag[i] ?? 0
      out[start + idx] = (input[idx] ?? 0) < 0 ? -m : m
      if (m) end = i + 1
      c = Math.min(2, m)
    }
    return end
  }

  context(block: number, ends: Uint8Array) {
    const x = block & 3,
      y = block >> 2
    const left = x ? Number(!!ends[block - 1]) : (this.#left?.[y] ?? 0)
    const above = y ? Number(!!ends[block - 4]) : (this.#above?.[x] ?? 0)
    this.#context = left + above
  }

  score(
    dct: Int32Array,
    q: ReturnType<typeof macroblockQuantizers>,
    lambda: number,
    modeCost: number,
    bound: number,
    cutoff: number,
  ) {
    let key = this.#context,
      distortion = 0,
      bits = modeCost
    const { yDc, yAc, inverseYAc, inverseYDc } = q
    for (let i = 0; i < 16; i++) {
      const value = Math.abs(dct[zigzag[i] ?? 0] ?? 0)
      if (i ? value < cutoff : value * 2 < yDc) {
        distortion += value * value
        continue
      }
      const m = (value * (i ? inverseYAc : inverseYDc) + 0.5) | 0
      const error = value - m * (i ? yAc : yDc)
      distortion += error * error
      const index = (bands[i] ?? 0) * 3 + Math.max(0, key - i * 3)
      const level =
        m < 32
          ? (this.#levels[index * 32 + m] ?? 0)
          : this.#level(this.#model ?? defaultCoefficientProbabilities, index, m)
      bits += (this.#runs[key * 16 + i] ?? 0) + level
      if (distortion + lambda * bits >= bound) return Infinity
      key = (i + 1) * 3 + (m === 1 ? 1 : 2)
    }
    if (key < 48) bits += this.#end[(bands[Math.floor(key / 3)] ?? 0) * 3 + (key % 3)] ?? 0
    return distortion + lambda * bits
  }
}

const flatSubModes = Uint8Array.from({ length: 100 }, (_, context) => {
  let best = 0
  for (let i = 1; i < 10; i++)
    if ((subCosts[context * 10 + i] ?? 0) < (subCosts[context * 10 + best] ?? 0)) best = i
  return best
})

const squared = (x: number): number => x * x

const nominateGraphicMode = (
  src: Uint8Array,
  start: number,
  width: number,
  dc: number,
  context: number,
  scratch: MacroblockScratch,
): number => {
  const { edges, averages, sourceBlock } = scratch
  const lambda = scratch.quantizers.yAc ** 2 / 8
  const modeOffset = context * 10
  const corner = edges[4] ?? 0
  let dcScore = lambda * (subCosts[modeOffset] ?? 0)
  let tmScore = lambda * (subCosts[modeOffset + 1] ?? 0)
  for (let y = 0; y < 4; y++) {
    const row = start + y * width
    const left = (edges[3 - y] ?? 0) - corner
    for (let x = 0; x < 4; x++) {
      const value = src[row + x] ?? 0
      sourceBlock[4 * y + x] = value
      dcScore += squared(value - dc)
      tmScore += squared(value - clampByte(left + (edges[5 + x] ?? 0)))
    }
  }
  let winner = Number(tmScore < dcScore)
  let best = Math.min(tmScore, dcScore)
  for (let mode = 2; mode < 10; mode++) {
    const offset = (mode - 2) * 16
    let score = lambda * (subCosts[modeOffset + mode] ?? 0)
    for (let i = 0; i < 16 && score < best; i++)
      score += squared((sourceBlock[i] ?? 0) - (averages[directionalSamples[offset + i] ?? 0] ?? 0))
    if (score < best) {
      best = score
      winner = mode
    }
  }
  return winner
}

const nominateSubMode = (
  src: Uint8Array,
  start: number,
  width: number,
  dc: number,
  context: number,
  scratch: MacroblockScratch,
): number => {
  const { edges, averages } = scratch
  const { yAc } = scratch.quantizers
  // Sample a different column in each row of the 4×4 block.
  const a = src[start + 1] ?? 0
  const b = src[start + width + 3] ?? 0
  const c = src[start + 2 * width] ?? 0
  const d = src[start + width * 3 + 2] ?? 0
  const offset = context * 10
  // Fast searches do not compare the coded residual against DC. Give
  // the mode bits more weight when this sample decides the winner.
  const lambda = (yAc * yAc) / (scratch.fast ? 12 : 64)
  let winner = 0
  let best =
    squared(a - dc) +
    squared(b - dc) +
    squared(c - dc) +
    squared(d - dc) +
    lambda * (subCosts[offset] ?? 0)
  const corner = edges[4] ?? 0
  const tm =
    squared(a - clampByte((edges[3] ?? 0) + (edges[6] ?? 0) - corner)) +
    squared(b - clampByte((edges[2] ?? 0) + (edges[8] ?? 0) - corner)) +
    squared(c - clampByte((edges[1] ?? 0) + (edges[5] ?? 0) - corner)) +
    squared(d - clampByte((edges[0] ?? 0) + (edges[7] ?? 0) - corner)) +
    lambda * (subCosts[offset + 1] ?? 0)
  if (tm < best) {
    best = tm
    winner = 1
  }
  if (scratch.dcOrMotion) return winner
  for (let mode = 2; mode < 10; mode++) {
    const i = (mode - 2) * 16
    const score =
      squared(a - (averages[directionalSamples[i + 1] ?? 0] ?? 0)) +
      squared(b - (averages[directionalSamples[i + 7] ?? 0] ?? 0)) +
      squared(c - (averages[directionalSamples[i + 8] ?? 0] ?? 0)) +
      squared(d - (averages[directionalSamples[i + 14] ?? 0] ?? 0)) +
      lambda * (subCosts[offset + mode] ?? 0)
    if (score < best) {
      best = score
      winner = mode
    }
  }
  return winner
}

// Discount the constant part of the residual. A DC offset costs only
// one coefficient. Half weight leaves room for its level and sign.
const sampleError = (
  a: number,
  b: number,
  c: number,
  d: number,
  e: number,
  f: number,
  g: number,
  h: number,
) => {
  const sum = a + b + c + d + e + f + g + h
  return a * a + b * b + c * c + d * d + e * e + f * f + g * g + h * h - (sum * sum) / 16
}

const shortlist = (
  src: Uint8Array,
  start: number,
  width: number,
  dc: number,
  context: number,
  scratch: MacroblockScratch,
): number => {
  const { edges, averages, order } = scratch
  const corner = edges[4] ?? 0
  const lambda = scratch.quantizers.yAc ** 2 / 16
  // Sample the eight pixels on one checkerboard color.
  const a = src[start + 1] ?? 0
  const b = src[start + width + 3] ?? 0
  const c = src[start + 2 * width] ?? 0
  const d = src[start + 3 * width + 2] ?? 0
  const e = src[start + 3] ?? 0
  const f = src[start + width + 1] ?? 0
  const g = src[start + 2 * width + 2] ?? 0
  const h = src[start + 3 * width] ?? 0
  const offset = context * 10
  const plain =
    sampleError(a - dc, b - dc, c - dc, d - dc, e - dc, f - dc, g - dc, h - dc) +
    lambda * (subCosts[offset] ?? 0)
  const motion =
    sampleError(
      a - clampByte((edges[3] ?? 0) + (edges[6] ?? 0) - corner),
      b - clampByte((edges[2] ?? 0) + (edges[8] ?? 0) - corner),
      c - clampByte((edges[1] ?? 0) + (edges[5] ?? 0) - corner),
      d - clampByte((edges[0] ?? 0) + (edges[7] ?? 0) - corner),
      e - clampByte((edges[3] ?? 0) + (edges[8] ?? 0) - corner),
      f - clampByte((edges[2] ?? 0) + (edges[6] ?? 0) - corner),
      g - clampByte((edges[1] ?? 0) + (edges[7] ?? 0) - corner),
      h - clampByte((edges[0] ?? 0) + (edges[5] ?? 0) - corner),
    ) +
    lambda * (subCosts[offset + 1] ?? 0)
  let best = Math.min(plain, motion),
    second = Math.max(plain, motion),
    third = Infinity,
    fourth = Infinity
  let a0 = Number(motion < plain),
    a1 = 1 - a0,
    a2 = 0,
    a3 = 0
  const limit = scratch.candidates
  for (let mode = 2; mode < 10; mode++) {
    const i = (mode - 2) * 16
    const cost =
      sampleError(
        a - (averages[directionalSamples[i + 1] ?? 0] ?? 0),
        b - (averages[directionalSamples[i + 7] ?? 0] ?? 0),
        c - (averages[directionalSamples[i + 8] ?? 0] ?? 0),
        d - (averages[directionalSamples[i + 14] ?? 0] ?? 0),
        e - (averages[directionalSamples[i + 3] ?? 0] ?? 0),
        f - (averages[directionalSamples[i + 5] ?? 0] ?? 0),
        g - (averages[directionalSamples[i + 10] ?? 0] ?? 0),
        h - (averages[directionalSamples[i + 12] ?? 0] ?? 0),
      ) +
      lambda * (subCosts[offset + mode] ?? 0)

    if (cost < second) {
      if (limit >= 3) {
        fourth = third
        a3 = a2
        third = second
        a2 = a1
      }
      if (cost < best) {
        second = best
        a1 = a0
        best = cost
        a0 = mode
      } else {
        second = cost
        a1 = mode
      }
    } else if (limit >= 3 && cost < fourth) {
      if (cost < third) {
        fourth = third
        a3 = a2
        third = cost
        a2 = mode
      } else {
        fourth = cost
        a3 = mode
      }
    }
  }
  order[0] = a0
  order[1] = a1
  order[2] = a2
  order[3] = a3
  // Skip expensive transforms when the sampled error is far above the best.
  const bound = best * (limit === 4 ? 6 : 2)
  return second > bound ? 1 : third > bound ? 2 : limit === 3 || fourth > bound ? 3 : 4
}

const chooseSubMode = (
  plane: ReconstructionPlane,
  out: number,
  src: Uint8Array,
  start: number,
  width: number,
  context: number,
  scratch: MacroblockScratch,
  cutoff: number,
): number => {
  const { edges, averages, residual, dctTemporary, transformed, bestDct } = scratch
  const { yAc } = scratch.quantizers
  const data = plane.data
  const stride = plane.stride
  const top = out - stride
  for (let i = 0; i < 4; i++) edges[3 - i] = data[out + i * stride - 1] ?? 0
  for (let i = 0; i < 9; i++) edges[4 + i] = data[top + i - 1] ?? 0
  const dc =
    ((edges[0] ?? 0) +
      (edges[1] ?? 0) +
      (edges[2] ?? 0) +
      (edges[3] ?? 0) +
      (edges[5] ?? 0) +
      (edges[6] ?? 0) +
      (edges[7] ?? 0) +
      (edges[8] ?? 0) +
      4) >>
    3
  let flat = true
  for (let i = 0; i < 13; i++)
    if (edges[i] !== dc) {
      flat = false
      break
    }
  let mode = 0
  if (!flat) {
    if (!scratch.dcOrMotion) {
      for (let i = 1; i < 12; i++) {
        const a = edges[i - 1] ?? 0
        const b = edges[i] ?? 0
        const c = edges[i + 1] ?? 0
        averages[i] = (a + 2 * b + c + 2) >> 2
        averages[13 + i] = (b + c + 1) >> 1
      }
      averages[0] = (3 * (edges[0] ?? 0) + (edges[1] ?? 0) + 2) >> 2
      averages[12] = ((edges[11] ?? 0) + 3 * (edges[12] ?? 0) + 2) >> 2
      averages[13] = ((edges[0] ?? 0) + (edges[1] ?? 0) + 1) >> 1
      averages[25] = edges[12] ?? 0
      averages[26] = edges[0] ?? 0
    }
    if (scratch.prices) {
      const prices = scratch.prices
      const count =
        scratch.candidates === 10 ? 10 : shortlist(src, start, width, dc, context, scratch)
      const prediction = scratch.sourceBlock
      const lambda = yAc * yAc * 0.08
      let best = Infinity
      for (let candidate = 0; candidate < count; candidate++) {
        const m = scratch.candidates === 10 ? candidate : (scratch.order[candidate] ?? 0)
        const index = (m - 2) * 16
        for (let y = 0; y < 4; y++) {
          const row = start + y * width,
            k = y * 4
          let a = dc,
            b = dc,
            c = dc,
            d = dc
          if (m >= 2) {
            const i = index + k
            a = averages[directionalSamples[i] ?? 0] ?? 0
            b = averages[directionalSamples[i + 1] ?? 0] ?? 0
            c = averages[directionalSamples[i + 2] ?? 0] ?? 0
            d = averages[directionalSamples[i + 3] ?? 0] ?? 0
          } else if (m === 1) {
            const left = (edges[3 - y] ?? 0) - (edges[4] ?? 0)
            a = clampByte(left + (edges[5] ?? 0))
            b = clampByte(left + (edges[6] ?? 0))
            c = clampByte(left + (edges[7] ?? 0))
            d = clampByte(left + (edges[8] ?? 0))
          }
          prediction[k] = a
          prediction[k + 1] = b
          prediction[k + 2] = c
          prediction[k + 3] = d
          residual[k] = (src[row] ?? 0) - a
          residual[k + 1] = (src[row + 1] ?? 0) - b
          residual[k + 2] = (src[row + 2] ?? 0) - c
          residual[k + 3] = (src[row + 3] ?? 0) - d
        }
        forwardDct(residual, dctTemporary, transformed)
        const bits = subCosts[context * 10 + m] ?? 0
        const cost =
          count === 1
            ? 0
            : prices.score(transformed, scratch.quantizers, lambda, bits, best, cutoff)
        if (cost < best) {
          best = cost
          mode = m
          bestDct.set(transformed)
          for (let k = 0; k < 16; k++) data[out + (k >> 2) * stride + (k & 3)] = prediction[k] ?? 0
        }
      }
      return mode
    }
    mode =
      scratch.graphic && !scratch.sampleGraphic
        ? nominateGraphicMode(src, start, width, dc, context, scratch)
        : nominateSubMode(src, start, width, dc, context, scratch)
  }
  // The DC alternative never reads the predicted plane. Only overwrite the
  // directional predictor if the coded DC residual actually wins.
  if (!scratch.fast || mode === 0) {
    for (let y = 0; y < 4; y++)
      for (let x = 0; x < 4; x++) residual[y * 4 + x] = (src[start + y * width + x] ?? 0) - dc
    forwardDct(residual, dctTemporary, mode === 0 ? bestDct : transformed)
  }
  if (mode !== 0) {
    const dcScore = scratch.fast
      ? 0
      : scoreQuantized(transformed, scratch, yAc * yAc * 0.12, subCosts[context * 10] ?? 0)
    for (let y = 0; y < 4; y++)
      for (let x = 0; x < 4; x++) {
        const k = y * 4 + x
        const pred =
          mode === 1
            ? clampByte((edges[3 - y] ?? 0) + (edges[5 + x] ?? 0) - (edges[4] ?? 0))
            : (averages[directionalSamples[(mode - 2) * 16 + k] ?? 0] ?? 0)
        data[out + y * stride + x] = pred
        residual[k] = (src[start + y * width + x] ?? 0) - pred
      }
    forwardDct(residual, dctTemporary, bestDct)
    if (scratch.fast) return mode
    const directionalScore = scoreQuantized(
      bestDct,
      scratch,
      yAc * yAc * 0.12,
      subCosts[context * 10 + mode] ?? 0,
    )
    if (directionalScore <= dcScore) return mode
    // Keep the winning DC transform in place for quantization.
    scratch.bestDct = transformed
    scratch.transformed = bestDct
  }
  for (let y = 0; y < 4; y++) {
    const row = out + y * stride
    data[row] = dc
    data[row + 1] = dc
    data[row + 2] = dc
    data[row + 3] = dc
  }
  return flat ? (flatSubModes[context] ?? 0) : 0
}

// Round the reciprocal upward on a binary grid so exact half-way
// coefficients still round up. For VP8 transforms below 32768 and steps
// below 512, the error is < 32768 / 2^32, well below half a quantizer unit
// (the closest non-tie is at least 1 / (2 * step) from a boundary).
const quantizerInverse = (step: number): number => Math.ceil(2 ** 32 / step) / 2 ** 32

const macroblockQuantizers = (q: number, highQuality: boolean) => {
  const yDc = vp8DcQuantizers[q] ?? 4
  const yAc = vp8AcQuantizers[q] ?? 4
  const uvDc = Math.min(132, vp8DcQuantizers[Math.max(0, q - 2)] ?? 4)
  // At fine steps, use the UV DC offset for AC too. Drop one more
  // magnitude near zero except at the smallest step.
  const uvAc = highQuality ? (vp8AcQuantizers[Math.max(0, q - 2)] ?? 4) : yAc
  const y2Ac = Math.max(8, Math.floor((yAc * 155) / 100))
  return {
    yDc,
    yAc,
    cutoff: lumaCutoff(yAc),
    busyCutoff: Math.ceil(yAc * 0.75),
    uvDc,
    uvAc,
    uvCutoff: highQuality && uvAc > 4 ? Math.ceil(uvAc / 2) + 1 : 0,
    inverseUvAc: quantizerInverse(uvAc),
    y2Dc: yDc * 2,
    y2Ac,
    inverseYDc: quantizerInverse(yDc),
    inverseYAc: quantizerInverse(yAc),
    inverseUvDc: quantizerInverse(uvDc),
    uvCosts: chromaDcCosts(uvDc),
    inverseY2Dc: quantizerInverse(yDc * 2),
    inverseY2Ac: quantizerInverse(y2Ac),
  }
}

const createMacroblockScratch = (
  quantizers: ReturnType<typeof macroblockQuantizers>,
  prices?: ModePrices,
) => ({
  quantizers,
  graphic: false,
  fast: false,
  dcOrMotion: false,
  sampleGraphic: false,
  candidates: 0,
  order: new Uint8Array(4),
  prices,
  sourceBlock: new Uint8Array(16),
  coefficients: new Int32Array(25 * 16),
  residual: new Int16Array(16),
  dctTemporary: new Int32Array(16),
  transformed: new Int32Array(16),
  reconstructed: new Int32Array(16),
  bestDct: new Int32Array(16),
  dcBlock: new Int32Array(16),
  ends: new Uint8Array(25),
  subModes: new Uint16Array(16),
  scores: new Float64Array(4),
  edges: new Uint8Array(13),
  averages: new Uint8Array(27),
})
type MacroblockScratch = ReturnType<typeof createMacroblockScratch>

// Animations commonly encode many frames at the same quality. Retain
// only the most recent pair of quantizers and their fixed-size workspace.
const createQuantizerScratch = (q: number, fineQ: number, highQuality: boolean) => {
  const baseQuantizers = macroblockQuantizers(q, highQuality)
  return {
    highQuality,
    q,
    fineQ,
    baseQuantizers,
    fineQuantizers: q === fineQ ? baseQuantizers : macroblockQuantizers(fineQ, highQuality),
    scratch: createMacroblockScratch(baseQuantizers),
  }
}
let quantizerScratch: ReturnType<typeof createQuantizerScratch> | undefined

const addDcResidual = (plane: ReconstructionPlane, offset: number, dc: number): void => {
  const delta = (dc + 4) >> 3
  if (delta === 0) return
  for (let y = 0; y < 4; y++) {
    for (let x = 0; x < 4; x++)
      plane.data[offset + x] = clampByte((plane.data[offset + x] ?? 0) + delta)
    offset += plane.stride
  }
}

const encodeLuma16 = (
  yPadded: Uint8Array,
  yStart: number,
  paddedYWidth: number,
  yPlane: ReconstructionPlane,
  yOffset: number,
  yMode: number,
  yPredictDc: number,
  scratch: MacroblockScratch,
): void => {
  const { yDc, yAc, y2Dc, y2Ac } = scratch.quantizers
  const { coefficients, residual, dctTemporary, transformed, reconstructed, dcBlock } = scratch
  predictSquareInto(yPlane, yOffset, 16, yMode, yPredictDc)
  for (let block = 0; block < 16; block++) {
    const dx = (block & 3) * 4
    const dy = (block >> 2) * 4
    if (
      !residual4(
        yPadded,
        yStart + dy * paddedYWidth + dx,
        paddedYWidth,
        yPlane,
        yOffset + dy * yPlane.stride + dx,
        residual,
      )
    ) {
      scratch.ends[block] = 0
      dcBlock[block] = 0
      continue
    }
    forwardDct(residual, dctTemporary, transformed)
    dcBlock[block] = transformed[0] ?? 0
    transformed[0] = 0 // Luma DC is coded in the Y2 block.
    scratch.ends[block] = quantize(
      transformed,
      scratch.quantizers.inverseYDc,
      scratch.quantizers.inverseYAc,
      coefficients,
      block * 16,
      scratch.quantizers.cutoff,
    )
  }
  walsh4x4(dcBlock, dctTemporary, transformed, false)
  scratch.ends[24] = quantize(
    transformed,
    scratch.quantizers.inverseY2Dc,
    scratch.quantizers.inverseY2Ac,
    coefficients,
    384,
  )
  reconstructCoefficients(coefficients, 384, y2Dc, y2Ac, transformed)
  walsh4x4(transformed, dctTemporary, dcBlock, true)
  for (let block = 0; block < 16; block++) {
    if (scratch.ends[block] === 0) {
      addDcResidual(
        yPlane,
        yOffset + (block >> 2) * 4 * yPlane.stride + (block & 3) * 4,
        dcBlock[block] ?? 0,
      )
      continue
    }
    reconstructCoefficients(coefficients, block * 16, yDc, yAc, reconstructed)
    reconstructed[0] = dcBlock[block] ?? 0
    addInverseVp8Block(
      yPlane.data,
      yPlane.stride,
      yOffset + (block >> 2) * 4 * yPlane.stride + (block & 3) * 4,
      reconstructed,
      dctTemporary,
    )
  }
}

const encodeLuma4 = (
  yPadded: Uint8Array,
  yStart: number,
  paddedYWidth: number,
  yPlane: ReconstructionPlane,
  yOffset: number,
  firstRow: boolean,
  rightEdge: boolean,
  column: number,
  aboveModes: Uint8Array,
  leftModes: Uint8Array,
  scratch: MacroblockScratch,
): void => {
  const { yDc, yAc } = scratch.quantizers
  const { coefficients, dctTemporary, reconstructed } = scratch
  // Rightmost subblocks in every subblock row use the same four
  // above-right samples from the macroblock above (section 12.3).
  const aboveRight = yOffset - yPlane.stride + 16
  if (rightEdge || firstRow)
    yPlane.data.fill(
      firstRow ? 127 : (yPlane.data[aboveRight - 1] ?? 0),
      aboveRight,
      aboveRight + 4,
    )
  for (let y = 3; y < 12; y += 4)
    yPlane.data.copyWithin(yOffset + y * yPlane.stride + 16, aboveRight, aboveRight + 4)
  for (let block = 0; block < 16; block += 1) {
    const blockX = (block & 3) * 4
    const blockY = (block >> 2) * 4
    const output = yOffset + (block >> 2) * 4 * yPlane.stride + (block & 3) * 4
    const sampleRow = yStart + blockY * paddedYWidth + blockX
    const ai = column * 4 + (block & 3)
    const li = block >> 2
    const context = (aboveModes[ai] ?? 0) * 10 + (leftModes[li] ?? 0)
    // Sample the source before prediction. The same four pixels are
    // available in a complete picture and in a single band of rows.
    let cutoff = scratch.quantizers.cutoff
    let spread = 0
    if (scratch.prices) {
      scratch.prices.context(block, scratch.ends)
      const a = yPadded[sampleRow + 1] ?? 0
      const b = yPadded[sampleRow + paddedYWidth + 3] ?? 0
      const c = yPadded[sampleRow + 2 * paddedYWidth] ?? 0
      const d = yPadded[sampleRow + 3 * paddedYWidth + 2] ?? 0
      spread = Math.max(a, b, c, d) - Math.min(a, b, c, d)
      if (scratch.candidates !== 10 && spread > yAc) cutoff = scratch.quantizers.busyCutoff
    }
    const mode = chooseSubMode(
      yPlane,
      output,
      yPadded,
      sampleRow,
      paddedYWidth,
      context,
      scratch,
      cutoff,
    )
    scratch.subModes[block] = (context << 4) | mode
    aboveModes[ai] = mode
    leftModes[li] = mode
    const coefficientOffset = block * 16
    const bestDct = scratch.bestDct
    // Keep more detail when the source has little contrast.
    let end =
      scratch.prices && scratch.candidates === 10
        ? scratch.prices.refine(
            bestDct,
            scratch.quantizers,
            coefficients,
            coefficientOffset,
            yAc * yAc * (spread < yAc / 2 ? 0.04 : 0.08),
          )
        : quantize(
            bestDct,
            scratch.quantizers.inverseYDc,
            scratch.quantizers.inverseYAc,
            coefficients,
            coefficientOffset,
            cutoff,
          )
    // On a strong edge, one marginal trailing AC coefficient can cost a
    // run of zero tokens and a sign bit. Preserve low-contrast detail.
    if (scratch.graphic && end > 1) {
      const index = zigzag[end - 1] ?? 0
      if (Math.abs(bestDct[index] ?? 0) * scratch.quantizers.inverseYAc < 0.7) {
        const a = yPadded[sampleRow + 1] ?? 0
        const b = yPadded[sampleRow + paddedYWidth + 3] ?? 0
        const c = yPadded[sampleRow + 2 * paddedYWidth] ?? 0
        const d = yPadded[sampleRow + 3 * paddedYWidth + 2] ?? 0
        if (Math.max(a, b, c, d) - Math.min(a, b, c, d) > 2 * yAc) {
          coefficients[coefficientOffset + index] = 0
          do end--
          while (end > 0 && coefficients[coefficientOffset + (zigzag[end - 1] ?? 0)] === 0)
        }
      }
    }
    scratch.ends[block] = end
    if (end <= 1) {
      if (end === 1) addDcResidual(yPlane, output, (coefficients[coefficientOffset] ?? 0) * yDc)
      continue
    }
    reconstructCoefficients(coefficients, coefficientOffset, yDc, yAc, reconstructed)
    addInverseVp8Block(yPlane.data, yPlane.stride, output, reconstructed, dctTemporary)
  }
}

const encodeChroma = (
  chromaSource: Uint8Array,
  start: number,
  paddedCWidth: number,
  plane: ReconstructionPlane,
  output: number,
  uvMode: number,
  dc: number,
  base: number,
  scratch: MacroblockScratch,
): void => {
  const { uvDc, uvAc } = scratch.quantizers
  const { residual, dctTemporary, transformed, coefficients, reconstructed } = scratch
  predictSquareInto(plane, output, 8, uvMode, dc)
  for (let block = 0; block < 4; block += 1) {
    const blockX = (block & 1) * 4
    const blockY = (block >> 1) * 4
    const sampleRow = start + blockY * paddedCWidth + blockX
    const coefficientOffset = base + block * 16
    if (
      !residual4(
        chromaSource,
        sampleRow,
        paddedCWidth,
        plane,
        output + (block >> 1) * 4 * plane.stride + (block & 1) * 4,
        residual,
      )
    ) {
      scratch.ends[coefficientOffset >> 4] = 0
      continue
    }
    forwardDct(residual, dctTemporary, transformed)
    const end = quantize(
      transformed,
      scratch.quantizers.inverseUvDc,
      scratch.quantizers.inverseUvAc,
      coefficients,
      coefficientOffset,
      scratch.quantizers.uvCutoff,
    )
    scratch.ends[coefficientOffset >> 4] = end
    if (end <= 1) {
      if (end === 1)
        addDcResidual(
          plane,
          output + blockY * plane.stride + blockX,
          (coefficients[coefficientOffset] ?? 0) * uvDc,
        )
      continue
    }
    reconstructCoefficients(coefficients, coefficientOffset, uvDc, uvAc, reconstructed)
    addInverseVp8Block(
      plane.data,
      plane.stride,
      output + (block >> 1) * 4 * plane.stride + (block & 1) * 4,
      reconstructed,
      dctTemporary,
    )
  }
}

// Price only the luma partition, including its Y2 block or subblock modes.
// The entropy contexts of the next macroblock must not change during a trial.
class LumaPrice {
  #bits = 0
  bit(value: number, probability = 128) {
    this.#bits -= logProbability[value ? 256 - probability : Math.max(1, probability)] ?? 0
  }
  score(
    mode: number,
    scratch: MacroblockScratch,
    probabilities: Uint8Array,
    left: Int8Array,
    above: Int8Array,
    source: Uint8Array,
    start: number,
    width: number,
    plane: ReconstructionPlane,
    out: number,
  ) {
    const small = mode === blockPrediction
    const { ends, coefficients, subModes } = scratch
    this.#bits = lumaModeCost[mode] ?? 0
    if (!small)
      writeCoefficientBlock(
        this,
        probabilities,
        coefficients,
        384,
        undefined,
        ends[24] ?? 0,
        1,
        (left[8] ?? 0) + (above[8] ?? 0),
      )
    for (let i = 0; i < 16; i++) {
      if (small) {
        const sub = subModes[i] ?? 0
        this.#bits += subCosts[(sub >> 4) * 10 + (sub & 15)] ?? 0
      }
      const a = i < 4 ? (above[i] ?? 0) : Number(!!ends[i - 4])
      const b = i % 4 === 0 ? (left[i >> 2] ?? 0) : Number(!!ends[i - 1])
      writeCoefficientBlock(
        this,
        probabilities,
        coefficients,
        16 * i,
        undefined,
        ends[i] ?? 0,
        small ? 3 : 0,
        a + b,
      )
    }
    let error = 0
    for (let y = 0; y < 16; y++) {
      for (let x = 0; x < 16; x++)
        error += squared((source[start + x] ?? 0) - (plane.data[out + x] ?? 0))
      start += width
      out += plane.stride
    }
    // The forward transform doubles the scale of the source residual.
    return 4 * error + scratch.quantizers.yAc ** 2 * 0.08 * this.#bits
  }
}

const writeTokens = (
  tokens: BooleanEncoder,
  probabilities: Uint8Array,
  prefix: TokenPrefix | undefined,
  yMode: number,
  coefficients: Int32Array,
  ends: Uint8Array,
  left: Int8Array,
  aboveContext: Int8Array,
): void => {
  if (yMode !== blockPrediction) {
    const nonzero = writeCoefficientBlock(
      tokens,
      probabilities,
      coefficients,
      384,
      prefix,
      ends[24] ?? 0,
      1,
      (left[8] ?? 0) + (aboveContext[8] ?? 0),
    )
    left[8] = aboveContext[8] = Number(nonzero)
  }
  for (let block = 0; block < 24; block += 1) {
    const type = block < 16 ? (yMode === blockPrediction ? 3 : 0) : 2
    const leftIndex = leftIndexes[block] ?? 0
    const aboveIndex = aboveIndexes[block] ?? 0
    const nonzero = writeCoefficientBlock(
      tokens,
      probabilities,
      coefficients,
      block * 16,
      prefix,
      ends[block] ?? 0,
      type,
      (left[leftIndex] ?? 0) + (aboveContext[aboveIndex] ?? 0),
    )
    left[leftIndex] = nonzero ? 1 : 0
    aboveContext[aboveIndex] = nonzero ? 1 : 0
  }
}

const writeModes = (
  header: BooleanEncoder,
  record: number,
  subModes: Uint16Array,
  start: number,
  segment: number,
  skip: number,
): void => {
  if (segment !== 0) {
    header.bit(0, 255)
    header.bit((record >> 5) & 1, segment)
  }
  if (skip !== 0) header.bit(record >> 6, skip)
  const yMode = record & 7
  header.bit(Number(yMode !== blockPrediction), yModeProbabilities[0])
  if (yMode === blockPrediction) {
    for (let i = start; i < start + 16; i++) {
      const sub = subModes[i] ?? 0
      writeSubMode(header, sub >> 4, sub & 15)
    }
  } else {
    header.bit(yMode >> 1, yModeProbabilities[1])
    header.bit(yMode & 1, yModeProbabilities[yMode < 2 ? 2 : 3])
  }
  const path = squarePaths[(record >> 3) & 3] ?? '0'
  for (let i = 0; i < path.length; i++) header.bit(Number(path[i]), uvModeProbabilities[i])
}

class FrameEntropy {
  readonly tokens: BooleanEncoder
  readonly header: BooleanEncoder
  readonly segment: number
  readonly total: number
  readonly icon: boolean
  readonly prefix: TokenPrefix
  readonly modes: ModePrefix
  probabilities: Uint8Array = defaultCoefficientProbabilities
  training = true
  skipped = 0

  constructor(
    header: BooleanEncoder,
    segment: number,
    total: number,
    streaming: boolean,
    tokenPages: number,
    icon: boolean,
  ) {
    this.icon = icon
    this.tokens = tokenPages ? new BooleanEncoder(tokenPageBytes, tokenPages) : new BooleanEncoder()
    this.header = header
    this.segment = segment
    this.total = total
    const training = (!streaming && trainingScratch) || {
      tokens: new TokenPrefix(),
      modes: new ModePrefix(),
    }
    if (!streaming) trainingScratch = training
    this.prefix = training.tokens
    this.modes = training.modes
    this.prefix.histogram.fill(0)
    this.prefix.length = 0
    this.modes.length = 0
  }

  write(
    yMode: number,
    uvMode: number,
    smooth: boolean,
    scratch: MacroblockScratch,
    left: Int8Array,
    above: Int8Array,
    last: boolean,
  ): void {
    // Bits 0..2 select Y, 3..4 select UV, 5 selects the fine segment,
    // and 6 marks a macroblock containing only end-of-block tokens.
    let record = yMode | (uvMode << 3) | (Number(smooth) << 5)
    const prefix = this.training ? this.prefix : undefined
    const start = prefix?.length ?? 0
    writeTokens(
      this.tokens,
      this.probabilities,
      prefix,
      yMode,
      scratch.coefficients,
      scratch.ends,
      left,
      above,
    )
    if (!prefix) {
      writeModes(this.header, record, scratch.subModes, 0, this.segment, 0)
      return
    }
    if (prefix.length - start === (yMode === blockPrediction ? 24 : 25)) {
      this.skipped++
      record |= 64
      let zeroContexts = true
      for (let i = start; i < prefix.length; i++) {
        const descriptor = prefix.data[i] ?? 0
        // Each band has three contexts with eleven probability nodes each.
        zeroContexts &&= (descriptor & 2047) % (3 * 11) === 0
        prefix.data[i] = descriptor | skippedToken
      }
      // With zero neighboring contexts all 24 or 25 EOB decisions are
      // implied by the luma mode. Preserve the histogram and reclaim their
      // prefix storage so more real macroblocks can train the frame model.
      if (zeroContexts) {
        prefix.data[start] = emptyMacroblock | Number(yMode === blockPrediction)
        prefix.length = start + 1
      }
    }
    this.modes.append(record, scratch.subModes)
    if (last || prefix.length >= prefix.limit || this.modes.length >= maxTrainingModes) {
      // A complete icon has no unseen tokens. Use the measured frequencies
      // directly. For a training prefix keep the bias toward the defaults.
      this.probabilities = selectProbabilities(
        prefix.counts(),
        this.header,
        last && this.icon ? 0 : 16,
      )
      const skip = last
        ? selectSkipProbability(prefix, this.probabilities, this.skipped, this.total)
        : 0
      this.header.bit(Number(skip !== 0))
      if (skip !== 0) this.header.uint(skip, 8)
      this.modes.replay(this.header, this.segment, skip)
      prefix.replay(this.tokens, this.probabilities, skip)
      this.training = false
    }
  }
}

// Compare the change in squared error from the normal filter (RFC 6386,
// section 15). Each edge is scored independently on the unfiltered pixels.
// Include the left macroblock edge. The top edge needs rows already released.
// At levels below 15 the high variance threshold is zero.
function filterError(
  src: Uint8Array,
  start: number,
  width: number,
  plane: ReconstructionPlane,
  out: number,
  level: number,
): number {
  const { data, stride } = plane
  let error = 0
  for (let axis = 0; axis < 2; axis++) {
    const step = axis ? stride : 1
    const advance = axis ? 1 : stride
    const delta = axis ? width : 1
    for (let edge = axis ? 4 : 0; edge < 16; edge += 4)
      for (let k = 0; k < 16; k++) {
        const i = out + edge * step + k * advance
        const p = data[i - step] ?? 0
        const q = data[i] ?? 0
        const d = q - p
        const a = data[i - 2 * step] ?? 0
        const b = data[i + step] ?? 0
        if (
          (!d && a === b) ||
          Math.abs(d) * 2 + (Math.abs(a - b) >> 1) > level * 3 + (edge ? 0 : 4)
        )
          continue
        const l = data[i - 3 * step] ?? 0
        const r = data[i + 2 * step] ?? 0
        if (
          Math.max(
            Math.abs(a - p),
            Math.abs(b - q),
            Math.abs(l - a),
            Math.abs(r - b),
            Math.abs((data[i - 4 * step] ?? 0) - l),
            Math.abs((data[i + 3 * step] ?? 0) - r),
          ) > level
        )
          continue
        const adjustment = 3 * d + (a !== p || b !== q ? a - b : 0)

        const j = start + edge * delta + k * (axis ? 1 : width)

        const flat = a === p && b === q
        const left = flat && !edge ? (54 * d + 63) >> 7 : (adjustment + 3) >> 3
        const right = flat && !edge ? left : (adjustment + 4) >> 3
        if (flat) {
          const outer = edge ? (right + 1) >> 1 : (36 * d + 63) >> 7
          error +=
            outer * (outer + 2 * (a - (src[j - 2 * delta] ?? 0))) +
            outer * (outer + 2 * ((src[j + delta] ?? 0) - b))
          if (!edge) {
            const third = (18 * d + 63) >> 7
            error +=
              third * (third + 2 * (l - (src[j - 3 * delta] ?? 0))) +
              third * (third + 2 * ((src[j + 2 * delta] ?? 0) - r))
          }
        }
        error +=
          left * (left + 2 * (p - (src[j - delta] ?? 0))) +
          right * (right + 2 * ((src[j] ?? 0) - q))
      }
  }
  return error
}

const keyframeParameters = (
  width: number,
  height: number,
  ySource: Uint8Array,
  quality: number,
  columns: number,
  rows: number,
  streaming: boolean,
  bounded: boolean,
  checkTexture: boolean,
  highQuality: boolean,
) => {
  // Calibrated with the luma zero interval and linear-light chroma.
  const q = Math.round(((100 - quality) * 126) / 99)
  // Use a lighter quantizer for macroblocks with a smooth source gradient.
  const fineQ = Math.max(0, q - Math.max(1, Math.round(q / 3)))
  const segmented =
    q > 0 &&
    columns * rows >= 16 &&
    18 * Math.ceil((columns * rows) / 16) + 4096 < maxPredictionPartitionLength

  // Estimate the segment-map probability and filter strength from evenly
  // spaced macroblocks. Sample only complete blocks in this prepass.
  const fullColumns = Math.floor(width / 16)
  const fullBlocks = fullColumns * Math.floor(height / 16)
  const samples = Math.min(128, fullBlocks)
  let smoothCount = 0
  let reversals = 0
  let changingPairs = 0
  let hasSharpEdge = false
  for (let i = 0; i < samples; i++) {
    const block = Math.floor(((i + 0.5) * fullBlocks) / samples)
    const start = Math.floor(block / fullColumns) * 16 * width + (block % fullColumns) * 16
    hasSharpEdge ||=
      Math.abs((ySource[start] ?? 0) - (ySource[start + 1] ?? 0)) >= 8 ||
      Math.abs((ySource[start] ?? 0) - (ySource[start + width] ?? 0)) >= 8
    let variation = 0
    for (let y = 1; y < 16; y += 4) {
      const row = start + y * width
      for (let x = 1; x < 16; x += 4) {
        const delta = Math.abs((ySource[row + x] ?? 0) - (ySource[row + x + 1] ?? 0))
        if (checkTexture) {
          const middle = ySource[row + x + 1] ?? 0
          reversals += Number(
            ((ySource[row + x] ?? 0) - middle) * ((ySource[row + x + 2] ?? 0) - middle) > 0,
          )
        }
        variation += delta
        hasSharpEdge ||= delta >= 8
        changingPairs += Number(delta !== 0)
      }
    }
    smoothCount += Number(variation < 48)
  }
  // The first band can be much flatter than the rest of a photograph.
  // Avoid an extreme segment prior and require sparser edges to classify art.
  const threshold = samples * (streaming ? 4 : 8)
  const segmentProbability = streaming
    ? 128
    : Math.max(16, Math.min(240, Math.round((256 * (samples - smoothCount + 1)) / (samples + 2))))
  const filterLevel = segmented ? 0 : changingPairs > threshold ? Math.round(q / 4) : 0

  const header = bounded
    ? new BooleanEncoder(maxPredictionPartitionLength, 1)
    : new BooleanEncoder()
  header.uint(0, 2)
  header.bit(Number(segmented))
  if (segmented) {
    header.bit(1) // update the segment map
    header.bit(1) // update segment feature data
    header.bit(0) // signed deltas from the base quantizer
    header.bit(0) // segment 0 keeps the base quantizer
    header.bit(1) // segment 1 uses the finer quantizer
    header.uint(q - fineQ, 7)
    header.bit(1)
    header.uint(0, 6) // remaining quantizer and filter updates
    header.bit(0) // root keeps probability 255, always select its left branch
    header.bit(1) // signal the probability of segment 0 within that branch
    header.uint(segmentProbability, 8)
    header.bit(0) // segments 2 and 3 are unused
  }
  header.bit(0)
  header.uint(filterLevel, 6)
  header.uint(0, 3)
  header.bit(0)
  header.uint(0, 2)
  header.uint(q, 7)
  header.uint(0, 3) // Y and Y2 keep their segment steps
  header.bit(1) // UV DC delta
  header.uint(2, 4)
  header.bit(1) // negative
  header.bit(Number(highQuality))
  if (highQuality) {
    header.uint(2, 4)
    header.bit(1)
  }
  header.bit(0)
  return {
    q,
    fineQ,
    segmented,
    segmentProbability,
    // Directional searches spend bits on tiny changes in smooth ramps
    // and chance alignments in noise. Retain the ordinary choice there.
    ordinaryModes:
      samples >= 16 &&
      ((!hasSharpEdge && smoothCount === samples && changingPairs > 0 && reversals === 0) ||
        (smoothCount === 0 && changingPairs > 15 * samples && reversals > 8 * samples)),
    graphic: hasSharpEdge && changingPairs < threshold,
    header,
  }
}

// Chroma interpolation reaches across a macroblock boundary. Only synthesize
// an invisible block when a two-pixel margin is also completely transparent.
const invisibleBlock = (
  alpha: Uint8Array,
  width: number,
  height: number,
  x: number,
  y: number,
): boolean => {
  const left = Math.max(0, x - 2)
  const right = Math.min(width, x + 18)
  const bottom = Math.min(height, y + 18)
  for (let row = Math.max(0, y - 2); row < bottom; row++) {
    const start = row * width
    for (let i = start + left; i < start + right; i++) if (alpha[i] !== 0) return false
  }
  return true
}

// Sample the whole frame for the default encoder. In low-memory mode use
// the first band and carry predictions and entropy state across writes.
const createVp8Frame = (
  width: number,
  height: number,
  ySource: Uint8Array,
  quality: number,
  sampleHeight: number,
  effort: number,
  tokenPages = 0,
  hasAlpha = false,
) => {
  // At maximum quality the full search already uses the finest steps.
  // Changing its training prefix slightly lowers the score.
  const highQuality = effort >= 4 && quality >= 90 && !(effort === 6 && quality === 100)
  const fullSearch = effort === 6
  const streaming = sampleHeight < height
  const columns = Math.ceil(width / 16)
  const rows = Math.ceil(height / 16)
  const chromaWidth = Math.ceil(width / 2)
  const { q, fineQ, segmented, segmentProbability, graphic, header, ordinaryModes } =
    keyframeParameters(
      width,
      sampleHeight,
      ySource,
      quality,
      columns,
      rows,
      streaming,
      tokenPages > 0,
      effort >= 4,
      highQuality,
    )
  // Sample up to 48 complete blocks spread across the frame. Both the
  // streaming and bounded writers have the same reconstructed edges here.
  const sampleStep = Math.max(1, ((Math.floor(width / 16) - 1) * Math.floor(height / 16)) / 48)
  const fullLevel = Math.min(14, Math.round(q / 4))
  const halfLevel = Math.round(fullLevel / 2)
  let nextSample = sampleStep / 2
  let sample = 0
  let halfError = 0
  let fullError = 0
  const entropy = new FrameEntropy(
    header,
    segmented ? segmentProbability : 0,
    rows * columns,
    streaming || tokenPages > 0,
    tokenPages,
    hasAlpha && width <= 128 && height <= 128,
  )
  // Fine steps fill the training prefix quickly. Count more real tokens
  // before freezing the model. Even during the last growth the two
  // Int16 buffers together take less than 643 KiB of the scratch space.
  entropy.prefix.limit = highQuality ? 3 * maxTrainingTokens : maxTrainingTokens
  const aboveModes = new Uint8Array(columns * 4)
  const leftModes = new Uint8Array(4)
  const segmentQ = segmented ? fineQ : q
  const workspace =
    !streaming &&
    !tokenPages &&
    quantizerScratch?.q === q &&
    quantizerScratch.fineQ === segmentQ &&
    quantizerScratch.highQuality === highQuality
      ? quantizerScratch
      : createQuantizerScratch(q, segmentQ, highQuality)
  if (!streaming && !tokenPages) quantizerScratch = workspace
  const { baseQuantizers, fineQuantizers, scratch } = workspace
  scratch.graphic = graphic
  scratch.fast = effort <= 2
  scratch.dcOrMotion = effort <= 1 && !graphic
  scratch.sampleGraphic = effort === 0 && graphic
  const defaultChroma = effort === 0 && !graphic
  const fastPhoto = scratch.fast && !graphic
  scratch.candidates = fullSearch ? 10 : effort === 5 ? 4 : highQuality ? 3 : 2
  const search = effort >= 4 && !ordinaryModes
  scratch.prices = search && (fullSearch || highQuality || !graphic) ? new ModePrices() : undefined
  // Ignore nearly perfect 16x16 predictions. Higher efforts also compare closer matches.
  const lowerBound = effort === 4 ? 0.16 : 0.05
  const lumaPrice = search ? new LumaPrice() : undefined
  const { scores } = scratch
  const yPlane = createPlane(columns * 16, 16)
  const uPlane = createPlane(columns * 8, 8)
  const vPlane = createPlane(columns * 8, 8)
  const above = Array.from({ length: columns }, () => new Int8Array(9))
  const paddedYWidth = columns * 16
  const paddedCWidth = columns * 8
  const yScratch = new Uint8Array(
    width === paddedYWidth && height % 16 === 0 ? 0 : paddedYWidth * 16,
  )
  const cScratchSize =
    chromaWidth === paddedCWidth && Math.ceil(height / 2) % 8 === 0 ? 0 : paddedCWidth * 8
  const uScratch = new Uint8Array(cScratchSize)
  const vScratch = new Uint8Array(cScratchSize)
  let row = 0
  const encodeBand = (
    bandHeight: number,
    uSource: Uint8Array,
    vSource: Uint8Array,
    alpha: Uint8Array | undefined,
  ) => {
    balanceHighlights(ySource, uSource, vSource, width, bandHeight)
    const chromaHeight = Math.ceil(bandHeight / 2)
    for (let y = 0; y < bandHeight; y += 16, row++) {
      const yPadded = padBand(ySource, width, bandHeight, y, paddedYWidth, 16, yScratch)
      const uPadded = padBand(uSource, chromaWidth, chromaHeight, y >> 1, paddedCWidth, 8, uScratch)
      const vPadded = padBand(vSource, chromaWidth, chromaHeight, y >> 1, paddedCWidth, 8, vScratch)
      const yBase = yPadded === ySource ? y * paddedYWidth : 0
      const cBase = uPadded === uSource ? (y >> 1) * paddedCWidth : 0
      if (row > 0) {
        yPlane.data.copyWithin(0, 16 * yPlane.stride, 17 * yPlane.stride)
        uPlane.data.copyWithin(0, 8 * uPlane.stride, 9 * uPlane.stride)
        vPlane.data.copyWithin(0, 8 * vPlane.stride, 9 * vPlane.stride)
      }
      leftModes.fill(0)
      const left = new Int8Array(9)
      for (let column = 0; column < columns; column += 1) {
        const aboveContext = above[column] ?? new Int8Array(9)
        const yOffset = yPlane.origin + column * 16
        prepareEdges(yPlane, yOffset, 16, row, column)
        const yStart = yBase + column * 16
        let smooth = false
        if (segmented) {
          let variation = 0
          for (let y = 1; y < 16; y += 4) {
            const start = yStart + y * paddedYWidth
            for (let x = 1; x < 16; x += 4)
              variation += Math.abs((yPadded[start + x] ?? 0) - (yPadded[start + x + 1] ?? 0))
          }
          smooth = variation < 48
        }
        scratch.quantizers = smooth ? fineQuantizers : baseQuantizers
        const { yAc, uvAc, uvCosts } = scratch.quantizers
        const yPredictDc = squareDc(yPlane, yOffset, row, column, 16)
        // The keyframe tag has only 19 bits for this partition. For every
        // starting arithmetic range, sixteen DC luma/UV records take at most
        // 55 renormalization bits. Reserve seven bytes per group plus space
        // for the current block's longest mode paths and coder termination.
        const remaining = (rows - row) * columns - column
        // A pending record can select at most nine tree branches, each
        // emitting at most one byte. Reserve 4 KiB for coefficient updates.
        const usedHeader = entropy.training ? entropy.modes.length * 9 + 4096 : header.byteLength
        const reserveHeader =
          usedHeader + (segmented ? 18 : 7) * Math.ceil(remaining / 16) + 256 >
          maxPredictionPartitionLength
        const chromaOut = uPlane.origin + column * 8
        prepareEdges(uPlane, chromaOut, 8, row, column)
        prepareEdges(vPlane, chromaOut, 8, row, column)
        const uDc = squareDc(uPlane, chromaOut, row, column, 8)
        const vDc = squareDc(vPlane, chromaOut, row, column, 8)
        // The first block has no reconstructed neighbors: its default DC
        // predictor is middle gray. Seed the prediction planes from the source.
        if (
          (row !== 0 || column !== 0) &&
          alpha &&
          invisibleBlock(alpha, width, height, column * 16, row * 16)
        ) {
          storeDcEdges(yPlane, yOffset, 16, yPredictDc)
          storeDcEdges(uPlane, chromaOut, 8, uDc)
          storeDcEdges(vPlane, chromaOut, 8, vDc)
          aboveModes.fill(0, column * 4, column * 4 + 4)
          leftModes.fill(0)
          scratch.ends.fill(0)
          entropy.write(0, 0, smooth, scratch, left, aboveContext, remaining === 1)
          continue
        }
        // On textured photos, fast searches go straight to 4x4 prediction.
        const flat = !reserveHeader && flatBlock(yPadded, yStart, paddedYWidth)
        let yMode = reserveHeader
          ? 0
          : fastPhoto && !smooth && !flat
            ? blockPrediction
            : chooseLumaMode(
                yPadded,
                yStart,
                paddedYWidth,
                yPlane,
                yOffset,
                yPredictDc,
                yAc,
                graphic,
                scores,
                flat,
              )

        // In the fine segment, try both partitions when a 16x16 predictor
        // fits the sample. The first trial only changes the block interior.
        let large = 0
        let largeCost = Infinity
        if (lumaPrice && !reserveHeader && smooth && !flat) {
          for (let i = 1; i < 4; i++) if ((scores[i] ?? 0) < (scores[large] ?? 0)) large = i
          if ((scores[large] ?? 0) < yAc * yAc && (scores[large] ?? 0) > yAc * yAc * lowerBound) {
            encodeLuma16(yPadded, yStart, paddedYWidth, yPlane, yOffset, large, yPredictDc, scratch)
            largeCost = lumaPrice.score(
              large,
              scratch,
              entropy.probabilities,
              left,
              aboveContext,
              yPadded,
              yStart,
              paddedYWidth,
              yPlane,
              yOffset,
            )
            yMode = blockPrediction
          }
        }
        if (yMode === blockPrediction) {
          if (scratch.prices) scratch.prices.prepare(entropy.probabilities, left, aboveContext)
          encodeLuma4(
            yPadded,
            yStart,
            paddedYWidth,
            yPlane,
            yOffset,
            row === 0,
            column === columns - 1,
            column,
            aboveModes,
            leftModes,
            scratch,
          )

          if (
            lumaPrice &&
            largeCost < Infinity &&
            largeCost <
              lumaPrice.score(
                yMode,
                scratch,
                entropy.probabilities,
                left,
                aboveContext,
                yPadded,
                yStart,
                paddedYWidth,
                yPlane,
                yOffset,
              )
          )
            yMode = large
        }
        if (yMode !== blockPrediction) {
          encodeLuma16(yPadded, yStart, paddedYWidth, yPlane, yOffset, yMode, yPredictDc, scratch)
          const mapped = macroToSubMode[yMode] ?? 0
          aboveModes.fill(mapped, column * 4, column * 4 + 4)
          leftModes.fill(mapped)
        }
        const chromaStart = cBase + column * 8
        // Fine segments and artwork benefit most from directional chroma.
        let uvMode = 0
        if (!reserveHeader && (!defaultChroma || smooth)) {
          for (let mode = 0; mode < 4; mode++)
            scores[mode] = ((squareModeCost[mode] ?? 0) * uvAc * uvAc) / 64
          scoreChromaModes(
            scores,
            uPadded,
            chromaStart,
            paddedCWidth,
            uPlane,
            chromaOut,
            uvCosts,
            uDc,
          )
          scoreChromaModes(
            scores,
            vPadded,
            chromaStart,
            paddedCWidth,
            vPlane,
            chromaOut,
            uvCosts,
            vDc,
          )
          for (let mode = 1; mode < 4; mode++)
            if ((scores[mode] ?? 0) < (scores[uvMode] ?? 0)) uvMode = mode
        }
        encodeChroma(
          uPadded,
          chromaStart,
          paddedCWidth,
          uPlane,
          chromaOut,
          uvMode,
          uDc,
          256,
          scratch,
        )
        encodeChroma(
          vPadded,
          chromaStart,
          paddedCWidth,
          vPlane,
          chromaOut,
          uvMode,
          vDc,
          320,
          scratch,
        )
        if (
          segmented &&
          column > 0 &&
          (column + 1) * 16 <= width &&
          (row + 1) * 16 <= height &&
          ++sample >= nextSample
        ) {
          nextSample += sampleStep
          if (yMode === blockPrediction || scratch.ends.some(Boolean)) {
            halfError += filterError(yPadded, yStart, paddedYWidth, yPlane, yOffset, halfLevel)
            fullError += filterError(yPadded, yStart, paddedYWidth, yPlane, yOffset, fullLevel)
          }
        }
        entropy.write(yMode, uvMode, smooth, scratch, left, aboveContext, remaining === 1)
        above[column] = aboveContext
      }
    }
  }
  const finish = () => {
    // Chrome and incremental libwebp need eight bytes of prediction data
    // even when a single flat macroblock fits in seven.
    const firstPartition = header.finish(8)
    // In the two-segment header the six reserved level bits end at bit 39.
    // All bits through this field have probability 128. After the initial
    // zero the range remains 128, so these bits are literal even if mode
    // replay started before we reached the last sample.
    if (segmented && Math.min(halfError, fullError) < 0) {
      const level = halfError < fullError ? halfLevel : fullLevel
      firstPartition[4] = (firstPartition[4] ?? 0) | level
    }
    if (firstPartition.length > maxPredictionPartitionLength)
      throw invalidInput('VP8 prediction partition exceeds the frame tag')
    const tokenPartition = entropy.tokens.finish()
    const frameTag = new Uint8Array(10)
    const tag = (firstPartition.length << 5) | 0x10
    frameTag[0] = tag & 255
    frameTag[1] = (tag >>> 8) & 255
    frameTag[2] = tag >>> 16
    frameTag.set([0x9d, 0x01, 0x2a], 3)
    frameTag[6] = width & 255
    frameTag[7] = width >>> 8
    frameTag[8] = height & 255
    frameTag[9] = height >>> 8
    return {
      frameTag,
      firstPartition,
      tokenPartition,
      pages: entropy.tokens.pages,
      tokenLength: entropy.tokens.byteLength,
    }
  }
  return { encodeBand, finish }
}

// Limited-range Y is 16..235 and both chroma channels are 16..240.
const writeRgb8Pair = (
  top: Uint8Array,
  topOffset: number,
  bottom: Uint8Array | undefined,
  bottomOffset: number,
  width: number,
  y: number,
  yPlane: Uint8Array,
  uPlane: Uint8Array,
  vPlane: Uint8Array,
  step = 3,
): void => {
  const chromaWidth = (width + 1) >> 1
  const yRow = y * width
  const lowerRow = yRow + width
  const chromaRow = (y >> 1) * chromaWidth
  const evenWidth = width & ~1
  for (let x = 0; x < evenWidth; x += 2) {
    const topSource = topOffset + x * step
    const red0 = top[topSource] ?? 0
    const green0 = top[topSource + 1] ?? 0
    const blue0 = top[topSource + 2] ?? 0
    const red1 = top[topSource + step] ?? 0
    const green1 = top[topSource + step + 1] ?? 0
    const blue1 = top[topSource + step + 2] ?? 0
    const y00 = luma601(red0, green0, blue0)
    const y01 = luma601(red1, green1, blue1)
    yPlane[yRow + x] = y00
    yPlane[yRow + x + 1] = y01
    let r = (linear[red0] ?? 0) + (linear[red1] ?? 0)
    let g = (linear[green0] ?? 0) + (linear[green1] ?? 0)
    let b = (linear[blue0] ?? 0) + (linear[blue1] ?? 0)
    if (bottom) {
      const bottomSource = bottomOffset + x * step
      const red2 = bottom[bottomSource] ?? 0
      const green2 = bottom[bottomSource + 1] ?? 0
      const blue2 = bottom[bottomSource + 2] ?? 0
      const red3 = bottom[bottomSource + step] ?? 0
      const green3 = bottom[bottomSource + step + 1] ?? 0
      const blue3 = bottom[bottomSource + step + 2] ?? 0
      yPlane[lowerRow + x] = luma601(red2, green2, blue2)
      yPlane[lowerRow + x + 1] = luma601(red3, green3, blue3)
      r += (linear[red2] ?? 0) + (linear[red3] ?? 0)
      g += (linear[green2] ?? 0) + (linear[green3] ?? 0)
      b += (linear[blue2] ?? 0) + (linear[blue3] ?? 0)
    } else {
      r *= 2
      g *= 2
      b *= 2
    }
    writeChroma(uPlane, vPlane, chromaRow + (x >> 1), r, g, b)
  }
  if (evenWidth < width) {
    const topSource = topOffset + evenWidth * step
    const red0 = top[topSource] ?? 0
    const green0 = top[topSource + 1] ?? 0
    const blue0 = top[topSource + 2] ?? 0
    yPlane[yRow + evenWidth] = luma601(red0, green0, blue0)
    const red1 = bottom?.[bottomOffset + evenWidth * step] ?? red0
    const green1 = bottom?.[bottomOffset + evenWidth * step + 1] ?? green0
    const blue1 = bottom?.[bottomOffset + evenWidth * step + 2] ?? blue0
    if (bottom) yPlane[lowerRow + evenWidth] = luma601(red1, green1, blue1)
    writeChroma(
      uPlane,
      vPlane,
      chromaRow + (evenWidth >> 1),
      2 * ((linear[red0] ?? 0) + (linear[red1] ?? 0)),
      2 * ((linear[green0] ?? 0) + (linear[green1] ?? 0)),
      2 * ((linear[blue0] ?? 0) + (linear[blue1] ?? 0)),
    )
  }
}

// VP8 shares one chroma sample between four pixels. Extend a visible
// neighbor's RGB into transparent runs before downsampling to avoid
// blending an invisible background color into the visible contour.
const extendTransparentRows = (
  source: Uint8Array,
  output: Uint8Array,
  rowBytes: number,
  stride: number,
  height: number,
): void => {
  if (stride === rowBytes) output.set(source)
  for (let y = 0; y < height; y++) {
    const src = y * stride
    const dest = y * rowBytes
    if (stride !== rowBytes) output.set(source.subarray(src, src + rowBytes), dest)
    for (let x = 0; x < rowBytes; ) {
      if (source[src + x + 3] !== 0) {
        x += 4
        continue
      }
      const start = x
      while (x < rowBytes && source[src + x + 3] === 0) x += 4
      if (x - start === rowBytes) {
        output.fill(0, dest, dest + rowBytes)
        break
      }
      const left = src + (start === 0 ? x : start - 4)
      const right = x === rowBytes ? left : src + x
      const mid = start + Math.ceil((x - start) / 8) * 4
      for (let i = start; i < x; i += 4) {
        const neighbor = i < mid ? left : right
        output[dest + i] = source[neighbor] ?? 0
        output[dest + i + 1] = source[neighbor + 1] ?? 0
        output[dest + i + 2] = source[neighbor + 2] ?? 0
      }
    }
  }
}

// Horizontal extension leaves fully clear rows black. At the top and bottom
// of the picture, a shared chroma row can therefore include one neutral
// sample per column. Undo that average and extend the edge into the border
// so the decoder can interpolate chroma on both sides of the visible row.
function extendPadding(
  alpha: Uint8Array,
  width: number,
  y: Uint8Array,
  u: Uint8Array,
  v: Uint8Array,
) {
  const first = alpha.findIndex((a) => a !== 0)
  if (first < 0) return
  const top = Math.floor(first / width)
  const bottom = Math.floor(alpha.findLastIndex((a) => a !== 0) / width)
  const last = alpha.length / width - 1
  const stride = Math.ceil(width / 2)
  // For a single visible row, restore the shared sample before copying it either way.
  const bottomFirst = top === bottom && top % 2 === 0
  for (const direction of bottomFirst ? [1, -1] : [-1, 1]) {
    const edge = direction < 0 ? top : bottom
    if (direction < 0 ? edge === 0 : edge === last) continue
    const start = (edge >> 1) * stride
    const shared = edge >> 1 === (edge + direction) >> 1
    for (const plane of [u, v]) {
      if (shared)
        for (let i = start; i < start + stride; i++)
          plane[i] = clampByte(2 * (plane[i] ?? 128) - 128)
      for (let i = 1; i <= 2; i++) {
        const at = start + direction * i * stride
        if (at >= 0) plane.copyWithin(at, start, start + stride)
      }
    }
    for (let i = 1; i <= 4; i++) {
      const at = (edge + direction * i) * width
      if (at >= 0) y.copyWithin(at, edge * width, (edge + 1) * width)
    }
  }
}

// A transparent-color extension or a flat fill repeats the same RGB
// across a scanline. Alpha can still vary independently at every pixel.
const writeRgbaYuv = (
  data: Uint8Array,
  stride: number,
  width: number,
  height: number,
  firstY: number,
  yPlane: Uint8Array,
  sums: Uint16Array,
  alpha: Uint8Array,
): boolean => {
  const pixels = new DataView(data.buffer, data.byteOffset, data.byteLength)
  const chromaWidth = Math.ceil(width / 2)
  let opacity = 255
  let lastRgb = -1
  let luma = 0
  let r = 0,
    g = 0,
    b = 0
  for (let row = 0; row < height; row++) {
    const start = row * stride
    const dest = (firstY + row) * width
    const chroma = ((firstY + row) >> 1) * chromaWidth
    for (let x = 0; x < width; x++) {
      const pixel = pixels.getUint32(start + 4 * x, true)
      const rgb = pixel & 0xffffff
      if (rgb !== lastRgb) {
        const red = rgb & 255
        const green = (rgb >>> 8) & 255
        const blue = rgb >>> 16
        luma = luma601(red, green, blue)
        r = linear[red] ?? 0
        g = linear[green] ?? 0
        b = linear[blue] ?? 0
        lastRgb = rgb
      }
      yPlane[dest + x] = luma
      alpha[dest + x] = pixel >>> 24
      opacity &= pixel >>> 24
      const index = 3 * (chroma + (x >> 1))
      sums[index] = (sums[index] ?? 0) + r
      sums[index + 1] = (sums[index + 1] ?? 0) + g
      sums[index + 2] = (sums[index + 2] ?? 0) + b
    }
  }
  return opacity !== 255
}

const channels = (format: PixelFormat): number =>
  format === 'gray8' ? 1 : format === 'rgb8' ? 3 : format === 'rgba8' ? 4 : 0
const uint24 = (data: Uint8Array, offset: number, value: number): void => {
  data[offset] = value & 255
  data[offset + 1] = (value >>> 8) & 255
  data[offset + 2] = (value >>> 16) & 255
}
const uint32 = (data: Uint8Array, offset: number, value: number): void =>
  new DataView(data.buffer, data.byteOffset, data.byteLength).setUint32(offset, value, true)

// Keep a following macroblock row for the transparent-block margin.
const bandRows = 128
const bufferedRows = bandRows + 16

const tokenPageBytes = 65536

// For the managed path only. The ordinary whole-image Y plane determines
// segmentation and filtering. No metadata, accelerator or lowMemory mode.
export function boundedLossyWebp(
  width: number,
  height: number,
  format: PixelFormat,
  effort = 4,
  tokenPages = 1 + Math.ceil((2 * width * height) / tokenPageBytes),
  clearPadding = false,
) {
  if (
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width < 1 ||
    height < 1 ||
    width > 16383 ||
    height > 16383 ||
    !channels(format) ||
    !Number.isInteger(effort) ||
    effort < 0 ||
    effort > 6 ||
    !Number.isInteger(tokenPages) ||
    tokenPages < 1 ||
    tokenPages > 32768
  )
    throw invalidInput('Invalid managed WebP encoder parameters')
  const pixels = width * height
  const yuv = pixels + 2 * Math.ceil(width / 2) * Math.ceil(height / 2)
  // Prefix growth, cost tables and transform scratch fit in 1 MiB. The
  // planes, padding, chroma accumulators and transparent rows scale with width.
  const scratch = 1048576 + 256 * width
  const partitions = maxPredictionPartitionLength + tokenPages * tokenPageBytes
  const alpha = format === 'rgba8'
  // Raw and trial alpha, ARGB residuals, six-byte tokens, shallow match
  // table, predictor map and prefix tables. The fixed 2 MiB includes up
  // to 16384 heads, 16 Int32 slots per head and the 256 mask labels.
  // Auxiliary mode and palette tokens finish before the main tokens.
  // Their 65536-entry match tables fit in the same allowance. The trial
  // stops at raw size.
  const mask = alpha
    ? 12 * pixels + 4 * Math.ceil(width / 16) * Math.ceil(height / 16) + 2097152
    : 0
  return {
    bytes: yuv + scratch + partitions + mask,
    maxFileBytes: partitions + (alpha ? pixels : 0) + 64,
    create(sink: ImageSink, quality = 80): ImageEncoder {
      if (!Number.isInteger(quality) || quality < 1 || quality > 100)
        throw invalidInput('Invalid WebP quality')
      return new LossyWebpEncoder(
        sink,
        width,
        height,
        format,
        quality,
        undefined,
        undefined,
        false,
        effort,
        tokenPages,
        clearPadding,
      )
    },
  }
}

export class LossyWebpEncoder implements ImageEncoder {
  readonly #sink: ImageSink
  readonly #width: number
  readonly #height: number
  readonly #format: PixelFormat
  readonly #channels: number
  readonly #quality: number
  readonly #clearPadding: boolean
  readonly #effort: number
  readonly #metadata: Readonly<PreservedMetadata> | undefined
  readonly #y: Uint8Array
  readonly #u: Uint8Array
  readonly #v: Uint8Array
  readonly #sums: Uint16Array | undefined
  readonly #pendingRgb: Uint8Array | undefined
  readonly #alphaBand: Uint8Array | undefined
  #alpha: Uint8Array | undefined
  readonly #kernel: WebpKernel | undefined
  #rgbaScratch: Uint8Array | undefined
  #frame: ReturnType<typeof createVp8Frame> | undefined
  #bandTop = 0
  readonly #streaming: boolean
  readonly #tokenPages: number
  #hasPendingRgb = false
  #expectedY = 0
  #finished = false

  constructor(
    sink: ImageSink,
    width: number,
    height: number,
    format: PixelFormat,
    quality: number,
    metadata: Readonly<PreservedMetadata> | undefined,
    kernel?: WebpKernel,
    lowMemory = false,
    effort = 4,
    tokenPages = 0,
    clearPadding = false,
  ) {
    this.#clearPadding = clearPadding
    this.#tokenPages = tokenPages
    if (width > 0x3fff || height > 0x3fff)
      throw invalidInput('Lossy VP8 dimensions must fit in 14 bits')
    this.#sink = sink
    this.#width = width
    this.#height = height
    this.#format = format
    this.#channels = channels(format)
    if (this.#channels === 0) throw invalidInput(`WebP encoder does not support ${format} pixels`)
    this.#quality = quality
    this.#effort = effort
    this.#metadata = metadata
    this.#streaming = lowMemory && height > bufferedRows
    const capacity = this.#streaming ? bufferedRows : height
    this.#y = new Uint8Array(width * capacity)
    const chromaPixels = Math.ceil(width / 2) * Math.ceil(capacity / 2)
    const directRgb = this.#channels === 3
    this.#u = new Uint8Array(chromaPixels)
    this.#v = new Uint8Array(chromaPixels)
    const band = Math.ceil(width / 2) * Math.min(8, Math.ceil(height / 2))
    this.#sums = directRgb ? undefined : new Uint16Array(3 * band)
    this.#pendingRgb = directRgb ? new Uint8Array(width * 3) : undefined
    this.#alphaBand = format === 'rgba8' ? new Uint8Array(width * Math.min(16, height)) : undefined
    this.#kernel = kernel
  }

  #flushBand(): void {
    this.#frame ??= createVp8Frame(
      this.#width,
      this.#height,
      this.#y,
      this.#quality,
      bandRows,
      this.#effort,
    )
    this.#frame.encodeBand(bandRows, this.#u, this.#v, this.#alpha)
    this.#y.copyWithin(0, bandRows * this.#width)
    const offset = (bandRows >> 1) * Math.ceil(this.#width / 2)
    this.#u.copyWithin(0, offset)
    this.#v.copyWithin(0, offset)
    this.#bandTop += bandRows
  }

  async write(block: PixelBlock): Promise<void> {
    const rowBytes = this.#width * this.#channels
    if (
      this.#finished ||
      block.x !== 0 ||
      block.y !== this.#expectedY ||
      block.width !== this.#width ||
      block.format !== this.#format ||
      block.height < 1 ||
      block.y + block.height > this.#height ||
      block.stride < rowBytes ||
      block.data.byteLength < block.stride * (block.height - 1) + rowBytes
    )
      throw invalidInput('WebP encoder requires ordered, full-width pixel blocks')
    const chromaWidth = Math.ceil(this.#width / 2)
    if (this.#channels === 3) {
      const u = this.#u
      const v = this.#v
      const pending = this.#pendingRgb
      if (!pending) throw invalidInput('WebP encoder is missing RGB planes')
      let row = 0
      if (this.#hasPendingRgb) {
        writeRgb8Pair(
          pending,
          0,
          block.data,
          0,
          this.#width,
          this.#expectedY - this.#bandTop - 1,
          this.#y,
          u,
          v,
        )
        this.#hasPendingRgb = false
        row = 1
        if (this.#streaming && this.#expectedY + row - this.#bandTop === bufferedRows)
          this.#flushBand()
      }
      while (row + 1 < block.height) {
        writeRgb8Pair(
          block.data,
          row * block.stride,
          block.data,
          (row + 1) * block.stride,
          this.#width,
          this.#expectedY + row - this.#bandTop,
          this.#y,
          u,
          v,
        )
        row += 2
        if (this.#streaming && this.#expectedY + row - this.#bandTop === bufferedRows)
          this.#flushBand()
      }
      if (row < block.height) {
        pending.set(block.data.subarray(row * block.stride, row * block.stride + this.#width * 3))
        this.#hasPendingRgb = true
      }
      this.#expectedY += block.height
      return
    }
    // Finish chroma sums every 16 rows, including blocks split on odd rows.
    for (let row = 0; row < block.height; ) {
      const height = Math.min(16 - (this.#expectedY & 15), block.height - row)
      const start = row * block.stride
      const data = block.data.subarray(start, start + (height - 1) * block.stride + rowBytes)
      if (this.#channels === 4) {
        let opaque = true
        let hasTransparent = false
        for (let y = 0; y < height && !hasTransparent; y++)
          for (let x = 3; x < rowBytes; x += 4)
            if (data[y * block.stride + x] !== 255) {
              opaque = false
              if (data[y * block.stride + x] !== 0) continue
              hasTransparent = true
              break
            }
        // Complete opaque bands need no alpha copy or chroma accumulators.
        if (opaque && height === 16) {
          const y = this.#expectedY - this.#bandTop
          for (let i = 0; i < height; i += 2)
            writeRgb8Pair(
              data,
              i * block.stride,
              data,
              (i + 1) * block.stride,
              this.#width,
              y + i,
              this.#y,
              this.#u,
              this.#v,
              4,
            )
          this.#alpha?.fill(
            255,
            this.#expectedY * this.#width,
            (this.#expectedY + height) * this.#width,
          )
          this.#expectedY += height
          if (this.#streaming && y + height === bufferedRows) this.#flushBand()
        } else if (hasTransparent) {
          this.#rgbaScratch ??= new Uint8Array(rowBytes * Math.min(16, this.#height))
          extendTransparentRows(data, this.#rgbaScratch, rowBytes, block.stride, height)
          this.#writeYuv(this.#rgbaScratch, rowBytes, height, chromaWidth)
        } else this.#writeYuv(data, block.stride, height, chromaWidth)
      } else this.#writeYuv(data, block.stride, height, chromaWidth)
      row += height
    }
  }

  #writeYuv(data: Uint8Array, stride: number, height: number, chromaWidth: number): void {
    const sums = this.#sums
    if (!sums) throw invalidInput('WebP encoder is missing chroma accumulators')
    const first = this.#expectedY & 15
    const top = this.#expectedY - first
    const yBand = this.#y.subarray((top - this.#bandTop) * this.#width)
    const alphaBand = this.#alphaBand
    let transparent = false
    if (alphaBand) {
      transparent = writeRgbaYuv(data, stride, this.#width, height, first, yBand, sums, alphaBand)
    } else {
      for (let row = 0; row < height; row++) {
        const offset = (first + row) * this.#width
        for (let x = 0; x < this.#width; x++)
          yBand[offset + x] = ((56284 * (data[row * stride + x] ?? 0) + 32768) >> 16) + 16
      }
    }
    if (transparent && !this.#alpha) {
      // Opaque RGBA needs no separate full-size ALPH plane.
      this.#alpha = new Uint8Array(this.#width * this.#height)
      this.#alpha.fill(255, 0, top * this.#width)
    }
    this.#expectedY += height
    const rows = first + height
    if (rows !== 16 && this.#expectedY !== this.#height) return
    if (this.#alpha && alphaBand)
      this.#alpha.set(alphaBand.subarray(0, rows * this.#width), top * this.#width)
    const offset = ((top - this.#bandTop) >> 1) * chromaWidth
    finalizeChroma(sums, this.#u, this.#v, offset, this.#width, rows, chromaWidth)
    if (this.#streaming && this.#expectedY - this.#bandTop === bufferedRows) this.#flushBand()
  }

  async finish(): Promise<void> {
    if (this.#finished || this.#expectedY !== this.#height)
      throw invalidInput('WebP encoder received incomplete pixels')
    this.#finished = true
    if (this.#hasPendingRgb && this.#pendingRgb) {
      writeRgb8Pair(
        this.#pendingRgb,
        0,
        undefined,
        0,
        this.#width,
        this.#height - this.#bandTop - 1,
        this.#y,
        this.#u,
        this.#v,
      )
      this.#hasPendingRgb = false
    }
    const alpha = this.#alpha
    if (alpha && this.#clearPadding) extendPadding(alpha, this.#width, this.#y, this.#u, this.#v)
    const frame =
      this.#frame ??
      createVp8Frame(
        this.#width,
        this.#height,
        this.#y,
        this.#quality,
        this.#height,
        this.#effort,
        this.#tokenPages,
        alpha !== undefined,
      )
    frame.encodeBand(this.#height - this.#bandTop, this.#u, this.#v, alpha)
    const vp8 = frame.finish()
    // Keep raw alpha on a tie. Filtering and compression are reversible.
    let alphaHeader = 0
    let alphaPayload = alpha
    if (alpha) {
      const { encodeAlphaImageStream } = await import('./webp-lossless-encode.ts')
      const stream = encodeAlphaImageStream(
        alpha,
        this.#width,
        this.#height,
        this.#kernel,
        this.#tokenPages > 0,
      )
      if (stream.data.byteLength < alpha.byteLength) {
        alphaHeader = stream.header
        alphaPayload = stream.data
      }
    }
    const icc = this.#metadata?.icc
    const exif = this.#metadata?.exif
    const xmp = this.#metadata?.xmp
    if (icc && iccColorSpace(icc) !== 'rgb')
      throw invalidInput('Preserved ICC profile does not match WebP RGB output pixels')
    const extended =
      alpha !== undefined || icc !== undefined || exif !== undefined || xmp !== undefined
    const vp8Length = vp8.frameTag.length + vp8.firstPartition.length + vp8.tokenLength
    const vp8Padding = vp8Length & 1
    const alphaLength = alphaPayload ? 1 + alphaPayload.byteLength : 0
    const alphaPadding = alphaLength & 1
    const iccBytes = icc ? 8 + icc.byteLength + (icc.byteLength & 1) : 0
    const exifBytes = exif ? 8 + exif.byteLength + (exif.byteLength & 1) : 0
    const xmpBytes = xmp ? 8 + xmp.byteLength + (xmp.byteLength & 1) : 0
    const bodyLength = extended
      ? 4 +
        18 +
        iccBytes +
        (alpha ? 8 + alphaLength + alphaPadding : 0) +
        8 +
        vp8Length +
        vp8Padding +
        exifBytes +
        xmpBytes
      : 4 + 8 + vp8Length + vp8Padding
    // Both arithmetic coders have settled all carries before the first write.
    const output = new Uint8Array(this.#tokenPages ? (alphaPayload ? 39 : 12) : 8 + bodyLength)
    output.set([82, 73, 70, 70], 0)
    uint32(output, 4, bodyLength)
    output.set([87, 69, 66, 80], 8)
    let offset = 12
    if (extended) {
      output.set([86, 80, 56, 88], offset)
      uint32(output, offset + 4, 10)
      output[offset + 8] = (icc ? 0x20 : 0) | (alpha ? 0x10 : 0) | (exif ? 0x08 : 0) | (xmp ? 4 : 0)
      uint24(output, offset + 12, this.#width - 1)
      uint24(output, offset + 15, this.#height - 1)
      offset += 18
      if (icc) {
        output.set([73, 67, 67, 80], offset)
        uint32(output, offset + 4, icc.byteLength)
        output.set(icc, offset + 8)
        offset += iccBytes
      }
      if (alphaPayload) {
        output.set([65, 76, 80, 72], offset)
        uint32(output, offset + 4, alphaLength)
        output[offset + 8] = alphaHeader
        if (!this.#tokenPages) output.set(alphaPayload, offset + 9)
        offset += 8 + alphaLength + alphaPadding
      }
    }
    if (this.#tokenPages) {
      const chunk = new Uint8Array(8)
      chunk.set([86, 80, 56, 32])
      uint32(chunk, 4, vp8Length)
      await this.#sink.write(output)
      if (alphaPayload) {
        await this.#sink.write(alphaPayload)
        if (alphaPadding) await this.#sink.write(Uint8Array.of(0))
      }
      await this.#sink.write(chunk)
      await this.#sink.write(vp8.frameTag)
      await this.#sink.write(vp8.firstPartition)
      for (const page of vp8.pages) await this.#sink.write(page)
      await this.#sink.write(vp8.tokenPartition)
      if (vp8Padding) await this.#sink.write(Uint8Array.of(0))
      return
    }
    output.set([86, 80, 56, 32], offset)
    uint32(output, offset + 4, vp8Length)
    const frameStart = offset + 8
    output.set(vp8.frameTag, frameStart)
    output.set(vp8.firstPartition, frameStart + 10)
    output.set(vp8.tokenPartition, frameStart + 10 + vp8.firstPartition.length)
    offset += 8 + vp8Length + vp8Padding
    if (exif) {
      output.set([69, 88, 73, 70], offset)
      uint32(output, offset + 4, exif.byteLength)
      output.set(exif, offset + 8)
      offset += exifBytes
    }
    if (xmp) {
      output.set([88, 77, 80, 32], offset)
      uint32(output, offset + 4, xmp.byteLength)
      output.set(xmp, offset + 8)
    }
    await this.#sink.write(output)
  }

  async abort(): Promise<void> {
    this.#finished = true
  }
}
