import { invalidInput } from '../errors.ts'
import { createJpeg2000Contexts, Jpeg2000MqDecoder } from './jpeg2000-mq.ts'

export type Jpeg2000Subband = 'HH' | 'HL' | 'LH' | 'LL'

export interface Jpeg2000CodeBlockResult {
  readonly magnitude: Uint32Array
  readonly negative: Uint8Array
  readonly decodedBitPlanes: Uint8Array
  /** Bits of the samples were cut off. Only known when `completePasses` is set. */
  readonly shortened: boolean
}

const processed = 1
const newlySignificant = 2
const uniformContext = 17
const runContext = 18

// Keep the pass state in the low two bits. The other bits index the table by
// horizontal + 3 * vertical + 9 * diagonal. The counts range from 0 to 2, 2
// and 4 respectively, so the largest index is 44.
const horizontalStep = 4
const verticalStep = 12
const diagonalStep = 36

const significanceContext = (
  horizontal: number,
  vertical: number,
  diagonal: number,
  band: Jpeg2000Subband,
): number => {
  if (band === 'HH') {
    const orthogonal = horizontal + vertical
    if (diagonal === 0) return orthogonal === 0 ? 0 : orthogonal === 1 ? 1 : 2
    if (diagonal === 1) return orthogonal === 0 ? 3 : orthogonal === 1 ? 4 : 5
    if (diagonal === 2) return orthogonal === 0 ? 6 : 7
    return 8
  }
  if (band === 'HL') {
    const swap = horizontal
    horizontal = vertical
    vertical = swap
  }
  if (horizontal === 0) {
    if (vertical === 0) return diagonal === 0 ? 0 : diagonal === 1 ? 1 : 2
    return vertical === 1 ? 3 : 4
  }
  if (horizontal === 1) {
    if (vertical > 0) return 7
    return diagonal === 0 ? 5 : 6
  }
  return 8
}

function contextTable(band: Jpeg2000Subband) {
  const table = new Uint8Array(45)
  for (let i = 0; i < table.length; i++)
    table[i] = significanceContext(i % 3, Math.floor(i / 3) % 3, Math.floor(i / 9), band)
  return table
}

const low = contextTable('LL')
const contextsByBand = { LL: low, LH: low, HL: contextTable('HL'), HH: contextTable('HH') }

const signedContribution = (sign: number): number => (sign === 0 ? 1 : -1)

const decodeSign = (
  decoder: Jpeg2000MqDecoder,
  contexts: Uint8Array,
  magnitude: Uint32Array,
  negative: Uint8Array,
  width: number,
  height: number,
  x: number,
  y: number,
  verticalCausal: boolean,
): number => {
  const index = y * width + x
  let horizontal = 0
  let vertical = 0
  if (x > 0 && magnitude[index - 1] !== 0)
    horizontal += signedContribution(negative[index - 1] ?? 0)
  if (x + 1 < width && magnitude[index + 1] !== 0)
    horizontal += signedContribution(negative[index + 1] ?? 0)
  if (y > 0 && magnitude[index - width] !== 0)
    vertical += signedContribution(negative[index - width] ?? 0)
  if (y + 1 < height && (!verticalCausal || (y & 3) !== 3) && magnitude[index + width] !== 0) {
    vertical += signedContribution(negative[index + width] ?? 0)
  }
  horizontal = Math.max(-1, Math.min(1, horizontal))
  vertical = Math.max(-1, Math.min(1, vertical))

  const contribution = horizontal * 3 + vertical
  const context = 9 + Math.abs(contribution)
  const prediction = contribution < 0 ? 1 : 0
  return decoder.read(contexts, context) ^ prediction
}

const markSignificant = (
  decoder: Jpeg2000MqDecoder,
  contexts: Uint8Array,
  magnitude: Uint32Array,
  negative: Uint8Array,
  flags: Uint8Array,
  width: number,
  height: number,
  x: number,
  y: number,
  verticalCausal: boolean,
): void => {
  const index = y * width + x
  negative[index] = decodeSign(
    decoder,
    contexts,
    magnitude,
    negative,
    width,
    height,
    x,
    y,
    verticalCausal,
  )
  magnitude[index] = 1
  flags[index] = (flags[index] ?? 0) | newlySignificant
  if (x > 0) flags[index - 1] = (flags[index - 1] ?? 0) + horizontalStep
  if (x + 1 < width) flags[index + 1] = (flags[index + 1] ?? 0) + horizontalStep
  // In causal mode the stripe above must not see this stripe.
  if (y > 0 && (!verticalCausal || (y & 3) !== 0)) {
    const above = index - width
    flags[above] = (flags[above] ?? 0) + verticalStep
    if (x > 0) flags[above - 1] = (flags[above - 1] ?? 0) + diagonalStep
    if (x + 1 < width) flags[above + 1] = (flags[above + 1] ?? 0) + diagonalStep
  }
  if (y + 1 < height) {
    const below = index + width
    flags[below] = (flags[below] ?? 0) + verticalStep
    if (x > 0) flags[below - 1] = (flags[below - 1] ?? 0) + diagonalStep
    if (x + 1 < width) flags[below + 1] = (flags[below + 1] ?? 0) + diagonalStep
  }
}

