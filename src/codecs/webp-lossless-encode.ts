import type { EncodeRequest, ImageEncoder } from '../codec.ts'
import { ImageError, invalidInput } from '../errors.ts'
import { iccColorSpace } from '../metadata.ts'
import type { PixelBlock, PixelFormat } from '../pixel.ts'
import type { ImageSink } from '../sink.ts'
import type { WebpKernel } from './webp-acceleration.ts'
import { vp8lDistanceMap } from './webp-lossless.ts'

interface BitOutput {
  writeBits(value: number, length: number): void
}

class BitCounter implements BitOutput {
  #bits = 0

  get bits(): number {
    return this.#bits
  }

  writeBits(_value: number, length: number): void {
    this.#bits += length
  }
}

class StreamFull extends ImageError {
  constructor() {
    super('LIMIT_EXCEEDED', 'VP8L stream exceeds its reserved capacity', {
      details: { stage: 'encode', limit: 'maxManagedBytes', unit: 'bytes', bytesWritten: 0 },
    })
  }
}

class BitWriter implements BitOutput {
  #bytes: Uint8Array
  readonly #fixed: boolean

  constructor(capacity = 0) {
    this.#fixed = capacity > 0
    this.#bytes = new Uint8Array(capacity || 4096)
  }
  #length = 0
  #current = 0
  #bitCount = 0