const propagationPass = (
  decoder: Jpeg2000MqDecoder,
  contexts: Uint8Array,
  magnitude: Uint32Array,
  negative: Uint8Array,
  flags: Uint8Array,
  decoded: Uint8Array,
  width: number,
  height: number,
  table: Uint8Array,
  verticalCausal: boolean,
): void => {
  for (let stripe = 0; stripe < height; stripe += 4) {
    for (let x = 0; x < width; x += 1) {
      const stripeEnd = Math.min(height, stripe + 4)
      for (let y = stripe; y < stripeEnd; y += 1) {
        const index = y * width + x
        flags[index] = (flags[index] ?? 0) & ~processed
        if (magnitude[index] !== 0 || (flags[index] ?? 0) < horizontalStep) {
          continue
        }
        const context = table[(flags[index] ?? 0) >>> 2] ?? 0
        if (decoder.read(contexts, context) === 1) {
          markSignificant(
            decoder,
            contexts,
            magnitude,
            negative,
            flags,
            width,
            height,
            x,
            y,
            verticalCausal,
          )
        }
        decoded[index] = (decoded[index] ?? 0) + 1
        flags[index] = (flags[index] ?? 0) | processed
      }
    }
  }
}

const refinementPass = (
  decoder: Jpeg2000MqDecoder,
  contexts: Uint8Array,
  magnitude: Uint32Array,
  flags: Uint8Array,
  decoded: Uint8Array,
  width: number,
  height: number,
): void => {
  for (let stripe = 0; stripe < height; stripe += 4) {
    for (let x = 0; x < width; x += 1) {
      const stripeEnd = Math.min(height, stripe + 4)
      for (let y = stripe; y < stripeEnd; y += 1) {
        const index = y * width + x
        if (magnitude[index] === 0 || ((flags[index] ?? 0) & processed) !== 0) continue
        let context = 16
        if (((flags[index] ?? 0) & newlySignificant) !== 0) {
          flags[index] = (flags[index] ?? 0) & ~newlySignificant
          context = (flags[index] ?? 0) >= horizontalStep ? 14 : 15
        }
        magnitude[index] = ((magnitude[index] ?? 0) << 1) | decoder.read(contexts, context)
        decoded[index] = (decoded[index] ?? 0) + 1
        flags[index] = (flags[index] ?? 0) | processed
      }
    }
  }
}

const cleanupPass = (
  decoder: Jpeg2000MqDecoder,
  contexts: Uint8Array,
  magnitude: Uint32Array,
  negative: Uint8Array,
  flags: Uint8Array,
  decoded: Uint8Array,
  width: number,
  height: number,
  table: Uint8Array,
  verticalCausal: boolean,
): void => {
  for (let stripe = 0; stripe < height; stripe += 4) {
    const stripeEnd = Math.min(height, stripe + 4)
    for (let x = 0; x < width; x += 1) {
      let firstRow = stripe
      if (stripeEnd - stripe === 4) {
        let empty = true
        for (let y = stripe; y < stripeEnd; y += 1) {
          const index = y * width + x
          if (flags[index] !== 0) {
            empty = false
            break
          }
        }
        if (empty) {
          if (decoder.read(contexts, runContext) === 0) {
            for (let y = stripe; y < stripeEnd; y += 1) {
              const index = y * width + x
              decoded[index] = (decoded[index] ?? 0) + 1
            }
            continue
          }
          const row =
            (decoder.read(contexts, uniformContext) << 1) | decoder.read(contexts, uniformContext)
          const y = stripe + row
          markSignificant(
            decoder,
            contexts,
            magnitude,
            negative,
            flags,
            width,
            height,
            x,
            y,
            verticalCausal,
          )
          for (let prior = stripe; prior <= y; prior += 1) {
            const index = prior * width + x
            decoded[index] = (decoded[index] ?? 0) + 1
          }
          firstRow = y + 1
        }
      }
      for (let y = firstRow; y < stripeEnd; y += 1) {
        const index = y * width + x
        if (magnitude[index] !== 0 || ((flags[index] ?? 0) & processed) !== 0) continue
        const context = table[(flags[index] ?? 0) >>> 2] ?? 0
        if (decoder.read(contexts, context) === 1) {
          markSignificant(
            decoder,
            contexts,
            magnitude,
            negative,
            flags,
            width,
            height,
            x,
            y,
            verticalCausal,
          )
        }
        decoded[index] = (decoded[index] ?? 0) + 1
      }
    }
  }
}

/**
 * The most passes that can be missing without a certain loss. GDCM and old versions of OpenJPEG
 * leave out the last passes of a block when they need no bytes and bring no value closer, and a
 * GDCM file misses 4 in one block. Six passes are two bit planes, so a coefficient is at most
 * 3 away from its real value. More bit planes can change it a lot, and that is always reported.
 */
const mostIdlePasses = 6

export const decodeJpeg2000CodeBlock = (options: {
  readonly data: Uint8Array
  readonly width: number
  readonly height: number
  readonly band: Jpeg2000Subband
  readonly zeroBitPlanes: number
  readonly codingPasses: number
  readonly resetContexts?: boolean
  readonly segmentationSymbols: boolean
  readonly verticalCausal?: boolean
  /** The passes of a block with all its bits. Set it to learn if the block was `shortened`. */
  readonly completePasses?: number
}): Jpeg2000CodeBlockResult => {
  const {
    data,
    width,
    height,
    band,
    zeroBitPlanes,
    codingPasses,
    resetContexts = false,
    verticalCausal = false,
    segmentationSymbols,
    completePasses = 0,
  } = options
  if (width < 1 || height < 1 || width * height > 4096) {
    throw invalidInput(`JPEG 2000 code-block dimensions ${width}x${height} are invalid`)
  }
  if (data.byteLength === 0 || codingPasses < 1 || codingPasses > 164) {
    throw invalidInput('JPEG 2000 code-block contribution is invalid')
  }
  const count = width * height
  const magnitude = new Uint32Array(count)
  const negative = new Uint8Array(count)
  const flags = new Uint8Array(count)
  const decoded = new Uint8Array(count)
  decoded.fill(zeroBitPlanes)
  let contexts = createJpeg2000Contexts()
  const decoder = new Jpeg2000MqDecoder(data)

  /** False when a cleanup pass does not end with its segmentation symbol. */
  const decodePasses = (from: number, to: number): boolean => {
    for (let index = from; index < to; index += 1) {
      // The first pass is a cleanup.
      const pass = (index + 2) % 3
      if (pass === 0) {
        propagationPass(
          decoder,
          contexts,
          magnitude,
          negative,
          flags,
          decoded,
          width,
          height,
          contextsByBand[band],
          verticalCausal,
        )
      } else if (pass === 1) {
        refinementPass(decoder, contexts, magnitude, flags, decoded, width, height)
      } else {
        cleanupPass(
          decoder,
          contexts,
          magnitude,
          negative,
          flags,
          decoded,
          width,
          height,
          contextsByBand[band],
          verticalCausal,
        )
        if (segmentationSymbols) {
          const symbol =
            (decoder.read(contexts, uniformContext) << 3) |
            (decoder.read(contexts, uniformContext) << 2) |
            (decoder.read(contexts, uniformContext) << 1) |
            decoder.read(contexts, uniformContext)
          if (symbol !== 0x0a) return false
        }
      }
      if (resetContexts) contexts = createJpeg2000Contexts()
    }
    return true
  }
  if (!decodePasses(0, codingPasses)) throw invalidInput('JPEG 2000 segmentation symbol is invalid')

  const block = { magnitude, negative, decodedBitPlanes: decoded, shortened: false }
  if (codingPasses >= completePasses) return block
  // A pass that had no sample to work on is no loss.
  const planes = zeroBitPlanes + Math.ceil(completePasses / 3)
  let open = 0
  for (let index = 0; index < count; index += 1) if ((decoded[index] ?? 0) < planes) open++
  if (!open) return block
  if (completePasses - codingPasses > mostIdlePasses) return { ...block, shortened: true }
  // The data still holds passes that need no bytes. Decode them, and compare with the middle of the
  // possible values, which is what the caller uses. Where bits were cut off, other values come out.
  const values = { ...block, magnitude: magnitude.slice(), decodedBitPlanes: decoded.slice() }
  if (!decodePasses(codingPasses, completePasses)) return { ...values, shortened: true }
  for (let index = 0; index < count; index += 1) {
    const known = values.magnitude[index] ?? 0
    const missing = planes - (values.decodedBitPlanes[index] ?? 0)
    const middle = known && missing > 0 ? (2 * known + 1) * 2 ** (missing - 1) : known
    if (middle !== magnitude[index]) return { ...values, shortened: true }
  }
  return values
}