  writeBits(value: number, length: number): void {
    let remaining = length
    let bits = value
    while (remaining > 0) {
      const count = Math.min(8 - this.#bitCount, remaining)
      this.#current |= (bits & ((1 << count) - 1)) << this.#bitCount
      this.#bitCount += count
      remaining -= count
      bits >>>= count
      if (this.#bitCount === 8) {
        this.#append(this.#current)
        this.#current = 0
        this.#bitCount = 0
      }
    }
  }

  finish(): Uint8Array {
    if (this.#bitCount > 0) this.#append(this.#current)
    this.#current = 0
    this.#bitCount = 0
    return this.#fixed ? this.#bytes.subarray(0, this.#length) : this.#bytes.slice(0, this.#length)
  }

  #append(value: number): void {
    if (this.#length === this.#bytes.length) {
      if (this.#fixed) throw new StreamFull()
      const grown = new Uint8Array(this.#bytes.length * 2)
      grown.set(this.#bytes)
      this.#bytes = grown
    }
    this.#bytes[this.#length] = value
    this.#length += 1
  }
}

interface HuffmanNode {
  readonly left?: HuffmanNode
  readonly minimumSymbol: number
  readonly right?: HuffmanNode
  readonly symbol?: number
  readonly weight: number
}

interface HuffmanTable {
  readonly codes: Uint16Array
  readonly lengths: Uint8Array
  readonly singleSymbol?: number
}

const reverseBits = (value: number, length: number): number => {
  let reversed = 0
  for (let bit = 0; bit < length; bit += 1) {
    reversed = (reversed << 1) | ((value >>> bit) & 1)
  }
  return reversed
}

const limitHuffmanLengths = (
  lengths: Uint8Array,
  frequencies: Uint32Array,
  maximumBits: number,
): Uint8Array => {
  // Each code of length n occupies 2^(maximumBits - n) slots. Clipping
  // longer codes to one slot each makes the tree too large.
  const counts = new Uint16Array(maximumBits + 1)
  const symbols = new Uint16Array(lengths.length)
  let used = 0
  let excess = -(1 << maximumBits)
  for (let symbol = 0; symbol < lengths.length; symbol += 1) {
    const bits = Math.min(lengths[symbol] ?? 0, maximumBits)
    if (bits === 0) continue
    symbols[used++] = symbol
    counts[bits] = (counts[bits] ?? 0) + 1
    excess += 1 << (maximumBits - bits)
  }

  // Split one shorter leaf and remove one deepest leaf. This frees one
  // slot while preserving the number of symbols.
  while (excess > 0) {
    let bits = maximumBits - 1
    while (bits > 0 && !counts[bits]) bits -= 1
    if (bits === 0) throw invalidInput('WebP Huffman tree is too large')
    counts[bits] = (counts[bits] ?? 0) - 1
    counts[bits + 1] = (counts[bits + 1] ?? 0) + 2
    counts[maximumBits] = (counts[maximumBits] ?? 0) - 1
    excess -= 1
  }

  const active = symbols.subarray(0, used)
  active.sort((a, b) => (frequencies[b] ?? 0) - (frequencies[a] ?? 0))
  let bits = 1
  for (const symbol of active) {
    while (bits < maximumBits && !counts[bits]) bits += 1
    lengths[symbol] = bits
    counts[bits] = (counts[bits] ?? 0) - 1
  }
  return lengths
}

const buildHuffmanLengths = (frequencies: Uint32Array, maximumBits = 15): Uint8Array => {
  const active: HuffmanNode[] = []
  for (let symbol = 0; symbol < frequencies.length; symbol += 1) {
    const weight = frequencies[symbol] ?? 0
    if (weight !== 0) active.push({ weight, symbol, minimumSymbol: symbol })
  }
  if (active.length === 0)
    return Uint8Array.from({ length: frequencies.length }, (_, i) => (i === 0 ? 1 : 0))
  if (active.length === 1) {
    const lengths = new Uint8Array(frequencies.length)
    const symbol = active[0]?.symbol
    if (symbol === undefined) throw invalidInput('WebP Huffman symbol is missing')
    lengths[symbol] = 1
    return lengths
  }

  // Sort the leaves once. Each merged pair is at least as heavy as
  // the previous pair. Equal sums require four equally heavy children,
  // so their minimum symbols also stay in order.
  const order = (a: HuffmanNode, b: HuffmanNode) =>
    a.weight - b.weight || a.minimumSymbol - b.minimumSymbol
  active.sort(order)
  const leaves = active.length
  let leaf = 0
  let parent = leaves
  const take = () => {
    const a = leaf < leaves ? active[leaf] : undefined
    const b = active[parent]
    return a && (!b || order(a, b) < 0) ? active[leaf++] : active[parent++]
  }
  for (let i = 1; i < leaves; i++) {
    const left = take()
    const right = take()
    if (!left || !right) throw invalidInput('WebP Huffman tree is incomplete')
    active.push({
      weight: left.weight + right.weight,
      minimumSymbol: Math.min(left.minimumSymbol, right.minimumSymbol),
      left,
      right,
    })
  }

  const lengths = new Uint8Array(frequencies.length)
  const stack: Array<{ readonly depth: number; readonly node: HuffmanNode }> = []
  const root = active[active.length - 1]
  if (!root) throw invalidInput('WebP Huffman root is missing')
  stack.push({ node: root, depth: 0 })
  let maximumLength = 0
  while (stack.length > 0) {
    const entry = stack.pop()
    if (!entry) continue
    if (entry.node.symbol !== undefined) {
      const length = Math.max(1, entry.depth)
      lengths[entry.node.symbol] = length
      maximumLength = Math.max(maximumLength, length)
      continue
    }
    if (entry.node.right) stack.push({ node: entry.node.right, depth: entry.depth + 1 })
    if (entry.node.left) stack.push({ node: entry.node.left, depth: entry.depth + 1 })
  }
  if (maximumLength <= maximumBits) return lengths

  return limitHuffmanLengths(lengths, frequencies, maximumBits)
}

const buildHuffmanTable = (frequencies: Uint32Array, maximumBits = 15): HuffmanTable => {
  const lengths = buildHuffmanLengths(frequencies, maximumBits)
  const counts = new Uint16Array(16)
  for (const length of lengths) {
    if (length > 15) throw invalidInput('WebP Huffman code length exceeds 15 bits')
    if (length !== 0) counts[length] = (counts[length] ?? 0) + 1
  }
  const nextCode = new Uint16Array(16)
  let code = 0
  for (let length = 1; length <= 15; length += 1) {
    code = (code + (counts[length - 1] ?? 0)) << 1
    nextCode[length] = code
  }
  const codes = new Uint16Array(lengths.length)
  for (let symbol = 0; symbol < lengths.length; symbol += 1) {
    const length = lengths[symbol] ?? 0
    if (length === 0) continue
    const canonical = nextCode[length] ?? 0
    nextCode[length] = canonical + 1
    codes[symbol] = reverseBits(canonical, length)
  }
  let singleSymbol: number | undefined
  let symbolCount = 0
  for (let symbol = 0; symbol < lengths.length; symbol += 1) {
    if ((lengths[symbol] ?? 0) === 0) continue
    singleSymbol = symbol
    symbolCount += 1
  }
  return symbolCount === 1 && singleSymbol !== undefined
    ? { lengths, codes, singleSymbol }
    : { lengths, codes }
}

const codeLengthOrder = Uint8Array.of(
  17,
  18,
  0,
  1,
  2,
  3,
  4,
  5,
  16,
  6,
  7,
  8,
  9,
  10,
  11,
  12,
  13,
  14,
  15,
)

interface CodeLengthToken {
  readonly symbol: number
  readonly extra: number
  readonly extraBits: number
}

const codeLengthTokens = (lengths: Uint8Array): readonly CodeLengthToken[] => {
  const tokens: CodeLengthToken[] = []
  let index = 0
  let previous = 8
  while (index < lengths.length) {
    const length = lengths[index] ?? 0
    let run = 1
    while (index + run < lengths.length && (lengths[index + run] ?? 0) === length) run += 1
    index += run
    if (length === 0) {
      while (run >= 11) {
        const count = Math.min(run, 138)
        tokens.push({ symbol: 18, extra: count - 11, extraBits: 7 })
        run -= count
      }
      if (run >= 3) {
        const count = Math.min(run, 10)
        tokens.push({ symbol: 17, extra: count - 3, extraBits: 3 })
        run -= count
      }
      while (run > 0) {
        tokens.push({ symbol: 0, extra: 0, extraBits: 0 })
        run -= 1
      }
      continue
    }

    tokens.push({ symbol: length, extra: 0, extraBits: 0 })
    previous = length
    run -= 1
    while (run >= 3) {
      const count = Math.min(run, 6)
      tokens.push({ symbol: 16, extra: count - 3, extraBits: 2 })
      run -= count
    }
    while (run > 0) {
      tokens.push({ symbol: previous, extra: 0, extraBits: 0 })
      run -= 1
    }
  }
  return tokens
}

const writeHuffmanTree = (writer: BitOutput, table: HuffmanTable): void => {
  let symbolCount = 0
  let first = 0
  let last = 0
  for (let symbol = 0; symbol < table.lengths.length; symbol += 1) {
    if ((table.lengths[symbol] ?? 0) === 0) continue
    symbolCount += 1
    if (symbolCount === 1) first = symbol
    last = symbol
  }
  if ((symbolCount === 1 || symbolCount === 2) && last <= 255) {
    writer.writeBits(1, 1)
    writer.writeBits(symbolCount - 1, 1)
    const useEightBits = first > 1
    writer.writeBits(useEightBits ? 1 : 0, 1)
    writer.writeBits(first, useEightBits ? 8 : 1)
    if (symbolCount === 2) writer.writeBits(last, 8)
    return
  }

  const tokens = codeLengthTokens(table.lengths)
  const frequencies = new Uint32Array(19)
  for (const token of tokens) {
    frequencies[token.symbol] = (frequencies[token.symbol] ?? 0) + 1
  }
  const codeLengthTable = buildHuffmanTable(frequencies, 7)
  let codeLengthCount = 4
  for (let index = codeLengthOrder.length - 1; index >= 4; index -= 1) {
    if ((codeLengthTable.lengths[codeLengthOrder[index] ?? 0] ?? 0) !== 0) {
      codeLengthCount = index + 1
      break
    }
  }

  writer.writeBits(0, 1)
  writer.writeBits(codeLengthCount - 4, 4)
  for (let index = 0; index < codeLengthCount; index += 1) {
    writer.writeBits(codeLengthTable.lengths[codeLengthOrder[index] ?? 0] ?? 0, 3)
  }
  writer.writeBits(0, 1)
  for (const token of tokens) {
    writeHuffmanSymbol(writer, codeLengthTable, token.symbol)
    writer.writeBits(token.extra, token.extraBits)
  }
}

const writeHuffmanSymbol = (writer: BitOutput, table: HuffmanTable, symbol: number): void => {
  if (table.singleSymbol !== undefined) {
    if (symbol !== table.singleSymbol) throw invalidInput(`WebP Huffman symbol ${symbol} is absent`)
    return
  }
  const length = table.lengths[symbol] ?? 0
  if (length === 0) {
    throw invalidInput(`WebP Huffman symbol ${symbol} is absent`)
  }
  writer.writeBits(table.codes[symbol] ?? 0, length)
}

interface PrefixCode {
  readonly extra: number
  readonly extraBits: number
  readonly prefix: number
}

const prefixCode = (value: number, maximumPrefix: number): PrefixCode => {
  if (value < 1) throw invalidInput('WebP prefix value must be positive')
  const n = value - 1
  if (n < 4) return { prefix: n, extra: 0, extraBits: 0 }
  // Each subsequent pair of prefixes doubles the range. The leading
  // two bits select the prefix and the remaining bits are written raw.
  const extraBits = 30 - Math.clz32(n)
  const prefix = 2 * (extraBits + 1) + ((n >>> extraBits) & 1)
  if (prefix > maximumPrefix) throw invalidInput(`WebP prefix value ${value} exceeds its alphabet`)
  return { prefix, extraBits, extra: n & ((1 << extraBits) - 1) }
}

const channel = (color: number, shift: number): number => (color >>> shift) & 255
const pack = (alpha: number, red: number, green: number, blue: number): number =>
  (((alpha & 255) << 24) | ((red & 255) << 16) | ((green & 255) << 8) | (blue & 255)) >>> 0

const pixelResidual = (color: number, predicted: number): number => {
  const alpha = (channel(color, 24) - channel(predicted, 24)) & 255
  const green = (channel(color, 8) - channel(predicted, 8)) & 255
  const red = (channel(color, 16) - channel(predicted, 16)) & 255
  const blue = (channel(color, 0) - channel(predicted, 0)) & 255
  return pack(alpha, red, green, blue)
}

const subtractGreen = (color: number): number => {
  const green = channel(color, 8)
  return pack(channel(color, 24), channel(color, 16) - green, green, channel(color, 0) - green)
}

const clampByte = (value: number): number => (value < 0 ? 0 : value > 255 ? 255 : value)

// Average each byte separately. Drop its low bit before shifting to
// prevent carry between adjacent channels.
const averageColors = (first: number, second: number): number =>
  ((first & second) + (((first ^ second) & 0xfefefefe) >>> 1)) >>> 0

const selectColor = (left: number, top: number, topLeft: number): number => {
  const blueEstimate = channel(left, 0) + channel(top, 0) - channel(topLeft, 0)
  const greenEstimate = channel(left, 8) + channel(top, 8) - channel(topLeft, 8)
  const redEstimate = channel(left, 16) + channel(top, 16) - channel(topLeft, 16)
  const alphaEstimate = channel(left, 24) + channel(top, 24) - channel(topLeft, 24)
  const leftDistance =
    Math.abs(blueEstimate - channel(left, 0)) +
    Math.abs(greenEstimate - channel(left, 8)) +
    Math.abs(redEstimate - channel(left, 16)) +
    Math.abs(alphaEstimate - channel(left, 24))
  const topDistance =
    Math.abs(blueEstimate - channel(top, 0)) +
    Math.abs(greenEstimate - channel(top, 8)) +
    Math.abs(redEstimate - channel(top, 16)) +
    Math.abs(alphaEstimate - channel(top, 24))
  return leftDistance < topDistance ? left : top
}

const predictedColor = (
  mode: number,
  left: number,
  top: number,
  topLeft: number,
  topRight: number,
): number => {
  if (mode === 0) return 0xff000000
  if (mode === 1) return left
  if (mode === 2) return top
  if (mode === 3) return topRight
  if (mode === 4) return topLeft
  if (mode === 5) return averageColors(averageColors(left, topRight), top)
  if (mode === 6) return averageColors(left, topLeft)
  if (mode === 7) return averageColors(left, top)
  if (mode === 8) return averageColors(topLeft, top)
  if (mode === 9) return averageColors(top, topRight)
  if (mode === 10) return averageColors(averageColors(left, topLeft), averageColors(top, topRight))
  if (mode === 11) return selectColor(left, top, topLeft)
  if (mode === 12) {
    return pack(
      clampByte(channel(left, 24) + channel(top, 24) - channel(topLeft, 24)),
      clampByte(channel(left, 16) + channel(top, 16) - channel(topLeft, 16)),
      clampByte(channel(left, 8) + channel(top, 8) - channel(topLeft, 8)),
      clampByte(channel(left, 0) + channel(top, 0) - channel(topLeft, 0)),
    )
  }
  if (mode === 13) {
    const base = averageColors(left, top)
    return pack(
      clampByte(channel(base, 24) + Math.trunc((channel(base, 24) - channel(topLeft, 24)) / 2)),
      clampByte(channel(base, 16) + Math.trunc((channel(base, 16) - channel(topLeft, 16)) / 2)),
      clampByte(channel(base, 8) + Math.trunc((channel(base, 8) - channel(topLeft, 8)) / 2)),
      clampByte(channel(base, 0) + Math.trunc((channel(base, 0) - channel(topLeft, 0)) / 2)),
    )
  }
  throw invalidInput('WebP predictor mode is invalid')
}

// The magnitude of a signed byte is its distance from zero modulo 256.
const residualCost = (residual: number): number =>
  Math.abs((residual << 24) >> 24) +
  Math.abs((residual << 16) >> 24) +
  Math.abs((residual << 8) >> 24) +
  Math.abs(residual >> 24)

const predictorSizeBits = 4
const predictorBlockSize = 1 << predictorSizeBits

// Bit width of each signed magnitude, with zero costing nothing.
const residualBits = (color: number): number =>
  128 -
  Math.clz32(Math.abs((color << 16) >> 24)) -
  Math.clz32(Math.abs((color << 8) >> 24)) -
  Math.clz32(Math.abs((color << 24) >> 24)) -
  Math.clz32(Math.abs(color >> 24))

const selectPredictorModes = (
  pixels: Uint32Array,
  width: number,
  height: number,
  local = false,
): { readonly modes: Uint32Array; readonly width: number } => {
  const modeWidth = Math.ceil(width / predictorBlockSize)
  const modeHeight = Math.ceil(height / predictorBlockSize)
  const modes = new Uint32Array(modeWidth * modeHeight)
  for (let blockY = 0; blockY < modeHeight; blockY += 1) {
    const startY = blockY * predictorBlockSize
    const endY = Math.min(height, startY + predictorBlockSize)
    for (let blockX = 0; blockX < modeWidth; blockX += 1) {
      const startX = blockX * predictorBlockSize
      const endX = Math.min(width, startX + predictorBlockSize)
      let bestMode = 0
      let bestCost = Number.POSITIVE_INFINITY
      for (let mode = 0; mode <= 13 && bestCost > 0; mode += 1) {
        // On detailed images score alternating pixels in adjacent rows.
        // Skip the constant and diagonal predictors in this search.
        if (
          local &&
          (mode === 0 || mode === 3 || mode === 4 || mode === 6 || mode === 8 || mode === 9)
        )
          continue
        let cost = 0
        for (let y = Math.max(1, startY); y < endY; y += 1) {
          for (let x = Math.max(1, startX) + (local ? y & 1 : 0); x < endX; x += local ? 2 : 1) {
            const position = y * width + x
            const predicted = predictedColor(
              mode,
              pixels[position - 1] ?? 0,
              pixels[position - width] ?? 0,
              pixels[position - width - 1] ?? 0,
              x === width - 1 ? (pixels[y * width] ?? 0) : (pixels[position - width + 1] ?? 0),
            )
            const residual = subtractGreen(pixelResidual(pixels[position] ?? 0, predicted))
            cost += local ? residualBits(residual) : residualCost(residual)
          }
          // Residual costs are nonnegative and ties favor the earlier mode.
          if (cost >= bestCost) break
        }
        if (cost < bestCost) {
          bestCost = cost
          bestMode = mode
        }
      }
      modes[blockY * modeWidth + blockX] = pack(0, 0, bestMode, 0)
    }
  }
  return { modes, width: modeWidth }
}

// Distinguish a soft fade from an empty border around opaque artwork.
const shadedAlpha = (pixels: Uint32Array): boolean => {
  const seen = new Uint8Array(256)
  let levels = 0
  for (let i = 0; i < pixels.length; i++) {
    const alpha = (pixels[i] ?? 0) >>> 24
    if (!seen[alpha]) {
      seen[alpha] = 1
      if (++levels === 64) return true
    }
  }
  return false
}

// Empty borders should not decide how an icon is predicted. These six
// predictors agree on flat neighborhoods, so only score the other pixels.
// Estimate the cost of repeated RGBA residuals with a small color histogram.
const edgeModes = (pixels: Uint32Array, width: number, height: number) => {
  const size = predictorBlockSize
  const stride = Math.ceil(width / size)
  const modes = new Uint32Array(stride * Math.ceil(height / size))
  const positions = new Uint32Array(size * size)
  const counts = new Uint16Array(1024)
  const used = new Uint16Array(positions.length)
  const savings = new Float32Array(positions.length + 1)
  for (let i = 2; i < savings.length; i++) savings[i] = i * Math.log2(i)
  let tile = 0
  for (let y = 0; y < height; y += size) {
    for (let x = 0; x < width; x += size) {
      let n = 0
      for (let row = Math.max(1, y); row < Math.min(y + size, height); row++) {
        for (let col = Math.max(1, x); col < Math.min(x + size, width); col++) {
          const i = row * width + col
          const v = pixels[i]
          if (
            v !== pixels[i - 1] ||
            v !== pixels[i - width] ||
            v !== pixels[i - width - 1] ||
            v !== pixels[i - width + 1]
          )
            positions[n++] = i
        }
      }
      let best = 1
      let least = Infinity
      for (let mode = 1; n && mode <= 12; mode++) {
        if (mode > 4 && mode < 11) continue
        let distinct = 0
        for (let j = 0; j < n; j++) {
          const i = positions[j] ?? 0
          const predicted = predictedColor(
            mode,
            pixels[i - 1] ?? 0,
            pixels[i - width] ?? 0,
            pixels[i - width - 1] ?? 0,
            pixels[i - width + 1] ?? 0,
          )
          const key = colorCacheIndex(subtractGreen(pixelResidual(pixels[i] ?? 0, predicted)), 10)
          const count = counts[key] ?? 0
          if (!count) used[distinct++] = key
          counts[key] = count + 1
        }
        // The n log n term is common to all modes. Charge for new symbols
        // and favor zeros that can extend a run through a flat region.
        let cost = distinct * 2 - (counts[0] ?? 0) * 0.5
        for (let j = 0; j < distinct; j++) {
          const key = used[j] ?? 0
          cost -= savings[counts[key] ?? 0] ?? 0
          counts[key] = 0
        }
        if (cost < least) {
          least = cost
          best = mode
        }
      }
      modes[tile++] = best << 8
    }
  }
  return { modes, width: stride }
}

const leftPredictorModes = (
  width: number,
  height: number,
): { readonly modes: Uint32Array; readonly width: number } => {
  const modeWidth = Math.ceil(width / predictorBlockSize)
  const modes = new Uint32Array(modeWidth * Math.ceil(height / predictorBlockSize))
  modes.fill(pack(0, 0, 1, 0))
  return { modes, width: modeWidth }
}

// Repeated tiles and gray ramps can also have few equal neighbors.
// Sample separated strips for both recurring triples and color variety.
const hasPhotoDetail = (pixels: Uint32Array): boolean => {
  const triples = new Uint8Array(16384)
  const chroma = new Uint8Array(1024)
  let sequences = 0
  let colors = 0
  let smooth = 0
  for (let strip = 0; strip < 128; strip++) {
    const start = Math.floor((strip * (pixels.length - 66)) / 128)
    for (let i = start; i < start + 64; i++) {
      const hash = matchHash(pixels, i, triples.length - 1)
      if (!triples[hash]) {
        triples[hash] = 1
        sequences++
      }
      const color = pixels[i] ?? 0
      if (Math.abs(channel(color, 8) - channel(pixels[i + 1] ?? 0, 8)) <= 2) smooth++
      const key = colorCacheIndex(subtractGreen(color) & 0xff00ff, 10)
      if (!chroma[key]) {
        chroma[key] = 1
        colors++
      }
    }
  }
  // Noise has few predictable neighbors. At the other extreme, when
  // seven in eight steps are smooth, repeated residuals can pay for a hash search.
  return sequences >= 3072 && colors >= 256 && smooth >= 320 && smooth < 7168
}

const neighborStats = (pixels: Uint32Array, width: number) => {
  let opaque = true
  let left = 0
  let above = 0
  for (let position = 0; position < pixels.length; position += 1) {
    const color = pixels[position] ?? 0
    if (color >>> 24 !== 255) opaque = false
    if (position % width !== 0 && pixels[position - 1] === color) left++
    if (position >= width && pixels[position - width] === color) above++
  }
  const horizontal = pixels.length - pixels.length / width
  const vertical = pixels.length - width
  const comparisons = horizontal + vertical
  // Check each direction separately. Repeated columns can hide in the mean.
  return {
    equal: comparisons ? (left + above) / comparisons : 1,
    varied: left * 3 < horizontal && above * 3 < vertical,
    flat: left * 3 >= horizontal && above * 3 >= vertical,
    opaque,
  }
}

const applyPredictorTransform = (
  pixels: Uint32Array,
  width: number,
  modes: Uint32Array,
  modeWidth: number,
  previousRow: Uint32Array,
  currentRow: Uint32Array,
  kernel?: WebpKernel,
): void => {
  const height = pixels.length / width
  for (let y = 0; y < height; y += 1) {
    const rowOffset = y * width
    currentRow.set(pixels.subarray(rowOffset, rowOffset + width))
    if (
      kernel?.vp8lForwardPredictor(
        currentRow,
        y === 0 ? undefined : previousRow,
        modes,
        (y >>> predictorSizeBits) * modeWidth,
        modeWidth,
        predictorSizeBits,
        y,
        pixels.subarray(rowOffset, rowOffset + width),
      )
    ) {
      previousRow.set(currentRow)
      continue
    }
    for (let x = 0; x < width; x += 1) {
      const position = y * width + x
      const color = currentRow[x] ?? 0
      let predicted: number
      if (position === 0) predicted = 0xff000000
      else if (y === 0) predicted = currentRow[x - 1] ?? 0
      else if (x === 0) predicted = previousRow[x] ?? 0
      else {
        const modePosition = (y >>> predictorSizeBits) * modeWidth + (x >>> predictorSizeBits)
        const mode = channel(modes[modePosition] ?? 0, 8)
        predicted = predictedColor(
          mode,
          currentRow[x - 1] ?? 0,
          previousRow[x] ?? 0,
          previousRow[x - 1] ?? 0,
          x === width - 1 ? (currentRow[0] ?? 0) : (previousRow[x + 1] ?? 0),
        )
      }
      pixels[position] = pixelResidual(color, predicted)
    }
    previousRow.set(currentRow)
  }
}

// Restore a prediction trial in raster order. At the right edge, the
// top-right neighbor is the first pixel of the current row.
const restorePrediction = (
  pixels: Uint32Array,
  width: number,
  modes: Uint32Array,
  modeWidth: number,
): void => {
  for (let i = 0; i < pixels.length; i++) {
    const x = i % width
    const y = Math.floor(i / width)
    let predicted: number
    if (!i) predicted = 0xff000000
    else if (!y) predicted = pixels[i - 1] ?? 0
    else if (!x) predicted = pixels[i - width] ?? 0
    else {
      const mode = channel(
        modes[(y >>> predictorSizeBits) * modeWidth + (x >>> predictorSizeBits)] ?? 0,
        8,
      )
      predicted = predictedColor(
        mode,
        pixels[i - 1] ?? 0,
        pixels[i - width] ?? 0,
        pixels[i - width - 1] ?? 0,
        pixels[i - width + 1] ?? 0,
      )
    }
    const p = pixels[i] ?? 0
    const g = channel(p, 8)
    pixels[i] = pack(
      (predicted >>> 24) + (p >>> 24),
      channel(predicted, 16) + channel(p, 16) + g,
      channel(predicted, 8) + g,
      channel(predicted, 0) + channel(p, 0) + g,
    )
  }
}

interface PrefixHistograms {
  readonly alpha: Uint32Array
  readonly blue: Uint32Array
  readonly distance: Uint32Array
  readonly green: Uint32Array
  readonly red: Uint32Array
}

interface PrefixTables {
  // Borrow the transformed pixels for groups that code cache hits literally.
  readonly literals?: Uint32Array
  readonly alpha: HuffmanTable
  readonly blue: HuffmanTable
  readonly distance: HuffmanTable
  readonly green: HuffmanTable
  readonly red: HuffmanTable
}
interface EntropyMap {
  readonly bits: number
  readonly groups: Uint8Array
  readonly image: Uint32Array
  readonly count: number
  readonly width: number
}

const createPrefixHistograms = (cacheSize: number): PrefixHistograms => ({
  green: new Uint32Array(280 + cacheSize),
  red: new Uint32Array(256),
  blue: new Uint32Array(256),
  alpha: new Uint32Array(256),
  distance: new Uint32Array(40),
})

// Group prediction tiles by the mean bit widths of the green and
// color difference channels. Large errors on a few edges should not
// make a smooth tile look like noise.
const createResidualMap = (
  pixels: Uint32Array,
  width: number,
  height: number,
  bits: number,
): EntropyMap | undefined => {
  const blockSize = 1 << bits
  const mapWidth = Math.ceil(width / blockSize)
  const mapHeight = Math.ceil(height / blockSize)
  if (mapWidth * mapHeight < 4) return undefined
  const green = new Float32Array(mapWidth * mapHeight)
  const chroma = new Float32Array(green.length)
  for (let blockY = 0; blockY < mapHeight; blockY++) {
    const startY = blockY * blockSize
    const endY = Math.min(height, startY + blockSize)
    for (let blockX = 0; blockX < mapWidth; blockX++) {
      const startX = blockX * blockSize
      const endX = Math.min(width, startX + blockSize)
      let g = 0
      let c = 0
      for (let y = startY; y < endY; y++) {
        for (let x = startX; x < endX; x++) {
          const color = pixels[y * width + x] ?? 0
          g += 32 - Math.clz32(Math.abs((color << 16) >> 24))
          c +=
            64 -
            Math.clz32(Math.abs((color << 8) >> 24)) -
            Math.clz32(Math.abs((color << 24) >> 24))
        }
      }
      const n = (endX - startX) * (endY - startY)
      green[blockY * mapWidth + blockX] = g / n
      chroma[blockY * mapWidth + blockX] = c / n
    }
  }
  const labels = new Uint8Array(green.length)
  const k = 8
  // Seed smooth, textured and noisy regions, with and without chroma.
  const xCenters = Float64Array.of(0, 1, 2, 3, 1, 2, 3, 4)
  const yCenters = Float64Array.of(0, 0, 0, 1, 2, 3, 5, 8)
  const sums = new Float64Array(k * 3)
  for (let pass = 0; pass < 4; pass++) {
    sums.fill(0)
    for (let i = 0; i < labels.length; i++) {
      const x = green[i] ?? 0
      const y = chroma[i] ?? 0
      let best = Infinity
      let label = 0
      for (let j = 0; j < k; j++) {
        const dx = x - (xCenters[j] ?? 0)
        const dy = y - (yCenters[j] ?? 0)
        const cost = dx * dx + dy * dy
        if (cost < best) {
          best = cost
          label = j
        }
      }
      labels[i] = label
      sums[label * 3] = (sums[label * 3] ?? 0) + x
      sums[label * 3 + 1] = (sums[label * 3 + 1] ?? 0) + y
      sums[label * 3 + 2] = (sums[label * 3 + 2] ?? 0) + 1
    }
    for (let j = 0; j < k; j++) {
      const n = sums[j * 3 + 2] ?? 0
      if (n) {
        xCenters[j] = (sums[j * 3] ?? 0) / n
        yCenters[j] = (sums[j * 3 + 1] ?? 0) / n
      }
    }
  }
  return labelTiles(labels, k, bits, mapWidth)
}

const labelTiles = (
  labels: Uint8Array,
  limit: number,
  bits: number,
  mapWidth: number,
): EntropyMap | undefined => {
  const remap = new Int8Array(limit).fill(-1)
  let count = 0
  for (let i = 0; i < labels.length; i++) {
    const label = labels[i] ?? 0
    if ((remap[label] ?? -1) < 0) remap[label] = count++
    labels[i] = remap[label] ?? 0
  }
  if (count < 2) return undefined
  const image = new Uint32Array(labels.length)
  for (let index = 0; index < labels.length; index += 1) {
    image[index] = pack(255, 0, labels[index] ?? 0, 0)
  }
  return { bits, groups: labels, image, count, width: mapWidth }
}

const createEntropyMap = (
  pixels: Uint32Array,
  width: number,
  height: number,
  bits: number,
): EntropyMap | undefined => {
  const blockSize = 1 << bits
  const mapWidth = Math.ceil(width / blockSize)
  const mapHeight = Math.ceil(height / blockSize)
  if (mapWidth * mapHeight < 4) return undefined
  const energies = new Float64Array(mapWidth * mapHeight)
  for (let blockY = 0; blockY < mapHeight; blockY += 1) {
    const startY = blockY * blockSize
    const endY = Math.min(height, startY + blockSize)
    for (let blockX = 0; blockX < mapWidth; blockX += 1) {
      const startX = blockX * blockSize
      const endX = Math.min(width, startX + blockSize)
      let energy = 0
      for (let y = startY; y < endY; y += 1) {
        for (let x = startX; x < endX; x += 1) {
          energy += residualCost(pixels[y * width + x] ?? 0)
        }
      }
      energies[blockY * mapWidth + blockX] = energy / ((endY - startY) * (endX - startX))
    }
  }
  const sorted = Array.from(energies).sort((left, right) => left - right)
  const first = sorted[Math.floor(sorted.length / 4)] ?? 0
  const second = sorted[Math.floor(sorted.length / 2)] ?? first
  const third = sorted[Math.floor((sorted.length * 3) / 4)] ?? second
  const labels = new Uint8Array(energies.length)
  for (let index = 0; index < labels.length; index++) {
    const energy = energies[index] ?? 0
    labels[index] = energy <= first ? 0 : energy <= second ? 1 : energy <= third ? 2 : 3
  }
  return labelTiles(labels, 4, bits, mapWidth)
}

const entropyGroup = (map: EntropyMap, position: number, imageWidth: number): number => {
  const x = position % imageWidth
  const y = Math.floor(position / imageWidth)
  return map.groups[(y >>> map.bits) * map.width + (x >>> map.bits)] ?? 0
}

const maximumMatchLength = 4096

const matchLength = (pixels: Uint32Array, position: number, distance: number): number => {
  if (position < distance) return 0
  const maximum = Math.min(maximumMatchLength, pixels.length - position)
  let length = 0
  while (
    length < maximum &&
    (pixels[position + length] ?? 0) === (pixels[position + length - distance] ?? 1)
  ) {
    length += 1
  }
  return length
}

const matchHash = (pixels: Uint32Array, position: number, mask: number): number => {
  const first = pixels[position] ?? 0
  const second = pixels[position + 1] ?? 0
  const third = pixels[position + 2] ?? 0
  return (
    ((Math.imul(first ^ (first >>> 16), 0x1e35a7bd) ^
      Math.imul(second ^ (second >>> 15), 0x9e3779b1) ^
      (mask === 65535 ? third : Math.imul(third, 0x846ca68b))) >>>
      16) &
    mask
  )
}

const colorCacheIndex = (color: number, bits: number): number =>
  Math.imul(0x1e35a7bd, color) >>> (32 - bits)

const updateColorCache = (
  cache: Uint32Array | undefined,
  bits: number,
  pixels: Uint32Array,
  position: number,
  length: number,
): void => {
  if (!cache) return
  const end = position + length
  for (let current = position; current < end; current += 1) {
    const color = pixels[current] ?? 0
    cache[colorCacheIndex(color, bits)] = color
  }
}

// Sixteen recent entries materially improve screenshot-sized output while keeping
// the table fixed at 4 MiB instead of scaling with the source pixel count.
const matchCandidateCount = (pixelCount: number): number => (pixelCount < 16_384 ? 1 : 16)

interface MatchTable {
  readonly indexed: boolean
  readonly rows: number
  readonly candidateCount: number
  readonly heads: Uint8Array
  readonly slots: Int32Array
}

type PaletteSearch = 'indexed' | 'dense'

type MatchSearch = PaletteSearch | 'edges' | 'runs' | 'local' | 'single' | 'full'

const createMatchTable = (
  pixelCount: number,
  deepSearch: boolean,
  rows = 0,
  search: MatchSearch = 'full',
): MatchTable => {
  // With at most three pixels, a copy of length two can only start
  // at distance one. The run check already covers it.
  if (search === 'local' || search === 'runs' || pixelCount <= 3)
    return {
      indexed: false,
      rows,
      candidateCount: 0,
      heads: new Uint8Array(),
      slots: new Int32Array(),
    }
  // Dithered regions have many distinct triples. Keep more history
  // there than on sparse frames and packed masks.
  if (search === 'indexed' || search === 'dense') {
    const dense = search === 'dense'
    const size = 1 << Math.min(dense ? 14 : 9, 32 - Math.clz32(pixelCount - 1))
    const candidateCount = dense ? 16 : 8
    return {
      indexed: true,
      rows,
      candidateCount,
      heads: new Uint8Array(size),
      slots: new Int32Array(size * candidateCount),
    }
  }
  if (rows) {
    const size = pixelCount < 16384 ? 2048 : 16384
    const candidateCount = search === 'single' ? 1 : rows > 2 ? 16 : 8
    return {
      indexed: false,
      rows,
      candidateCount,
      heads: new Uint8Array(size),
      slots: new Int32Array(size * candidateCount),
    }
  }
  const candidateCount = deepSearch ? matchCandidateCount(pixelCount) : 1
  return {
    indexed: false,
    rows,
    candidateCount,
    heads: new Uint8Array(1 << 16),
    slots: new Int32Array((1 << 16) * candidateCount),
  }
}

// Copies insert the same colors as literals in the same order. Simulating that
// cache over transformed pixels therefore gives parse-independent prices.
export const createMatchBudget = (
  pixels: Uint32Array,
  cacheBits: number,
  codes: ReadonlyMap<number, number>,
) => {
  const cacheSize = cacheBits ? 1 << cacheBits : 0
  const cache = cacheSize ? new Uint32Array(cacheSize) : undefined
  // Four 256-symbol channel histograms (B, G, R, A), followed by cache hits.
  const counts = new Uint32Array(1024 + cacheSize)
  let literals = 0
  for (let i = 0; i < pixels.length; i++) {
    const color = pixels[i] ?? 0
    if (cache) {
      const key = colorCacheIndex(color, cacheBits)
      if (cache[key] === color) {
        counts[1024 + key] = (counts[1024 + key] ?? 0) + 1
        continue
      }
      cache[key] = color
    }
    for (let shift = 0; shift < 32; shift += 8) {
      const symbol = shift * 32 + channel(color, shift)
      counts[symbol] = (counts[symbol] ?? 0) + 1
    }
    literals++
  }
  // Convert in place. Cache hits share green's alphabet. The other three
  // channels are coded only on misses. At 11 cache bits the arrays below
  // (12 KiB of prices, 8 KiB of cache, 2 KiB of ring) consume 22 KiB total.
  const prices = new Float32Array(counts.buffer)
  for (let i = 0; i < counts.length; i++) {
    const count = counts[i] ?? 0
    const total = (i >= 256 && i < 512) || i >= 1024 ? pixels.length : literals
    prices[i] = count ? Math.log2(total / count) : 0
  }
  cache?.fill(0)
  const ring = new Float32Array(512)
  let cursor = 0
  const prepare = (position: number) => {
    // A long match may jump past the priced prefix. Only cache updates
    // matter for the gap. No price is needed for the skipped pixels.
    if (cursor < position) {
      updateColorCache(cache, cacheBits, pixels, cursor, position - cursor)
      cursor = position
    }
    const end = Math.min(position + 256, pixels.length)
    for (; cursor < end; cursor++) {
      const color = pixels[cursor] ?? 0
      if (cache) {
        const key = colorCacheIndex(color, cacheBits)
        if (cache[key] === color) {
          ring[cursor & 511] = Math.max(1, prices[1024 + key] ?? 0)
          continue
        }
        cache[key] = color
      }
      ring[cursor & 511] = Math.max(
        1,
        (prices[channel(color, 0)] ?? 0) +
          (prices[256 + channel(color, 8)] ?? 0) +
          (prices[512 + channel(color, 16)] ?? 0) +
          (prices[768 + channel(color, 24)] ?? 0),
      )
    }
  }
  // Approximate reference costs in bits, using WebP's 2D distance codes.
  // The 11/5 overheads and 32-pixel cutoff are empirical. When replacing
  // a copy, charge only the difference and credit only the extra pixels.
  return (
    position: number,
    length: number,
    distance: number,
    newLength: number,
    newDistance: number,
    defer = false,
  ) => {
    // A copy starting one pixel later pays for the first literal. Compare
    // distances and price only the tail that the two copies do not share.
    if (defer) {
      if (length >= 32 || newLength >= 32 || newLength < 3) return newLength > length
      if (cursor < position + 32 && cursor < pixels.length) prepare(position)
      let cost =
        (ring[position & 511] ?? 0) +
        Math.clz32(codes.get(distance) ?? distance + 120) -
        Math.clz32(codes.get(newDistance) ?? newDistance + 120)
      for (let i = length; i <= newLength; i++) cost -= ring[(position + i) & 511] ?? 0
      for (let i = newLength + 1; i < length; i++) cost += ring[(position + i) & 511] ?? 0
      return cost < 0
    }
    if (newLength >= 32) return true
    if (cursor < position + 32 && cursor < pixels.length) prepare(position)
    let cost = 11 + 31 - Math.clz32(codes.get(newDistance) ?? newDistance + 120)
    if (length >= 2) cost -= 5 + 31 - Math.clz32(codes.get(distance) ?? distance + 120)
    for (let k = length >= 2 ? length : 0; k < newLength && cost > 0; k++)
      cost -= ring[(position + k) & 511] ?? 0
    return cost <= 0
  }
}

// Only green varies in ALPH. Price short copies directly from its histogram.
const alphaBudget = (
  pixels: Uint32Array,
  counts: Uint32Array,
  codes: ReadonlyMap<number, number>,
) => {
  const prices = new Float32Array(counts.buffer)
  for (let i = 0; i < 256; i++) prices[i] = Math.max(1, Math.log2(pixels.length / (counts[i] || 1)))
  return (
    position: number,
    length: number,
    distance: number,
    newLength: number,
    newDistance: number,
  ) => {
    if (newLength >= 32) return true
    let cost = 11 + 31 - Math.clz32(codes.get(newDistance) ?? newDistance + 120)
    if (length >= 2) cost -= 5 + 31 - Math.clz32(codes.get(distance) ?? distance + 120)
    for (let i = length >= 2 ? length : 0; i < newLength && cost > 0; i++)
      cost -= prices[channel(pixels[position + i] ?? 0, 8)] ?? 0
    return cost <= 0
  }
}
const bestMatch = (
  pixels: Uint32Array,
  position: number,
  width: number,
  matches: MatchTable,
  worthExtending: ReturnType<typeof createMatchBudget> | undefined,
): { readonly distance: number; readonly length: number } => {
  const candidateCount = matches.candidateCount
  let distance = 1
  let length = matchLength(pixels, position, distance)
  if (length === maximumMatchLength) return { length, distance }
  const previousRow = matchLength(pixels, position, width)
  if (previousRow > length) {
    distance = width
    length = previousRow
  }
  // A fade can repeat a few rows back or one pixel to either side.
  // The hash bucket alone fills up with the most recent flat run.
  for (let k = 0; k < matches.rows && length < maximumMatchLength; k++) {
    const d = k === 0 ? width - 1 : k === 1 ? width + 1 : k * width
    if (d <= 0 || d > position || pixels[position + length] !== pixels[position + length - d])
      continue
    const n = matchLength(pixels, position, d)
    if (n > length && n >= 3) {
      length = n
      distance = d
    }
  }
  if (candidateCount === 0) return { length, distance }
  // For flat runs, the transition at the end distinguishes otherwise
  // identical triples. Always verify the entire copy from its start.
  const key = matches.indexed
    ? position + Math.max(0, matchLength(pixels, position + 1, 1) - 1)
    : matches.rows === 2 && pixels.length >= 16384 && length >= 8
      ? position + length - 2
      : position
  const hash = matchHash(pixels, key, matches.heads.length - 1)
  const bucket = hash * candidateCount
  const head = matches.heads[hash] ?? 0
  let index = head === 0 ? candidateCount - 1 : head - 1
  for (let visited = 0; visited < candidateCount && length < maximumMatchLength; visited += 1) {
    const candidate = (matches.slots[bucket + index] ?? 0) - 1
    const candidateDistance = key - candidate
    // The bucket is newest first. A longer match must agree at the
    // first pixel beyond the current match, even for overlapping copies.
    if (candidate < 0 || candidateDistance > 1_048_456) break
    if (pixels[position + length] === pixels[position + length - candidateDistance]) {
      const candidateLength = matchLength(pixels, position, candidateDistance)
      // An indexed literal takes just one code. Require three pixels
      // for a copy, or three extra pixels to switch to a distant row.
      if (
        candidateLength > length &&
        candidateLength >= (matches.indexed ? 3 : 2) &&
        (!matches.indexed ||
          length < 3 ||
          candidateDistance <= 8 * width ||
          candidateLength >= length + 3) &&
        (!worthExtending ||
          worthExtending(position, length, distance, candidateLength, candidateDistance))
      ) {
        distance = candidateDistance
        length = candidateLength
      }
    }
    index = index === 0 ? candidateCount - 1 : index - 1
  }
  return { length, distance }
}

const createDistanceCodeMap = (width: number): ReadonlyMap<number, number> => {
  const codes = new Map<number, number>()
  for (let code = 1; code <= 120; code += 1) {
    const offset = (code - 1) * 2
    const x = vp8lDistanceMap[offset] ?? 0
    const y = vp8lDistanceMap[offset + 1] ?? 0
    const distance = Math.max(1, x + y * width)
    if (!codes.has(distance)) codes.set(distance, code)
  }
  return codes
}

const distanceCode = (distance: number, codes: ReadonlyMap<number, number>): PrefixCode =>
  prefixCode(codes.get(distance) ?? distance + 120, 39)

const updateMatches = (
  matches: MatchTable,
  pixels: Uint32Array,
  position: number,
  length: number,
): void => {
  const candidateCount = matches.candidateCount
  if (candidateCount === 0) return
  const end = position + length
  for (let current = position; current < end; current += 1) {
    if (
      matches.indexed &&
      pixels[current] === pixels[current + 1] &&
      pixels[current] === pixels[current + 2]
    )
      continue
    const hash = matchHash(pixels, current, matches.heads.length - 1)
    const head = matches.heads[hash] ?? 0
    // Zero denotes an unused slot in the fresh table.
    matches.slots[hash * candidateCount + head] = current + 1
    matches.heads[hash] = head + 1 === candidateCount ? 0 : head + 1
  }
}

const TOKEN_LITERAL = 0
const TOKEN_CACHE = 1
const TOKEN_MATCH = 2

// Length zero marks a cache hit, one a literal. Longer tokens store a copy distance.
interface Lz77Stream {
  readonly count: number
  readonly lengths: Uint16Array
  readonly values: Uint32Array
}

const addHistogramToken = (
  histograms: PrefixHistograms,
  kind: number,
  value: number,
  length: number,
  distance: number,
  distanceCodes: ReadonlyMap<number, number>,
): void => {
  if (kind === TOKEN_MATCH) {
    const lengthCode = prefixCode(length, 23)
    histograms.green[256 + lengthCode.prefix] = (histograms.green[256 + lengthCode.prefix] ?? 0) + 1
    const coded = distanceCode(distance, distanceCodes)
    histograms.distance[coded.prefix] = (histograms.distance[coded.prefix] ?? 0) + 1
    return
  }
  if (kind === TOKEN_CACHE) {
    histograms.green[280 + value] = (histograms.green[280 + value] ?? 0) + 1
    return
  }
  histograms.green[channel(value, 8)] = (histograms.green[channel(value, 8)] ?? 0) + 1
  histograms.red[channel(value, 16)] = (histograms.red[channel(value, 16)] ?? 0) + 1
  histograms.blue[channel(value, 0)] = (histograms.blue[channel(value, 0)] ?? 0) + 1
  histograms.alpha[channel(value, 24)] = (histograms.alpha[channel(value, 24)] ?? 0) + 1
}

const maximumTokenCount = (pixels: Uint32Array, minimum: number): number => {
  let count = 0
  for (let start = 0; start < pixels.length; ) {
    const color = pixels[start]
    let end = start + 1
    while (end < pixels.length && pixels[end] === color) end += 1
    // After the first pixel, a distance-one match always covers the rest
    // of the run up to the match length limit. Longer matches only save tokens.
    // A local search can leave up to three short literals at the tail.
    const length = end - start
    count += Math.min(length, minimum - 1 + Math.ceil((length - 1) / maximumMatchLength))
    start = end
  }
  return count
}

const collectLz77 = (
  pixels: Uint32Array,
  width: number,
  cacheBits: number,
  matches: MatchTable,
  effort = 0,
  alphaCounts?: Uint32Array,
  local = false,
): { readonly histograms: PrefixHistograms; readonly stream: Lz77Stream } => {
  const cacheSize = cacheBits === 0 ? 0 : 1 << cacheBits
  const histograms = createPrefixHistograms(cacheSize)
  const minimum = local ? 4 : matches.indexed ? 3 : 2
  const capacity = maximumTokenCount(pixels, minimum)
  const stream = {
    count: 0,
    lengths: new Uint16Array(capacity),
    values: new Uint32Array(capacity),
  }
  const cache = cacheBits === 0 ? undefined : new Uint32Array(cacheSize)
  const distanceCodes = createDistanceCodeMap(width)
  const priced = matches.indexed ? cacheBits !== 0 : !local && effort >= 4 && pixels.length >= 4096
  const budget = alphaCounts
    ? alphaBudget(pixels, alphaCounts, distanceCodes)
    : priced
      ? createMatchBudget(pixels, cacheBits, distanceCodes)
      : undefined
  let position = 0
  while (position < pixels.length) {
    const match = bestMatch(pixels, position, width, matches, budget)
    // Never defer inside a run. maximumTokenCount relies on the
    // distance-one match covering the remainder up to the length cap.
    let defer = false
    if (
      (effort === 6 || matches.rows > 0) &&
      (budget || matches.indexed) &&
      match.length >= minimum &&
      (matches.indexed || match.length <= 64) &&
      match.distance !== 1 &&
      pixels[position] !== pixels[position - 1]
    ) {
      const next = bestMatch(pixels, position + 1, width, matches, budget)
      defer =
        matches.indexed && budget
          ? budget(position, match.length, match.distance, next.length, next.distance, true)
          : next.length > match.length
    }
    if (match.length >= (matches.rows && match.distance !== 1 ? 3 : minimum) && !defer) {
      stream.values[stream.count] = match.distance
      stream.lengths[stream.count++] = match.length
      addHistogramToken(histograms, TOKEN_MATCH, 0, match.length, match.distance, distanceCodes)
      // Keep only the end of a run in mask buckets. A one-slot bucket
      // already overwrites all but the last three triples.
      if (
        match.distance === 1 &&
        (matches.candidateCount === 1 || matches.rows) &&
        match.length > 3
      ) {
        updateMatches(matches, pixels, position + match.length - 3, 3)
      } else updateMatches(matches, pixels, position, match.length)
      updateColorCache(cache, cacheBits, pixels, position, match.length)
      position += match.length
      continue
    }
    const color = pixels[position] ?? 0
    const cacheEntry = cache ? colorCacheIndex(color, cacheBits) : -1
    if (cache && (cache[cacheEntry] ?? 0) === color) {
      stream.values[stream.count] = cacheEntry
      stream.lengths[stream.count++] = 0
      addHistogramToken(histograms, TOKEN_CACHE, cacheEntry, 1, 0, distanceCodes)
      updateMatches(matches, pixels, position, 1)
      updateColorCache(cache, cacheBits, pixels, position, 1)
      position += 1
      continue
    }
    stream.values[stream.count] = color
    stream.lengths[stream.count++] = 1
    addHistogramToken(histograms, TOKEN_LITERAL, color, 1, 0, distanceCodes)
    updateMatches(matches, pixels, position, 1)
    updateColorCache(cache, cacheBits, pixels, position, 1)
    position += 1
  }
  return { histograms, stream }
}
const collectSpatialHistograms = (
  stream: Lz77Stream,
  width: number,
  cacheSize: number,
  map: EntropyMap,
  literals?: Uint32Array,
): readonly PrefixHistograms[] => {
  const groups = Array.from({ length: map.count }, () => createPrefixHistograms(cacheSize))
  const distanceCodes = createDistanceCodeMap(width)
  let position = 0
  for (let index = 0; index < stream.count; index += 1) {
    const length = stream.lengths[index] ?? 0
    const histograms = groups[entropyGroup(map, position, width)]
    const literal = length === 0 ? literals?.[position] : undefined
    position += length || 1
    if (!histograms) throw invalidInput('WebP entropy group is missing')
    addHistogramToken(
      histograms,
      length > 1
        ? TOKEN_MATCH
        : length === 1 || literal !== undefined
          ? TOKEN_LITERAL
          : TOKEN_CACHE,
      literal ?? stream.values[index] ?? 0,
      length,
      length > 1 ? (stream.values[index] ?? 0) : 0,
      distanceCodes,
    )
  }
  return groups
}

const buildPrefixTables = (histograms: PrefixHistograms): PrefixTables => ({
  green: buildHuffmanTable(histograms.green),
  red: buildHuffmanTable(histograms.red),
  blue: buildHuffmanTable(histograms.blue),
  alpha: buildHuffmanTable(histograms.alpha),
  distance: buildHuffmanTable(histograms.distance),
})

const huffmanDataBits = (frequencies: Uint32Array, table: HuffmanTable): number => {
  if (table.singleSymbol !== undefined) return 0
  let bits = 0
  for (let symbol = 0; symbol < frequencies.length; symbol += 1) {
    bits += (frequencies[symbol] ?? 0) * (table.lengths[symbol] ?? 0)
  }
  return bits
}

const prefixGroupBits = (histograms: PrefixHistograms, tables: PrefixTables): number => {
  const counter = new BitCounter()
  writeHuffmanTree(counter, tables.green)
  writeHuffmanTree(counter, tables.red)
  writeHuffmanTree(counter, tables.blue)
  writeHuffmanTree(counter, tables.alpha)
  writeHuffmanTree(counter, tables.distance)
  return (
    counter.bits +
    huffmanDataBits(histograms.green, tables.green) +
    huffmanDataBits(histograms.red, tables.red) +
    huffmanDataBits(histograms.blue, tables.blue) +
    huffmanDataBits(histograms.alpha, tables.alpha) +
    huffmanDataBits(histograms.distance, tables.distance)
  )
}
const writeStreamTokens = (
  writer: BitOutput,
  stream: Lz77Stream,
  width: number,
  tablesFor: (position: number) => PrefixTables,
): void => {
  const distanceCodes = createDistanceCodeMap(width)
  let position = 0
  for (let index = 0; index < stream.count; index += 1) {
    const length = stream.lengths[index] ?? 0
    const tables = tablesFor(position)
    position += length || 1

    if (length > 1) {
      const lengthCode = prefixCode(length, 23)
      writeHuffmanSymbol(writer, tables.green, 256 + lengthCode.prefix)
      writer.writeBits(lengthCode.extra, lengthCode.extraBits)
      const distance = distanceCode(stream.values[index] ?? 0, distanceCodes)
      writeHuffmanSymbol(writer, tables.distance, distance.prefix)
      writer.writeBits(distance.extra, distance.extraBits)
      continue
    }
    const literal = length === 0 ? tables.literals?.[position - 1] : undefined
    if (length === 0 && literal === undefined) {
      writeHuffmanSymbol(writer, tables.green, 280 + (stream.values[index] ?? 0))
      continue
    }
    const color = literal ?? stream.values[index] ?? 0
    writeHuffmanSymbol(writer, tables.green, channel(color, 8))
    writeHuffmanSymbol(writer, tables.red, channel(color, 16))
    writeHuffmanSymbol(writer, tables.blue, channel(color, 0))
    writeHuffmanSymbol(writer, tables.alpha, channel(color, 24))
  }
}

const singleSymbolTable = (alphabetSize: number, symbol: number): HuffmanTable => {
  const frequencies = new Uint32Array(alphabetSize)
  frequencies[symbol] = 1
  return buildHuffmanTable(frequencies)
}

const writePredictorImage = (writer: BitOutput, modes: Uint32Array, modeWidth: number): void => {
  writer.writeBits(0, 1)
  let singleMode = channel(modes[0] ?? 0, 8)
  for (let index = 1; index < modes.length; index += 1) {
    if (channel(modes[index] ?? 0, 8) !== singleMode) {
      singleMode = -1
      break
    }
  }
  if (singleMode >= 0) {
    writeHuffmanTree(writer, singleSymbolTable(280, singleMode))
    writeHuffmanTree(writer, singleSymbolTable(256, 0))
    writeHuffmanTree(writer, singleSymbolTable(256, 0))
    writeHuffmanTree(writer, singleSymbolTable(256, 0))
    writeHuffmanTree(writer, singleSymbolTable(40, 0))
    return
  }
  const matches = createMatchTable(modes.length, false)
  const collected = collectLz77(modes, modeWidth, 0, matches)
  const tables = buildPrefixTables(collected.histograms)
  writeHuffmanTree(writer, tables.green)
  writeHuffmanTree(writer, tables.red)
  writeHuffmanTree(writer, tables.blue)
  writeHuffmanTree(writer, tables.alpha)
  writeHuffmanTree(writer, tables.distance)
  writeStreamTokens(writer, collected.stream, modeWidth, () => tables)
}
const writeAuxiliaryImage = (writer: BitOutput, pixels: Uint32Array, width: number): void => {
  writer.writeBits(0, 1)
  const matches = createMatchTable(pixels.length, false)
  const collected = collectLz77(pixels, width, 0, matches)
  const tables = buildPrefixTables(collected.histograms)
  writeHuffmanTree(writer, tables.green)
  writeHuffmanTree(writer, tables.red)
  writeHuffmanTree(writer, tables.blue)
  writeHuffmanTree(writer, tables.alpha)
  writeHuffmanTree(writer, tables.distance)
  writeStreamTokens(writer, collected.stream, width, () => tables)
}

interface PaletteEncoding {
  readonly deltas: Uint32Array
  readonly height: number
  readonly palette: Uint32Array
  readonly pixels: Uint32Array
  readonly size: number
  readonly sourceWidth: number
  readonly width: number
  readonly widthBits: number
}

const createPaletteEncoding = (
  pixels: Uint32Array,
  width: number,
  height: number,
): PaletteEncoding | undefined => {
  const indices = new Map<number, number>()
  const palette: number[] = []
  let lastColor = -1
  for (let position = 0; position < pixels.length; position += 1) {
    const color = pixels[position] ?? 0
    if (color === lastColor) continue
    lastColor = color
    if (indices.has(color)) continue
    if (palette.length === 256) return undefined
    indices.set(color, palette.length)
    palette.push(color)
  }
  if (palette.length < 2) return undefined

  const widthBits = palette.length <= 2 ? 3 : palette.length <= 4 ? 2 : palette.length <= 16 ? 1 : 0
  const packedWidth = Math.ceil(width / 2 ** widthBits)
  lastColor = -1
  let lastIndex = 0
  for (let y = 0; y < height; y += 1) {
    const inputStart = y * width
    const outputStart = y * packedWidth
    for (let packedX = 0; packedX < packedWidth; packedX += 1) {
      let packedIndex = 0
      const count = 1 << widthBits
      const indexBits = 8 >> widthBits
      for (let index = 0; index < count; index += 1) {
        const x = packedX * count + index
        if (x >= width) break
        const color = pixels[inputStart + x] ?? 0
        if (color !== lastColor) {
          lastIndex = indices.get(color) ?? 0
          lastColor = color
        }
        packedIndex |= lastIndex << (index * indexBits)
      }
      pixels[outputStart + packedX] = pack(255, 0, packedIndex, 0)
    }
  }

  const deltas = new Uint32Array(palette.length)
  let previous = 0
  for (let index = 0; index < palette.length; index += 1) {
    const color = palette[index] ?? 0
    deltas[index] = pixelResidual(color, previous)
    previous = color
  }
  return {
    deltas,
    height,
    palette: Uint32Array.from(palette),
    pixels: pixels.subarray(0, packedWidth * height),
    size: palette.length,
    sourceWidth: width,
    width: packedWidth,
    widthBits,
  }
}

const restorePaletteEncoding = (pixels: Uint32Array, encoding: PaletteEncoding): void => {
  const indexBits = 8 >>> encoding.widthBits
  const mask = (1 << indexBits) - 1
  for (let y = encoding.height - 1; y >= 0; y -= 1) {
    for (let x = encoding.sourceWidth - 1; x >= 0; x -= 1) {
      const packed = encoding.pixels[y * encoding.width + (x >>> encoding.widthBits)] ?? 0
      const index =
        (channel(packed, 8) >>> ((x & ((1 << encoding.widthBits) - 1)) * indexBits)) & mask
      pixels[y * encoding.sourceWidth + x] = encoding.palette[index] ?? 0
    }
  }
}

const applySubtractGreen = (pixels: Uint32Array, kernel?: WebpKernel): void => {
  const batchPixels = 16_384
  for (let offset = 0; offset < pixels.length; offset += batchPixels) {
    const batch = pixels.subarray(offset, Math.min(pixels.length, offset + batchPixels))
    if (kernel?.vp8lForwardSubtractGreen(batch)) continue
    for (let index = 0; index < batch.length; index += 1) {
      batch[index] = subtractGreen(batch[index] ?? 0)
    }
  }
}

const signedByte = (value: number): number => (value < 128 ? value : value - 256)
const colorDelta = (transform: number, color: number): number =>
  (signedByte(transform) * signedByte(color)) >> 5

interface ColorTransformPlan {
  readonly elements: Uint32Array
  readonly width: number
}

const colorTransformSizeBits = 4
const colorTransformBlockSize = 1 << colorTransformSizeBits

const transformedColor = (color: number, element: number): number => {
  const green = channel(color, 8)
  const red = channel(color, 16)
  return pack(
    channel(color, 24),
    red - colorDelta(channel(element, 0), green),
    green,
    channel(color, 0) -
      colorDelta(channel(element, 8), green) -
      colorDelta(channel(element, 16), red),
  )
}

const selectColorTransform = (
  pixels: Uint32Array,
  width: number,
  height: number,
): ColorTransformPlan | undefined => {
  const transformWidth = Math.ceil(width / colorTransformBlockSize)
  const transformHeight = Math.ceil(height / colorTransformBlockSize)
  const elements = new Uint32Array(transformWidth * transformHeight)
  let transformedCost = 0
  let subtractGreenCost = 0
  for (let blockY = 0; blockY < transformHeight; blockY += 1) {
    const startY = blockY * colorTransformBlockSize
    const endY = Math.min(height, startY + colorTransformBlockSize)
    for (let blockX = 0; blockX < transformWidth; blockX += 1) {
      const startX = blockX * colorTransformBlockSize
      const endX = Math.min(width, startX + colorTransformBlockSize)
      let greenGreen = 0
      let redRed = 0
      let greenRed = 0
      let greenBlue = 0
      let redBlue = 0
      for (let y = startY; y < endY; y += 1) {
        for (let x = startX; x < endX; x += 1) {
          const color = pixels[y * width + x] ?? 0
          if (color === 0) continue
          const green = signedByte(channel(color, 8))
          const red = signedByte(channel(color, 16))
          const blue = signedByte(channel(color, 0))
          greenGreen += green * green
          redRed += red * red
          greenRed += green * red
          greenBlue += green * blue
          redBlue += red * blue
          subtractGreenCost += residualCost(subtractGreen(color))
        }
      }
      const greenToRed =
        greenGreen === 0
          ? 0
          : Math.max(-128, Math.min(127, Math.round((32 * greenRed) / greenGreen)))
      const determinant = greenGreen * redRed - greenRed * greenRed
      const greenToBlue =
        determinant === 0
          ? greenGreen === 0
            ? 0
            : Math.max(-128, Math.min(127, Math.round((32 * greenBlue) / greenGreen)))
          : Math.max(
              -128,
              Math.min(
                127,
                Math.round((32 * (greenBlue * redRed - redBlue * greenRed)) / determinant),
              ),
            )
      const redToBlue =
        determinant === 0
          ? 0
          : Math.max(
              -128,
              Math.min(
                127,
                Math.round((32 * (redBlue * greenGreen - greenBlue * greenRed)) / determinant),
              ),
            )
      const element = pack(255, redToBlue, greenToBlue, greenToRed)
      elements[blockY * transformWidth + blockX] = element
      for (let y = startY; y < endY; y += 1) {
        for (let x = startX; x < endX; x += 1) {
          const color = pixels[y * width + x] ?? 0
          if (color !== 0) transformedCost += residualCost(transformedColor(color, element))
        }
      }
    }
  }
  return transformedCost * 5 + elements.length * 60 < subtractGreenCost * 4
    ? { elements, width: transformWidth }
    : undefined
}

const applyColorTransform = (
  pixels: Uint32Array,
  width: number,
  plan: ColorTransformPlan,
  kernel?: WebpKernel,
): void => {
  const height = pixels.length / width
  for (let y = 0; y < height; y += 1) {
    const row = pixels.subarray(y * width, (y + 1) * width)
    if (
      kernel?.vp8lForwardColor(
        row,
        plan.elements,
        (y >>> colorTransformSizeBits) * plan.width,
        plan.width,
        colorTransformSizeBits,
      )
    ) {
      continue
    }
    for (let x = 0; x < width; x += 1) {
      const element =
        plan.elements[
          (y >>> colorTransformSizeBits) * plan.width + (x >>> colorTransformSizeBits)
        ] ?? 0
      row[x] = transformedColor(row[x] ?? 0, element)
    }
  }
}
const applyNearLossless = (pixels: Uint32Array, quality: number): void => {
  if (quality >= 100) return
  const shift = Math.min(5, Math.max(1, Math.ceil((100 - quality) / 20)))
  const step = 1 << shift
  const half = step >> 1
  const quantize = (value: number): number => Math.min(255, ((value + half) >>> shift) << shift)
  for (let index = 0; index < pixels.length; index += 1) {
    const color = pixels[index] ?? 0
    pixels[index] = pack(
      channel(color, 24),
      quantize(channel(color, 16)),
      quantize(channel(color, 8)),
      quantize(channel(color, 0)),
    )
  }
}

const chooseColorCacheBits = (pixels: Uint32Array, direct: boolean): number => {
  if (pixels.length < 4096) return 0
  const cache8 = new Uint32Array(256)
  const cache9 = new Uint32Array(512)
  const wideBits = direct && pixels.length >= 65536 ? 11 : 10
  const wideCache = new Uint32Array(1 << wideBits)
  let hits8 = 0
  let hits9 = 0
  let wideHits = 0
  for (let position = 0; position < pixels.length; position += 1) {
    const color = pixels[position] ?? 0
    const index8 = colorCacheIndex(color, 8)
    const index9 = colorCacheIndex(color, 9)
    const wideIndex = colorCacheIndex(color, wideBits)
    if ((cache8[index8] ?? 0) === color) hits8 += 1
    if ((cache9[index9] ?? 0) === color) hits9 += 1
    if ((wideCache[wideIndex] ?? 0) === color) wideHits += 1
    cache8[index8] = color
    cache9[index9] = color
    wideCache[wideIndex] = color
  }
  let bestBits = 0
  let bestScore = 0
  // On large artwork, long runs inflate every hit count. A large
  // cache earns its longer table by recovering collisions between colors.
  if (wideBits === 11 && hits8 * 2 > pixels.length && wideHits - hits8 > 1024 + pixels.length / 512)
    return 11
  const scores = [
    hits8 * 16 - 1024,
    hits9 * 15 - 2048,
    wideHits * (24 - wideBits) - (4 << wideBits),
  ]
  const bits = [8, 9, wideBits]
  for (let index = 0; index < 3; index += 1) {
    const score = scores[index] ?? 0
    if (score > bestScore) {
      bestScore = score
      bestBits = bits[index] ?? 0
    }
  }
  return bestBits
}

const writePrefixTrees = (writer: BitOutput, tables: PrefixTables): void => {
  writeHuffmanTree(writer, tables.green)
  writeHuffmanTree(writer, tables.red)
  writeHuffmanTree(writer, tables.blue)
  writeHuffmanTree(writer, tables.alpha)
  writeHuffmanTree(writer, tables.distance)
}

// On pages, long copies make a tile's pixel average misleading.
// Reassign each tile once using the prices of the symbols it emits.
// Only the current row of tile costs is live. Local copies have just
// two distances, and the residual alpha channel is constant.
const refineResidualMap = (
  map: EntropyMap,
  stream: Lz77Stream,
  width: number,
  histograms: readonly PrefixHistograms[],
): EntropyMap | undefined => {
  const groups = map.count
  const redStart = 280 + (1 << localCacheBits)
  const blueStart = redStart + 256
  const costs = new Float32Array(groups * (blueStart + 256))
  for (const [group, h] of histograms.entries()) {
    for (const [start, table] of [
      [0, h.green],
      [redStart, h.red],
      [blueStart, h.blue],
    ] as const) {
      const total = table.reduce((x, n) => x + n, 0)
      // A tile can introduce a symbol the group has never used.
      for (let i = 0; i < table.length; i++)
        costs[(start + i) * groups + group] = Math.log2((total + 1) / ((table[i] ?? 0) + 0.5))
    }
  }
  const sums = new Float32Array(map.width * groups)
  let index = 0
  let position = 0
  for (let row = 0; row * map.width < map.groups.length; row++) {
    sums.fill(0)
    const end = (row + 1) * (1 << map.bits) * width
    while (index < stream.count && position < end) {
      const base = ((position % width) >>> map.bits) * groups
      const v = stream.values[index] ?? 0
      const length = stream.lengths[index] ?? 0
      position += length || 1
      index++
      const green =
        (length === 0
          ? 280 + v
          : length > 1
            ? 256 + prefixCode(length, 23).prefix
            : channel(v, 8)) * groups
      const red = (redStart + channel(v, 16)) * groups
      const blue = (blueStart + channel(v, 0)) * groups
      for (let j = 0; j < groups; j++)
        sums[base + j] =
          (sums[base + j] ?? 0) +
          (costs[green + j] ?? 0) +
          (length === 1 ? (costs[red + j] ?? 0) + (costs[blue + j] ?? 0) : 0)
    }
    for (let x = 0; x < map.width; x++) {
      const base = x * groups
      let best = 0
      for (let j = 1; j < groups; j++)
        if ((sums[base + j] ?? 0) < (sums[base + best] ?? 0)) best = j
      map.groups[row * map.width + x] = best
    }
  }
  return labelTiles(map.groups, groups, map.bits, map.width)
}

const localCacheBits = 10

// A large dithered gradient can have thousands of colors but only a few
// in each region. Check for small steps and estimate color cache occupancy.
const gradientSearch = (pixels: Uint32Array): 'full' | 'runs' | undefined => {
  const seen = new Uint8Array(1 << localCacheBits)
  const samples = 8192
  let occupied = 0
  let changes = 0
  let jumps = 0
  for (let j = 0; j < samples; j++) {
    // Stagger the samples to avoid landing on the same tile boundary.
    const offset = (j * 0.618033989) % 1
    const i = Math.floor(((j + offset) * (pixels.length - 1)) / samples)
    const v = pixels[i] ?? 0
    const next = pixels[i + 1] ?? 0
    const key = colorCacheIndex(v, localCacheBits)
    if (!seen[key]) {
      seen[key] = 1
      occupied++
    }
    if (v === next) continue
    changes++
    if (Math.abs(channel(v, 8) - channel(next, 8)) > 5) jumps++
  }
  if (changes < samples / 8 || jumps > samples / 16) return
  return occupied > seen.length / 2 ? 'full' : 'runs'
}

// Match tiles by the overlap of their color distributions. Square roots
// keep the most frequent color from dominating the comparison. Use the
// cache index so the histogram includes alpha and has a fixed size.
const colorMap = (pixels: Uint32Array, width: number, indexed: boolean): EntropyMap | undefined => {
  // The palette index is already a compact key. Smaller tiles separate
  // regions with different sets of colors in a dithered image.
  const bits = indexed ? 5 : 6
  const side = 1 << bits
  const height = pixels.length / width
  const stride = Math.ceil(width / side)
  const labels = new Uint8Array(stride * Math.ceil(height / side))
  const limit = indexed ? 32 : 64
  const counts = new Uint16Array(indexed ? 256 : 1 << localCacheBits)
  const active = new Uint16Array(counts.length)
  const centers = new Float32Array(limit * counts.length)
  const scores = new Float32Array(limit)
  let used = 0
  // Visit distant tiles first so the first rows cannot fill all groups.
  const step = Math.ceil(labels.length / limit)
  for (let offset = 0; offset < step; offset++) {
    for (let tile = offset; tile < labels.length; tile += step) {
      const y = Math.floor(tile / stride) * side
      const x = (tile % stride) * side
      let n = 0
      let total = 0
      for (let row = y; row < Math.min(y + side, height); row++) {
        const end = row * width + Math.min(x + side, width)
        for (let i = row * width + x; i < end; i += 2) {
          const key = indexed
            ? channel(pixels[i] ?? 0, 8)
            : colorCacheIndex(pixels[i] ?? 0, localCacheBits)
          const count = counts[key] ?? 0
          if (!count) active[n++] = key
          counts[key] = count + 1
          total++
        }
      }
      scores.fill(0)
      for (let i = 0; i < n; i++) {
        const key = active[i] ?? 0
        const weight = Math.sqrt((counts[key] ?? 0) / total)
        for (let j = 0; j < used; j++)
          scores[j] = (scores[j] ?? 0) + (centers[key * limit + j] ?? 0) * weight
      }
      let best = 0
      for (let j = 1; j < used; j++) if ((scores[j] ?? 0) > (scores[best] ?? 0)) best = j
      if (used < limit && (scores[best] ?? 0) < (indexed ? 0.65 : 0.95)) {
        best = used++
        for (let i = 0; i < n; i++) {
          const key = active[i] ?? 0
          centers[key * limit + best] = Math.sqrt((counts[key] ?? 0) / total)
        }
      }
      for (let i = 0; i < n; i++) counts[active[i] ?? 0] = 0
      labels[tile] = best
    }
  }
  return labelTiles(labels, limit, bits, stride)
}

const writeMainImage = (
  writer: BitOutput,
  pixels: Uint32Array,
  width: number,
  deepSearch: boolean,
  effort: number,
  alphaCounts?: Uint32Array,
  rows = 0,
  search: MatchSearch = 'full',
  direct?: 'green' | 'colors',
): void => {
  const colors = direct === 'colors'
  const dense = search === 'dense'
  const local = search === 'local' && !alphaCounts
  const spatialBits = local ? 4 : !alphaCounts && effort >= 4 ? (effort === 6 ? 4 : 5) : undefined
  // Two entries let nearby repeats share codes across tiles without
  // splitting many literal counts between the palette and the cache.
  const cacheBits = dense
    ? 1
    : local || colors
      ? localCacheBits
      : deepSearch
        ? chooseColorCacheBits(pixels, direct === 'green')
        : 0
  writer.writeBits(cacheBits === 0 ? 0 : 1, 1)
  if (cacheBits !== 0) writer.writeBits(cacheBits, 4)
  // Sparse edges need very few distances. Using just left and above
  // gives the distance alphabet a two-symbol tree and needs no hash.
  const matches = createMatchTable(pixels.length, deepSearch, rows, search)
  const collected = collectLz77(
    pixels,
    width,
    cacheBits,
    matches,
    effort,
    alphaCounts,
    local || search === 'runs',
  )
  const histograms = collected.histograms
  const tables = buildPrefixTables(histograms)
  let map =
    colors || dense
      ? colorMap(pixels, width, dense)
      : spatialBits === undefined
        ? undefined
        : local
          ? createResidualMap(pixels, width, pixels.length / width, spatialBits)
          : createEntropyMap(pixels, width, pixels.length / width, spatialBits)
  const cacheSize = cacheBits === 0 ? 0 : 1 << cacheBits
  if (local && map && collected.stream.count * 4 < pixels.length * 3) {
    const initial = collectSpatialHistograms(collected.stream, width, cacheSize, map)
    map = refineResidualMap(map, collected.stream, width, initial)
  }
  const spatialHistograms = map
    ? collectSpatialHistograms(collected.stream, width, cacheSize, map)
    : undefined
  const spatialTables = spatialHistograms?.map(buildPrefixTables)
  let useSpatial = false
  if (map && spatialHistograms && spatialTables) {
    const metadataBits = new BitCounter()
    metadataBits.writeBits(map.bits - 2, 3)
    writeAuxiliaryImage(metadataBits, map.image, map.width)
    // The cache is updated even when a color is written literally.
    // Price both choices per group, including the five code trees.
    const uncached = local
      ? collectSpatialHistograms(collected.stream, width, cacheSize, map, pixels)
      : undefined
    let groupedBits = metadataBits.bits
    for (let index = 0; index < spatialTables.length; index += 1) {
      const groupHistograms = spatialHistograms[index]
      const groupTables = spatialTables[index]
      if (groupHistograms && groupTables) {
        let cost = prefixGroupBits(groupHistograms, groupTables)
        const alternate = uncached?.[index]
        if (alternate) {
          const codes = buildPrefixTables(alternate)
          const bits = prefixGroupBits(alternate, codes)
          if (bits < cost) {
            spatialTables[index] = { ...codes, literals: pixels }
            cost = bits
          }
        }
        groupedBits += cost
      }
    }
    useSpatial = groupedBits < prefixGroupBits(histograms, tables)
  }

  writer.writeBits(useSpatial ? 1 : 0, 1)
  if (useSpatial && map && spatialTables) {
    writer.writeBits(map.bits - 2, 3)
    writeAuxiliaryImage(writer, map.image, map.width)
    for (const groupTables of spatialTables) writePrefixTrees(writer, groupTables)
    writeStreamTokens(writer, collected.stream, width, (position) => {
      const group = spatialTables[entropyGroup(map, position, width)]
      if (!group) throw invalidInput('WebP entropy group is missing')
      return group
    })
  } else {
    writePrefixTrees(writer, tables)
    writeStreamTokens(writer, collected.stream, width, () => tables)
  }
}

const writeImageBits = (
  writer: BitOutput,
  pixels: Uint32Array,
  width: number,
  modes: Uint32Array,
  modeWidth: number,
  colorTransform: ColorTransformPlan | undefined,
  search: MatchSearch,
  effort: number,
): void => {
  writer.writeBits(1, 1)
  writer.writeBits(0, 2)
  writer.writeBits(predictorSizeBits - 2, 3)
  writePredictorImage(writer, modes, modeWidth)
  if (colorTransform) {
    writer.writeBits(1, 1)
    writer.writeBits(1, 2)
    writer.writeBits(colorTransformSizeBits - 2, 3)
    writeAuxiliaryImage(writer, colorTransform.elements, colorTransform.width)
  } else {
    writer.writeBits(1, 1)
    writer.writeBits(2, 2)
  }
  writer.writeBits(0, 1)
  writeMainImage(
    writer,
    pixels,
    width,
    search === 'full' || search === 'edges',
    effort,
    undefined,
    search === 'edges' ? 2 : 0,
    search,
  )
}

const encodeImageBits = (
  pixels: Uint32Array,
  width: number,
  modes: Uint32Array,
  modeWidth: number,
  colorTransform: ColorTransformPlan | undefined,
  search: MatchSearch,
  effort: number,
  capacity = 0,
): Uint8Array => {
  const writer = new BitWriter(capacity)
  writeImageBits(writer, pixels, width, modes, modeWidth, colorTransform, search, effort)
  return writer.finish()
}

const writePalette = (writer: BitOutput, deltas: Uint32Array): void => {
  writer.writeBits(1, 1)
  writer.writeBits(3, 2)
  writer.writeBits(deltas.length - 1, 8)
  writeAuxiliaryImage(writer, deltas, deltas.length)
}

// Compare index entropy with the four channel entropies after left
// prediction. Runs are cheap on both paths. Only sample transitions.
const paletteSearch = (
  { pixels, palette }: PaletteEncoding,
  kernel?: WebpKernel,
): PaletteSearch | undefined => {
  // Subtracting green commutes with a channel difference. Transform
  // each color once and keep the original palette for the bitstream.
  const colors = palette.slice()
  applySubtractGreen(colors, kernel)
  const counts = new Uint32Array(5 * 256)
  let transitions = 0
  const step = Math.ceil(pixels.length / sampleSize)
  for (let i = 1; i < pixels.length; i += step) {
    const index = channel(pixels[i] ?? 0, 8)
    const left = channel(pixels[i - 1] ?? 0, 8)
    if (index === left) continue
    transitions++
    counts[index] = (counts[index] ?? 0) + 1
    const residual = pixelResidual(colors[index] ?? 0, colors[left] ?? 0)
    for (let shift = 0; shift < 32; shift += 8) {
      const key = 256 + shift * 32 + channel(residual, shift)
      counts[key] = (counts[key] ?? 0) + 1
    }
  }
  let indices = 0
  let channels = 0
  for (let i = 0; i < counts.length; i++) {
    const n = counts[i] ?? 0
    if (!n) continue
    const bits = n * Math.log2(transitions / n)
    if (i < 256) indices += bits
    else channels += bits
  }
  // Leave room for other predictors. Only skip the full comparison
  // if the estimated saving also covers an uncompressed palette.
  if ((channels - indices) * step <= 32 * palette.length) return
  // Dithering spreads the transitions over most of the palette. Require
  // at least a bit per pixel too, so a sparse animation keeps its fast parse.
  if (indices > 0.75 * Math.log2(palette.length) * transitions && indices * step > pixels.length)
    return 'dense'
  // Once there are as many positions as possible triples, even noise
  // produces frequent short matches. Keep the costed parse for those.
  if (pixels.length < palette.length ** 3 && channels > 1.5 * indices) return 'indexed'
}

const encodeIndexed = (
  encoding: PaletteEncoding,
  capacity: number,
  search: PaletteSearch,
): Uint8Array => {
  const palette = encoding.palette.slice()
  // Nearby colors keep the channel differences in a small alphabet.
  let previous = 0xffffffff
  for (let i = 0; i < palette.length; i++) {
    let nearest = i
    let best = Infinity
    for (let j = i; j < palette.length; j++) {
      const color = palette[j] ?? 0
      const cost =
        Math.abs(channel(color, 0) - channel(previous, 0)) +
        Math.abs(channel(color, 8) - channel(previous, 8)) +
        Math.abs(channel(color, 16) - channel(previous, 16)) +
        Math.abs(channel(color, 24) - channel(previous, 24))
      if (cost < best) {
        nearest = j
        best = cost
      }
    }
    const color = palette[nearest] ?? 0
    palette[nearest] = palette[i] ?? 0
    palette[i] = color
    previous = color
  }
  // An index past the last entry decodes to transparent black. Omit
  // that entry only when indices still occupy one byte each.
  const count = previous === 0 && palette.length > 17 ? palette.length - 1 : palette.length
  const deltas = new Uint32Array(count)
  const indices = new Uint8Array(palette.length)
  for (let i = 0; i < palette.length; i++) {
    const color = palette[i] ?? 0
    if (i < count) deltas[i] = pixelResidual(color, palette[i - 1] ?? 0)
    indices[encoding.palette.indexOf(color)] = i
  }
  const pixels = encoding.pixels
  for (let i = 0; i < pixels.length; i++)
    pixels[i] = pack(255, 0, indices[channel(pixels[i] ?? 0, 8)] ?? 0, 0)
  const writer = new BitWriter(capacity)
  writePalette(writer, deltas)
  writer.writeBits(0, 1)
  writeMainImage(writer, pixels, encoding.width, false, 4, undefined, 2, search)
  return writer.finish()
}

const encodePaletteImageBits = (
  encoding: PaletteEncoding,
  deepSearch: boolean,
  effort: number,
  capacity = 0,
  search?: PaletteSearch,
): Uint8Array => {
  const writer = new BitWriter(capacity)
  writePalette(writer, encoding.deltas)
  writer.writeBits(0, 1)
  writeMainImage(
    writer,
    encoding.pixels,
    encoding.width,
    deepSearch,
    effort,
    undefined,
    search ? 2 : 0,
    search,
  )
  return writer.finish()
}

// Price strips from across the image with the actual match finder, cache
// and prefix codes. Stagger the offsets so a regular grid does not keep
// sampling the same column. Stay below the large match table cutoff.
const sampleSize = 12 * 1024
const sampleRatio = (pixels: Uint32Array, width: number, simple: boolean, size: number): number => {
  const span = Math.min(128, width)
  const sample = new Uint32Array(size)
  for (let i = 0; i < sample.length; i += span) {
    const offset = ((i / span) * 0.618033989) % 1
    const start = Math.floor(((i + span * offset) * (pixels.length - span)) / sample.length)
    const end = Math.min(sample.length, i + span)
    for (let j = i; j < end; j++) sample[j] = subtractGreen(pixels[start + j - i] ?? 0)
  }
  const direct = new BitCounter()
  writeMainImage(direct, sample, span, true, 4)
  // Left prediction commutes with subtract-green. Work backwards to
  // preserve the preceding pixel without another sample buffer.
  for (let i = sample.length - 1; i > 0; i--)
    sample[i] = pixelResidual(sample[i] ?? 0, sample[i - 1] ?? 0)
  const predicted = new BitCounter()
  writeMainImage(predicted, sample, span, !simple, 4)
  return direct.bits / predicted.bits
}

// Allow for gains from predictors that the left-only sample misses.
const directThreshold = 0.875
const preferDirect = (
  pixels: Uint32Array,
  width: number,
  simple: boolean,
  ratio: number,
): boolean => {
  // On detailed images the full predictor search can beat the left
  // predictor in the sample. Require a larger saving to skip it.
  if (!simple) return ratio < directThreshold
  if (ratio < 0.9) return true
  if (ratio >= 1) return false
  // A different spacing catches photos between strips on mixed pages.
  // Give each sample equal weight and leave a margin for sampling error.
  return (ratio + sampleRatio(pixels, width, true, 8192)) / 2 < 0.9375
}

const smaller = (best: Uint8Array | undefined, candidate: Uint8Array): Uint8Array =>
  best && best.length <= candidate.length ? best : candidate

// Encodes packed ARGB pixels as a VP8L image stream without the 5-byte VP8L
// header. The transforms run in place, so `pixels` is consumed.
const encodeImageStream = (
  pixels: Uint32Array,
  width: number,
  height: number,
  effort: number,
  nearLossless: number,
  kernel: WebpKernel | undefined,
  capacity = 0,
): Uint8Array => {
  applyNearLossless(pixels, nearLossless)
  if (effort >= 4 && nearLossless === 100 && pixels.length >= 16384) {
    const mask = encodeFlatColor(pixels, width, height, capacity)
    if (mask) return mask
  }
  const palette = effort >= 1 ? createPaletteEncoding(pixels, width, height) : undefined
  // Keep only the shortest completed stream and one trial writer. At
  // effort 6 include the default parse before trying lazy matches.
  const first = effort === 6 ? 4 : effort
  let alternative: Uint8Array | undefined
  if (palette) {
    if (effort >= 4 && !palette.widthBits && nearLossless === 100) {
      const search = paletteSearch(palette, kernel)
      if (search) return encodeIndexed(palette, capacity, search)
    }
    for (let pass = first; pass <= effort; pass += 2)
      alternative = smaller(
        alternative,
        encodePaletteImageBits(palette, effort >= 3, pass, capacity),
      )
    // Packed dithered pixels also gain from code groups for each tile.
    if (effort >= 4 && palette.widthBits)
      alternative = smaller(
        alternative,
        encodePaletteImageBits(palette, false, 4, capacity, 'dense'),
      )
    restorePaletteEncoding(pixels, palette)
  }
  const { equal, opaque, varied, flat } =
    effort >= 2 && nearLossless === 100
      ? neighborStats(pixels, width)
      : { equal: 0, opaque: false, varied: false, flat: false }
  const simpleEncoding = effort < 2 || equal >= 0.75
  // Hash chains seldom pay for detailed photos. Use the same parse
  // at maximum effort instead of trying both direct and lazy copies.
  const detailed = effort >= 4 && !palette && opaque && pixels.length > 10 * sampleSize
  const local = detailed && varied && hasPhotoDetail(pixels)
  // At these sizes pricing both samples can visit a third of the image.
  // Compare complete streams instead.
  const compare = effort === 6 || pixels.length <= 10 * sampleSize
  // Compare untransformed colors on large gradients. Keep ordinary
  // opaque photos on their existing prediction and match search.
  const search = effort >= 4 && nearLossless === 100 && !local
  const artwork = search && (!opaque || simpleEncoding) && !palette?.widthBits
  const large = pixels.length >= 1024 * 1024
  const gradient = artwork && !palette && large ? gradientSearch(pixels) : undefined
  if (gradient) {
    const writer = new BitWriter(capacity)
    writer.writeBits(0, 1)
    writeMainImage(writer, pixels, width, true, first, undefined, 0, gradient, 'colors')
    alternative = writer.finish()
  }
  // Reuse the sampled cost of direct colors relative to left prediction.
  // Near a tie, try both with diagonal matches. A gradient can change
  // direction within an icon even when most of the border is flat.
  const icon = artwork && !large && flat
  const sample =
    search && (!palette || icon) && !compare
      ? sampleRatio(pixels, width, simpleEncoding, sampleSize)
      : 1
  const direct =
    search &&
    !palette &&
    (effort === 6 || pixels.length >= 2 * sampleSize) &&
    (compare || preferDirect(pixels, width, simpleEncoding, sample))
  const shaded =
    search &&
    !opaque &&
    !palette &&
    simpleEncoding &&
    (effort === 6 || !compare) &&
    (gradient !== undefined || shadedAlpha(pixels))
  // Preserve the local parse on mixed pages. It can beat both
  // the diagonal search and the final left predictor.
  const mixed = detailed && !local && equal >= 0.2 && equal < 0.85
  const edgeTrial = icon && sample >= directThreshold && (!mixed || direct)
  const directTrial = icon && sample <= 1
  if (direct || directTrial) {
    applySubtractGreen(pixels, kernel)
    const writeDirect = (pass: number, edges: boolean) => {
      const writer = new BitWriter(capacity)
      writer.writeBits(1, 1)
      writer.writeBits(2, 2)
      writer.writeBits(0, 1)
      writeMainImage(
        writer,
        pixels,
        width,
        true,
        pass,
        undefined,
        edges ? 2 : 0,
        edges ? 'edges' : 'full',
        'green',
      )
      return writer.finish()
    }
    if (directTrial) alternative = smaller(alternative, writeDirect(first, true))
    if (direct) {
      for (let pass = first; pass <= effort; pass += 2)
        alternative = smaller(alternative, writeDirect(pass, false))
      if (!compare && !shaded && !edgeTrial && alternative) return alternative
    }
    // Restore the original in place for the second pass.
    for (let i = 0; i < pixels.length; i++) {
      const pixel = pixels[i] ?? 0
      const green = channel(pixel, 8)
      pixels[i] = pack(
        channel(pixel, 24),
        channel(pixel, 16) + green,
        green,
        channel(pixel, 0) + green,
      )
    }
  }
  const previousRow = new Uint32Array(width)
  const currentRow = new Uint32Array(width)
  // A page can mix smooth gradients and repeated text. Compare both
  // complete streams, restoring the trial in place for the hash search.
  const edges = shaded || edgeTrial
  if (edges || mixed) {
    const predictor = edges
      ? edgeModes(pixels, width, height)
      : selectPredictorModes(pixels, width, height, true)
    applyPredictorTransform(
      pixels,
      width,
      predictor.modes,
      predictor.width,
      previousRow,
      currentRow,
      kernel,
    )
    applySubtractGreen(pixels, kernel)
    alternative = smaller(
      alternative,
      encodeImageBits(
        pixels,
        width,
        predictor.modes,
        predictor.width,
        undefined,
        edges ? 'edges' : 'local',
        first,
        capacity,
      ),
    )
    // Keep the existing early exits when either of these streams
    // already replaced left prediction.
    if ((shaded || direct) && edges && !compare && !gradient) return alternative
    restorePrediction(pixels, width, predictor.modes, predictor.width)
  }
  const predictor = simpleEncoding
    ? leftPredictorModes(width, height)
    : selectPredictorModes(pixels, width, height, local)
  applyPredictorTransform(
    pixels,
    width,
    predictor.modes,
    predictor.width,
    previousRow,
    currentRow,
    kernel,
  )
  const colorTransform = effort >= 3 ? selectColorTransform(pixels, width, height) : undefined
  const deepSearch = effort >= 2 && !simpleEncoding
  if (colorTransform) applyColorTransform(pixels, width, colorTransform, kernel)
  else applySubtractGreen(pixels, kernel)
  const predicted = (pass: number) =>
    encodeImageBits(
      pixels,
      width,
      predictor.modes,
      predictor.width,
      colorTransform,
      local ? 'local' : deepSearch ? 'full' : 'single',
      pass,
      capacity,
    )
  if (local) return predicted(first)
  alternative = smaller(alternative, predicted(first))
  return effort === 6 ? smaller(alternative, predicted(6)) : alternative
}

// Sample changes along both axes before writing the plane. The ALPH
// filters use the first pixel above at the left edge and the pixel to
// the left in the first row. Mode 3 of VP8L can also follow a diagonal.
// Values 0 to 3 are ALPH filters. Higher values use VP8L prediction.
const topRightMask = 4
const selectMask = 5
const tiledMask = 6
const maskFilter = (
  alpha: Uint8Array | Uint32Array,
  width: number,
  steps?: Uint8Array,
): 0 | 1 | 2 | 3 | 4 | 5 | 6 => {
  const shift = steps ? 24 : 0
  let distinctSteps = 0
  let horizontal = 0
  let vertical = 0
  let smooth = 0
  let diagonal = 0
  let topLeft = 0
  let gradient = 0
  let minStep = 255
  let maxStep = 0
  let repeatedStep = 0
  let both = 0
  let samples = 0
  const step = Math.ceil(alpha.length / 4096)
  for (let i = width + 1; i < alpha.length; i += step) {
    if (i % width === 0) continue
    samples++
    const value = (alpha[i] ?? 0) >>> shift
    const delta = value - ((alpha[i - 1] ?? 0) >>> shift)
    const dx = Math.abs(delta)
    const dy = Math.abs(value - ((alpha[i - width] ?? 0) >>> shift))
    if (dx) {
      if (steps && !steps[delta & 255]) {
        steps[delta & 255] = 1
        distinctSteps++
      }
      if (!repeatedStep) repeatedStep = delta & 255
      else if (repeatedStep !== (delta & 255)) repeatedStep = -1
      topLeft += Number(value !== (alpha[i - width - 1] ?? 0) >>> shift)
      minStep = Math.min(minStep, dx)
      maxStep = Math.max(maxStep, dx)
      if (dy) {
        const corner = (alpha[i - width - 1] ?? 0) >>> shift
        const prediction = clampByte(
          ((alpha[i - 1] ?? 0) >>> shift) + ((alpha[i - width] ?? 0) >>> shift) - corner,
        )
        gradient += Number(Math.abs(value - prediction) < 32)
      }
    }
    horizontal += Number(dx !== 0)
    vertical += Number(dy !== 0)
    both += Number(dx !== 0 && dy !== 0)
    smooth += Number(dx > 0 && dx < 32)
    diagonal += Number(value !== (alpha[i - width + 1] ?? 0) >>> shift)
  }
  if (!horizontal || !vertical) return 1
  // A ramp can wrap at 256. Left prediction still gives just one
  // nonzero step within each row, even when it looks like a hard edge.
  if (alpha.length >= 16384 && repeatedStep > 0 && minStep !== maxStep) return 1
  if (!diagonal && horizontal < samples) return topRightMask
  if (!shift && horizontal < samples && !topLeft) return tiledMask
  if (!shift && horizontal * 5 < samples && both * 2 > horizontal) {
    if (alpha.length >= 16384 && smooth * 3 > horizontal * 2) return tiledMask
    if (gradient * 8 > both * 7) return 3
  }
  if (smooth * 8 < horizontal * 7)
    return smooth * 3 > horizontal * 2 && horizontal * 32 < samples ? 1 : 0
  if (both * 8 < Math.min(horizontal, vertical)) {
    if (horizontal * 16 < samples) return 1
    // A soft shadow can change direction at each corner. Select the
    // neighbor along its contour. A uniform ramp packs better vertically.
    return !shift && maxStep - minStep > 1 ? selectMask : 2
  }
  // On a curved fade, left prediction alone can leave a large alphabet.
  // A clamped gradient also accounts for how the step changes between rows.
  if (steps ? distinctSteps > 64 : horizontal * 5 < samples && both * 2 > horizontal) return 3
  return 1
}

// A constant RGB plane with a fading alpha can use a palette after
// prediction. A palette of the original colors hides the gradient.
const encodeFlatColor = (
  pixels: Uint32Array,
  width: number,
  height: number,
  capacity: number,
): Uint8Array | undefined => {
  const rgb = (pixels[0] ?? 0) & 0xffffff
  if (((pixels[1] ?? 0) & 0xffffff) !== rgb) return
  const seen = new Uint8Array(256)
  let levels = 0
  for (let i = 0; i < pixels.length; i++) {
    const color = pixels[i] ?? 0
    if ((color & 0xffffff) !== rgb) return
    const opacity = color >>> 24
    if (levels <= 16 && !seen[opacity]) {
      levels++
      seen[opacity] = 1
    }
  }
  // Small palettes already pack several pixels into one byte.
  if (levels <= 16) return
  const filter = maskFilter(pixels, width, seen.fill(0))
  if (filter === 2) return
  const writer = new BitWriter(capacity)
  if (filter === 0) {
    // For hard edges, keep long constant runs intact. A palette ordered
    // by opacity has one repeated delta, even for antialiased boundaries.
    const deltas = new Uint32Array(256).fill(1 << 24)
    deltas[0] = rgb
    writePalette(writer, deltas)
    const counts = new Uint32Array(256)
    for (let i = 0; i < pixels.length; i++) {
      const value = (pixels[i] ?? 0) >>> 24
      pixels[i] = value << 8
      counts[value] = (counts[value] ?? 0) + 1
    }
    writer.writeBits(0, 1)
    writeMainImage(writer, pixels, width, false, 4, counts, 0, 'local')
    return writer.finish()
  }
  const mode = filter === 4 ? 3 : filter === 3 ? 12 : 1
  writer.writeBits(1, 1)
  writer.writeBits(0, 2)
  writer.writeBits(predictorSizeBits - 2, 3)
  writePredictorImage(writer, Uint32Array.of(mode << 8), 1)
  // Work backwards to keep each neighbor available, including the
  // first pixel in the row at the right boundary of mode 3.
  for (let i = pixels.length - 1; i > 0; i--) {
    if (mode === 12 && i >= width && i % width !== 0) {
      const predicted = clampByte(
        ((pixels[i - 1] ?? 0) >>> 24) +
          ((pixels[i - width] ?? 0) >>> 24) -
          ((pixels[i - width - 1] ?? 0) >>> 24),
      )
      pixels[i] = ((pixels[i] ?? 0) - (predicted << 24)) & 0xff000000
      continue
    }
    const distance = i % width === 0 ? width : mode === 3 && i >= width ? width - 1 : 1
    pixels[i] = ((pixels[i] ?? 0) - (pixels[i - distance] ?? 0)) & 0xff000000
  }
  pixels[0] = ((pixels[0] ?? 0) - 0xff000000) >>> 0
  const palette = createPaletteEncoding(pixels, width, height)
  if (palette) {
    writePalette(writer, palette.deltas)
    pixels = palette.pixels
    width = palette.width
  }
  writer.writeBits(0, 1)
  // Gradient residuals repeat across adjacent rows. Keep the diagonal
  // checks but only the most recent match in each bucket.
  const rows = palette && palette.size <= 16 ? 32 : 2
  writeMainImage(writer, pixels, width, false, 4, undefined, rows, mode === 12 ? 'single' : 'full')
  return writer.finish()
}

// Along an antialiased outline, the best direction can change every
// few pixels. Price the four neighbors and the clamped gradient in one pass.
const maskModes = (alpha: Uint8Array, width: number, height: number): Uint32Array => {
  const modes = new Uint32Array(
    Math.ceil(width / predictorBlockSize) * Math.ceil(height / predictorBlockSize),
  )
  const costs = new Uint32Array(13)
  let index = 0
  for (let y = 0; y < height; y += predictorBlockSize) {
    for (let x = 0; x < width; x += predictorBlockSize) {
      costs.fill(0)
      const right = Math.min(x + predictorBlockSize, width)
      const bottom = Math.min(y + predictorBlockSize, height)
      for (let row = Math.max(1, y); row < bottom; row++) {
        for (let col = Math.max(1, x); col < right; col++) {
          const i = row * width + col
          const value = alpha[i] ?? 0
          const left = alpha[i - 1] ?? 0
          const top = alpha[i - width] ?? 0
          const corner = alpha[i - width - 1] ?? 0
          const next = alpha[i - width + 1] ?? 0
          if (value === left && value === top && value === corner && value === next) continue
          costs[1] = (costs[1] ?? 0) + maskCost(value - left)
          costs[2] = (costs[2] ?? 0) + maskCost(value - top)
          costs[3] = (costs[3] ?? 0) + maskCost(value - next)
          costs[4] = (costs[4] ?? 0) + maskCost(value - corner)
          costs[12] = (costs[12] ?? 0) + maskCost(value - clampByte(left + top - corner))
        }
      }
      let mode = 1
      for (let k = 2; k <= 4; k++) if ((costs[k] ?? 0) < (costs[mode] ?? 0)) mode = k
      if ((costs[12] ?? 0) < (costs[mode] ?? 0)) mode = 12
      modes[index++] = mode << 8
    }
  }
  return modes
}

const maskCost = (delta: number): number => Math.min(delta & 255, -delta & 255)

const writeMask = (
  writer: BitWriter,
  pixels: Uint32Array,
  width: number,
  height: number,
  counts: Uint32Array,
  filter: number,
) => {
  let colors = 0
  for (const n of counts) if (n) colors++
  // Leave the contour of a shadow unpacked so diagonal copies can
  // follow it one pixel at a time, even across byte boundaries.
  const packedMask = colors >= 2 && colors <= 16 && filter !== selectMask
  if (packedMask) {
    // Filtered fades often have just two or three values. The histogram
    // already gives the palette, so pack in place in a single pass.
    const labels = new Uint8Array(256)
    const deltas = new Uint32Array(colors)
    let previous = 0
    let index = 0
    for (let value = 0; value < 256; value++) {
      if (!counts[value]) continue
      labels[value] = index
      deltas[index++] = (value - previous) << 8
      previous = value
    }
    writePalette(writer, deltas)
    const bits = colors <= 2 ? 1 : colors <= 4 ? 2 : 4
    counts.fill(0)
    let end = 0
    for (let y = 0; y < height; y++) {
      const limit = (y + 1) * width
      let i = y * width
      while (i < limit) {
        let packed = 0
        for (let shift = 0; shift < 8 && i < limit; shift += bits)
          packed |= (labels[(pixels[i++] ?? 0) >>> 8] ?? 0) << shift
        pixels[end++] = packed << 8
        counts[packed] = (counts[packed] ?? 0) + 1
      }
    }
    pixels = pixels.subarray(0, end)
    width = Math.ceil((width * bits) / 8)
  }
  writer.writeBits(0, 1)
  const sparse = (counts[0] ?? 0) + (counts[255] ?? 0) > 0.8 * pixels.length
  const axial =
    filter === tiledMask ||
    (colors > 64 && sparse && pixels.length >= 16384 && (filter === 0 || filter === 3))
  const rows = packedMask ? 32 : axial ? 0 : 2
  writeMainImage(
    writer,
    pixels,
    width,
    false,
    4,
    counts,
    rows,
    !packedMask && (axial || filter === selectMask) ? 'local' : 'full',
  )
  return writer.finish()
}

const repeatsAbove = (alpha: Uint8Array, width: number): boolean => {
  for (let i = width; i < alpha.length; i++) if (alpha[i] === alpha[i - width]) return true
  return false
}

export const encodeAlphaImageStream = (
  alpha: Uint8Array,
  width: number,
  height: number,
  kernel?: WebpKernel,
  bounded = false,
): { readonly header: number; readonly data: Uint8Array } => {
  const capacity = bounded ? alpha.length : 0
  try {
    const filter = maskFilter(alpha, width)
    // Keep left prediction on tiny images and short ramps with no repeated rows.
    if (
      alpha.length < 16384 &&
      (width === 1 ||
        height === 1 ||
        alpha.length < 128 ||
        (filter === 0 && !repeatsAbove(alpha, width)))
    )
      return { header: 1, data: encodeSmallAlpha(alpha, width, height, kernel, capacity) }
    const pixels = new Uint32Array(alpha.length)
    let data: Uint8Array
    try {
      data = encodeMask(alpha, pixels, width, height, filter, capacity)
    } catch (error) {
      if (!bounded || !(error instanceof StreamFull)) throw error
      data = alpha
    }
    if (
      (filter === 0 || filter === 1 || filter === tiledMask) &&
      alpha.length >= 16384 &&
      data.length > 128
    ) {
      // Repeated shapes need distant copies. For soft edges try changing
      // direction by tile. Small noisy alphabets often need no filter.
      const seen = new Uint8Array(256)
      let levels = 0
      for (let i = 0; i < alpha.length && levels <= 64; i++) {
        const value = alpha[i] ?? 0
        if (!seen[value]) {
          seen[value] = 1
          levels++
        }
      }
      if (levels > 16) {
        // Tile prediction can hide distant copies of a repeated shape.
        // Match the original samples in that case. Conversely, when raw
        // copies fail on a shaded outline, try predicting its contours.
        const distant = filter !== 1 && levels > 64
        const trialFilter = filter === 1 && levels > 32 ? tiledMask : 0
        // Reuse the residual plane. The extra output fits in the fixed
        // allowance alongside the shallow match table, even on a large mask.
        const trials = filter === 0 && distant ? 2 : 1
        for (let pass = 0; pass < trials && data.length > 1; pass++) {
          const limit = Math.min(256 * 1024, Math.min(data.length, alpha.length) - 1)
          try {
            data = encodeMask(
              alpha,
              pixels,
              width,
              height,
              pass ? tiledMask : trialFilter,
              limit,
              distant && !pass ? 'full' : 'runs',
            )
            if (filter === 1) return { header: 1, data }
          } catch (error) {
            if (!(error instanceof StreamFull)) throw error
          }
        }
      }
    }
    if (data === alpha) return { header: 0, data }
    return { header: filter >= topRightMask ? 1 : 1 + (filter << 2), data }
  } catch (error) {
    if (bounded && error instanceof StreamFull) return { header: 0, data: alpha }
    throw error
  }
}

const encodeMask = (
  alpha: Uint8Array,
  pixels: Uint32Array,
  width: number,
  height: number,
  filter: number,
  capacity: number,
  trial?: 'full' | 'runs',
): Uint8Array => {
  const modes = filter === tiledMask ? maskModes(alpha, width, height) : undefined
  const modeWidth = Math.ceil(width / predictorBlockSize)
  const counts = new Uint32Array(256)
  if (filter === 0) {
    for (let i = 0; i < alpha.length; i++) {
      const value = alpha[i] ?? 0
      pixels[i] = value << 8
      counts[value] = (counts[value] ?? 0) + 1
    }
  } else if (filter === 1) {
    for (let start = 0; start < alpha.length; start += width) {
      let left = alpha[start - width] ?? 0
      for (let i = start; i < start + width; i++) {
        const value = alpha[i] ?? 0
        const symbol = (value - left) & 255
        pixels[i] = symbol << 8
        counts[symbol] = (counts[symbol] ?? 0) + 1
        left = value
      }
    }
  } else {
    for (let y = 0; y < height; y++) {
      let left = 0
      let corner = 0
      for (let x = 0; x < width; x++) {
        const i = y * width + x
        const top = alpha[i - width] ?? 0
        const value = alpha[i] ?? 0
        let predicted: number
        if (x === 0) predicted = top
        else if (y === 0) predicted = left
        else if (modes) {
          const index = (y >>> predictorSizeBits) * modeWidth + (x >>> predictorSizeBits)
          const mode = (modes[index] ?? 0) >>> 8
          predicted =
            mode === 1
              ? left
              : mode === 2
                ? top
                : mode === 3
                  ? (alpha[i - width + 1] ?? 0)
                  : mode === 4
                    ? corner
                    : clampByte(left + top - corner)
        } else if (filter === 2) predicted = top
        else if (filter === 3) predicted = clampByte(left + top - corner)
        else if (filter === topRightMask) predicted = alpha[i - width + 1] ?? 0
        else predicted = Math.abs(top - corner) < Math.abs(left - corner) ? left : top
        const symbol = (value - predicted) & 255
        pixels[i] = symbol << 8
        counts[symbol] = (counts[symbol] ?? 0) + 1
        left = value
        corner = top
      }
    }
  }
  const writer = new BitWriter(capacity)
  if (filter >= topRightMask) {
    writer.writeBits(1, 1)
    writer.writeBits(0, 2)
    writer.writeBits(predictorSizeBits - 2, 3)
    writePredictorImage(
      writer,
      modes ?? Uint32Array.of((filter === topRightMask ? 3 : 11) << 8),
      modeWidth,
    )
  }
  if (trial) {
    writer.writeBits(0, 1)
    writeMainImage(writer, pixels, width, false, 4, counts, trial === 'full' ? 2 : 0, trial)
    return writer.finish()
  }
  return writeMask(writer, pixels, width, height, counts, filter)
}

const encodeSmallAlpha = (
  alpha: Uint8Array,
  width: number,
  height: number,
  kernel: WebpKernel | undefined,
  capacity: number,
) => {
  const pixels = new Uint32Array(width * height)
  const alphaEffort = 0
  if (!kernel) {
    // Gray minus its left predictor has equal RGB residuals. Subtract-green
    // clears red and blue, and the constant opaque channel has zero residual.
    let above = 0
    for (let y = 0; y < height; y += 1) {
      const start = y * width
      let predicted = above
      above = alpha[start] ?? 0
      for (let index = start; index < start + width; index += 1) {
        const value = alpha[index] ?? 0
        pixels[index] = ((value - predicted) & 255) << 8
        predicted = value
      }
    }
    const predictor = leftPredictorModes(width, height)
    return encodeImageBits(
      pixels,
      width,
      predictor.modes,
      predictor.width,
      undefined,
      'single',
      alphaEffort,
      capacity,
    )
  }
  for (let index = 0; index < pixels.length; index += 1) {
    const value = alpha[index] ?? 0
    pixels[index] = pack(255, value, value, value)
  }
  return encodeImageStream(pixels, width, height, alphaEffort, 100, kernel)
}

const uint32 = (data: Uint8Array, offset: number, value: number): void => {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
  view.setUint32(offset, value, true)
}

const uint24 = (data: Uint8Array, offset: number, value: number): void => {
  data[offset] = value & 255
  data[offset + 1] = (value >>> 8) & 255
  data[offset + 2] = (value >>> 16) & 255
}

const channels = (format: PixelFormat): number => {
  if (format === 'gray8') return 1
  if (format === 'rgb8') return 3
  if (format === 'rgba8') return 4
  throw invalidInput(`WebP encoder does not support ${format} pixels`)
}

const writeChunk = async (sink: ImageSink, type: Uint8Array, data: Uint8Array): Promise<void> => {
  const output = new Uint8Array(8 + data.byteLength + (data.byteLength & 1))
  output.set(type)
  uint32(output, 4, data.byteLength)
  output.set(data, 8)
  await sink.write(output)
}

class LosslessWebpEncoder implements ImageEncoder {
  readonly #sink: ImageSink
  readonly #width: number
  readonly #height: number
  readonly #format: PixelFormat
  readonly #channels: number
  readonly #icc: Uint8Array | undefined
  readonly #exif: Uint8Array | undefined
  readonly #xmp: Uint8Array | undefined
  readonly #effort: number
  readonly #nearLossless: number
  readonly #kernel: WebpKernel | undefined
  readonly #capacity: number
  #pixels: Uint32Array | undefined
  #expectedY = 0
  #finished = false

  constructor(
    sink: ImageSink,
    request: EncodeRequest,
    effort: number,
    nearLossless: number,
    kernel?: WebpKernel,
    capacity = 0,
  ) {
    this.#capacity = capacity
    this.#sink = sink
    this.#width = request.width
    this.#height = request.height
    this.#format = request.pixelFormat
    this.#channels = channels(request.pixelFormat)
    this.#icc = request.metadata?.icc
    this.#exif = request.metadata?.exif
    this.#xmp = request.metadata?.xmp
    this.#effort = effort
    this.#nearLossless = nearLossless
    this.#kernel = kernel
    this.#pixels = new Uint32Array(request.width * request.height)
  }

  async write(block: PixelBlock): Promise<void> {
    if (this.#finished) throw new Error('Cannot write to a finished WebP encoder')
    const pixels = this.#pixels
    if (!pixels) throw new Error('WebP encoder pixel storage was released')
    const rowBytes = this.#width * this.#channels
    if (
      block.x !== 0 ||
      block.y !== this.#expectedY ||
      block.width !== this.#width ||
      block.height < 1 ||
      block.y + block.height > this.#height ||
      block.format !== this.#format ||
      block.stride < rowBytes ||
      block.data.byteLength < block.stride * (block.height - 1) + rowBytes
    ) {
      throw invalidInput('WebP encoder requires ordered, full-width pixel blocks')
    }

    for (let row = 0; row < block.height; row += 1) {
      const y = this.#expectedY + row
      for (let x = 0; x < this.#width; x += 1) {
        const offset = row * block.stride + x * this.#channels
        const red = block.data[offset] ?? 0
        const green = this.#channels === 1 ? red : (block.data[offset + 1] ?? 0)
        const blue = this.#channels === 1 ? red : (block.data[offset + 2] ?? 0)
        const alpha = this.#channels === 4 ? (block.data[offset + 3] ?? 0) : 255
        const color = pack(alpha, red, green, blue)
        pixels[y * this.#width + x] = color
      }
    }
    this.#expectedY += block.height
  }

  async finish(): Promise<void> {
    if (this.#finished) throw new Error('WebP encoder is already finished')
    this.#finished = true
    if (this.#expectedY !== this.#height) {
      throw invalidInput(`WebP encoder received ${this.#expectedY} of ${this.#height} rows`)
    }
    const pixels = this.#pixels
    if (!pixels) throw new Error('WebP encoder pixel storage was released')
    const bits = encodeImageStream(
      pixels,
      this.#width,
      this.#height,
      this.#effort,
      this.#nearLossless,
      this.#kernel,
      this.#capacity,
    )
    this.#pixels = undefined

    const payload = new Uint8Array(this.#capacity ? 5 : 5 + bits.byteLength)
    payload[0] = 0x2f
    uint32(
      payload,
      1,
      (this.#width - 1) | ((this.#height - 1) << 14) | (this.#format === 'rgba8' ? 1 << 28 : 0),
    )
    if (this.#capacity) {
      const length = 5 + bits.byteLength
      const header = new Uint8Array(20)
      header.set([82, 73, 70, 70])
      uint32(header, 4, 12 + length + (length & 1))
      header.set([87, 69, 66, 80, 86, 80, 56, 76], 8)
      uint32(header, 16, length)
      await this.#sink.write(header)
      await this.#sink.write(payload)
      await this.#sink.write(bits)
      if (length & 1) await this.#sink.write(Uint8Array.of(0))
      return
    }
    payload.set(bits, 5)

    const iccBytes = this.#icc ? 8 + this.#icc.byteLength + (this.#icc.byteLength & 1) : 0
    const exifBytes = this.#exif ? 8 + this.#exif.byteLength + (this.#exif.byteLength & 1) : 0
    const xmpBytes = this.#xmp ? 8 + this.#xmp.byteLength + (this.#xmp.byteLength & 1) : 0
    const extended = this.#icc !== undefined || this.#exif !== undefined || this.#xmp !== undefined
    const bodyLength =
      4 +
      (extended ? 18 + iccBytes : 0) +
      8 +
      payload.byteLength +
      (payload.byteLength & 1) +
      exifBytes +
      xmpBytes
    const header = new Uint8Array(12 + (extended ? 18 : 0))
    header.set([0x52, 0x49, 0x46, 0x46], 0)
    uint32(header, 4, bodyLength)
    header.set([0x57, 0x45, 0x42, 0x50], 8)
    if (extended) {
      header.set([0x56, 0x50, 0x38, 0x58], 12)
      uint32(header, 16, 10)
      header[20] =
        (this.#icc ? 0x20 : 0) |
        (this.#format === 'rgba8' ? 0x10 : 0) |
        (this.#exif ? 0x08 : 0) |
        (this.#xmp ? 4 : 0)
      uint24(header, 24, this.#width - 1)
      uint24(header, 27, this.#height - 1)
    }
    await this.#sink.write(header)
    if (this.#icc) await writeChunk(this.#sink, Uint8Array.of(73, 67, 67, 80), this.#icc)
    await writeChunk(this.#sink, Uint8Array.of(86, 80, 56, 76), payload)
    if (this.#exif) await writeChunk(this.#sink, Uint8Array.of(69, 88, 73, 70), this.#exif)
    if (this.#xmp) await writeChunk(this.#sink, Uint8Array.of(88, 77, 80, 32), this.#xmp)
  }

  async abort(): Promise<void> {
    this.#finished = true
    this.#pixels = undefined
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null

export const createLosslessWebpEncoder = async (
  sink: ImageSink,
  request: EncodeRequest,
  kernel?: WebpKernel,
): Promise<ImageEncoder> => {
  if (
    !Number.isSafeInteger(request.width) ||
    !Number.isSafeInteger(request.height) ||
    request.width < 1 ||
    request.height < 1 ||
    request.width > 16_384 ||
    request.height > 16_384
  ) {
    throw invalidInput(
      `Invalid lossless WebP output dimensions: ${request.width}x${request.height}`,
    )
  }
  if (!isRecord(request.options) || request.options.lossless !== true) {
    throw invalidInput('Lossless WebP encoding requires lossless: true')
  }
  const effort = request.options.effort ?? 4
  if (typeof effort !== 'number' || !Number.isInteger(effort) || effort < 0 || effort > 6) {
    throw invalidInput('WebP effort must be an integer from 0 to 6')
  }
  const nearLossless = request.options.nearLossless ?? 100
  if (
    typeof nearLossless !== 'number' ||
    !Number.isInteger(nearLossless) ||
    nearLossless < 0 ||
    nearLossless > 100
  ) {
    throw invalidInput('WebP nearLossless must be an integer from 0 to 100')
  }
  channels(request.pixelFormat)
  const icc = request.metadata?.icc
  if (icc && iccColorSpace(icc) !== 'rgb') {
    throw invalidInput('Preserved ICC profile does not match WebP RGB output pixels')
  }
  return new LosslessWebpEncoder(sink, request, effort, nearLossless, kernel)
}

// The first compressed candidate can stay live during the second pass.
// Palette indices reuse the ARGB buffer. Match and token storage is local
// to one pass, with at most one six-byte token per input pixel.
export function boundedLosslessWebp(
  width: number,
  height: number,
  format: PixelFormat,
  effort = 4,
) {
  if (
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width < 1 ||
    height < 1 ||
    width > 16384 ||
    height > 16384 ||
    !Number.isInteger(effort) ||
    effort < 0 ||
    effort > 6
  )
    throw invalidInput('Invalid managed lossless WebP parameters')
  channels(format)
  const pixels = width * height
  const capacity = 4 * pixels + 65536
  const tiles = Math.ceil(width / 16) * Math.ceil(height / 16)
  const matches = 65536 * (1 + 4 * (effort >= 2 ? matchCandidateCount(pixels) : 1))
  // Two transform maps and the spatial map and auxiliary tokens need at most 27 bytes per
  // tile. Allow 2 MiB for the prefix tables, caches and auxiliary images.
  const bytes =
    10 * pixels + 8 * width + 32 * tiles + matches + 2097152 + capacity * (effort ? 2 : 1)
  return {
    bytes,
    maxFileBytes: capacity + 26,
    create(sink: ImageSink): ImageEncoder {
      return new LosslessWebpEncoder(
        sink,
        { width, height, pixelFormat: format, options: { lossless: true } },
        effort,
        100,
        undefined,
        capacity,
      )
    },
  }
}
