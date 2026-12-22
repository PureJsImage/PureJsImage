import { throwIfAborted } from '../../abort.ts'
import type { BaselineJpeg } from '../../codecs/jpeg-baseline.ts'
import { invalidInput, limitExceeded, unsupportedOperation } from '../../errors.ts'
import { type ImageLimits, validateImageDimensions, validateInputSize } from '../../limits.ts'
import type { DecodeCounter } from '../../raster.ts'
import {
  hasStableSourceBuffers,
  type ImageSource,
  MemorySource,
  readExactly,
} from '../../source.ts'
import type { NormalizedScientificPlaneReadRequest } from '../dataset.ts'

interface Words {
  readonly count: number
  readonly value: number
}

export interface NdpiRestartTable {
  readonly low: Words
  readonly high: Words | undefined
}

const offsets = async (
  source: ImageSource,
  index: NdpiRestartTable,
  first: number,
  length: number,
) => {
  const result = new Float64Array(length)
  for (const words of [index.low, index.high]) {
    if (!words) continue
    const factor = words === index.low ? 1 : 4294967296
    if (words.count === 1) {
      result[0] = (result[0] ?? 0) + factor * words.value
      continue
    }
    const bytes = await readExactly(source, words.value + first * 4, length * 4)
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    for (let i = 0; i < length; i++)
      result[i] = (result[i] ?? 0) + factor * view.getUint32(i * 4, true)
  }
  return result
}

const rgb = Object.freeze({ sampleType: 'uint8', channels: 3, planar: false })
/** Encoded bytes and restart offsets that are held at one time. One row can need more. */
const bandBytes = 1048576
const tableWords = 16384
const parallelReads = 8

/** A JPEG whose restart intervals can be decoded alone. */
export interface NdpiRestartImage {
  readonly jpeg: BaselineJpeg
  readonly header: number
  readonly intervalWidth: number
  /** Intervals side by side in one row of 8 pixels. */
  readonly columns: number
}

/** `undefined` when the intervals cannot be decoded alone. */
export async function readNdpiRestartImage(
  source: ImageSource,
  start: number,
  size: number,
  index: NdpiRestartTable,
  width: number,
  height: number,
  limits: Readonly<ImageLimits>,
): Promise<NdpiRestartImage | undefined> {
  const { parseBaselineJpegSource } = await import('../../codecs/jpeg-baseline.ts')
  const header = (await offsets(source, index, 0, 1))[0] ?? 0
  if (header < 4 || header >= size) throw invalidInput('Invalid NDPI first restart offset')
  if (header > 1048576) throw limitExceeded('NDPI JPEG header exceeds 1 MiB')
  validateInputSize(header, limits)
  const jpeg = await parseBaselineJpegSource(
    new MemorySource(await readExactly(source, start, header)),
  )
  if (
    jpeg?.maximumHorizontalSampling !== 1 ||
    jpeg.maximumVerticalSampling !== 1 ||
    jpeg.components.length !== 3 ||
    !jpeg.restartInterval
  )
    // Some writers include an optimization tag on ordinary JPEGs. Keep
    // the standard decoder for scans that cannot be isolated at RSTs.
    return
  if (
    jpeg.scanOffset !== header ||
    (jpeg.width !== width && !(width > 65535 && !jpeg.width)) ||
    (jpeg.height !== height && !(height > 65535 && !jpeg.height))
  )
    throw invalidInput('NDPI JPEG header disagrees with directory')
  const intervalWidth = 8 * jpeg.restartInterval
  const columns = Math.ceil(width / 8) / jpeg.restartInterval
  if (!Number.isInteger(columns))
    throw unsupportedOperation('NDPI restart intervals must divide each MCU row')
  if (columns * Math.ceil(height / 8) !== index.low.count)
    throw invalidInput('NDPI restart count disagrees with dimensions')
  return { jpeg, header, intervalWidth, columns }
}

interface Span {
  /** Number of the first restart interval, and the bytes of the intervals from there. */
  readonly first: number
  readonly begin: number
  end: number
}

/** Read encoded spans one behind the other into one buffer that this module owns. */
async function readSpans(source: ImageSource, start: number, spans: readonly Span[]) {
  let length = 0
  const at = spans.map(({ begin, end }) => {
    length += end - begin
    return length - (end - begin)
  })
  const data = new Uint8Array(length)
  const read = async ({ first, begin, end }: Span, offset: number) => {
    const prefix = first === 0 ? 0 : 2
    const input = await readExactly(source, start + begin - prefix, end - begin + prefix)
    if (prefix && (input[0] !== 0xff || input[1] !== 0xd0 + ((first - 1) & 7)))
      throw invalidInput('Invalid NDPI leading restart marker')
    data.set(input.subarray(prefix), offset)
  }
  const together = hasStableSourceBuffers(source) ? parallelReads : 1
  for (let i = 0; i < spans.length; i += together) {
    const reads = spans.slice(i, i + together).map((span, j) => read(span, at[i + j] ?? 0))
    // Wait for all of them, so that no read outlives a failed one.
    for (const result of await Promise.allSettled(reads))
      if (result.status === 'rejected') throw result.reason
  }
  return data
}

// NDPI stores byte offsets relative to SOI, immediately after SOS or an RST marker.
// Each interval starts with reset predictors. Rows of adjacent 4:4:4 intervals
// can therefore use the ordinary JPEG decoder without a chroma halo.
export async function* readNdpiRestartRegion(
  source: ImageSource,
  start: number,
  size: number,
  index: NdpiRestartTable,
  image: NdpiRestartImage,
  width: number,
  height: number,
  request: NormalizedScientificPlaneReadRequest,
  limits: Readonly<ImageLimits>,
  counter: DecodeCounter,
) {
  const { decodeBaselineJpeg } = await import('../../codecs/jpeg-baseline.ts')
  const { jpeg, header, intervalWidth, columns } = image
  const total = index.low.count
  const right = request.x + request.width
  const bottom = request.y + request.height
  const firstColumn = Math.floor(request.x / intervalWidth)
  const endColumn = Math.ceil(right / intervalWidth)
  const lastRow = Math.ceil(bottom / 8)
  const batch = Math.max(1, Math.floor(65535 / intervalWidth))
  // Neighbouring rows share one decode, except where a row needs more than one.
  const tableRows =
    endColumn - firstColumn > batch ? 1 : Math.max(1, Math.floor(tableWords / columns))
  const largest = Math.min(bandBytes, limits.maxInputBytes - header)
  for (let row = Math.floor(request.y / 8); row < lastRow; ) {
    let next = row + 1
    for (let column = firstColumn; column < endColumn; column += batch) {
      throwIfAborted(request.signal)
      const count = Math.min(batch, endColumn - column)
      const left = column * intervalWidth
      const patchWidth = Math.min(width - left, count * intervalWidth)
      const first = row * columns + column
      const rows = Math.min(tableRows, lastRow - row)
      const words = Math.min((rows - 1) * columns + count + 1, total - first)
      const starts = await offsets(source, index, first, words)
      const spans: Span[] = []
      const ends: number[] = []
      let bytes = 0
      for (next = row; next < row + rows; next++) {
        const offset = (next - row) * columns
        const begin = starts[offset] ?? 0
        const end = first + offset + count === total ? size : (starts[offset + count] ?? 0)
        if (begin < header + (first + offset === 0 ? 0 : 2) || end > size || end - begin < 3)
          throw invalidInput('Invalid NDPI restart span')
        if (end - begin > 16777216) throw limitExceeded('NDPI JPEG restart span exceeds 16 MiB')
        if (next > row && bytes + end - begin > largest) break
        validateInputSize(header + end - begin, limits)
        validateImageDimensions(patchWidth, Math.min(height - next * 8, 8), 1, limits)
        for (let i = 0; i < count; i++) {
          const previous = starts[offset + i] ?? 0
          const following = i === count - 1 ? end : (starts[offset + i + 1] ?? 0)
          if (following - previous < 3 || following > end)
            throw invalidInput('Invalid NDPI restart marker or offset')
          ends.push(bytes + following - begin)
        }
        bytes += end - begin
        const span = spans.at(-1)
        if (span?.end === begin) span.end = end
        else spans.push({ first: first + offset, begin, end })
      }
      const entropy = await readSpans(source, start, spans)
      // Renumber the markers of the intervals that now follow each other.
      for (const [i, end] of ends.entries()) {
        const interval = first + Math.floor(i / count) * columns + (i % count)
        const expected = interval === total - 1 ? 0xd9 : 0xd0 + (interval & 7)
        if (entropy[end - 2] !== 0xff || entropy[end - 1] !== expected)
          throw invalidInput('Invalid NDPI restart marker or offset')
        entropy[end - 1] = i === ends.length - 1 ? 0xd9 : 0xd0 + (i & 7)
      }
      const top = row * 8
      const patchHeight = Math.min(height, next * 8) - top
      const x = Math.max(request.x, left)
      const y = Math.max(request.y, top)
      const patch = {
        ...jpeg,
        source: new MemorySource(entropy),
        scanOffset: 0,
        width: patchWidth,
        height: patchHeight,
        mcusPerLine: count * jpeg.restartInterval,
        mcusPerColumn: next - row,
      }
      const region = {
        x: x - left,
        y: y - top,
        width: Math.min(left + patchWidth, right) - x,
        height: Math.min(top + patchHeight, bottom) - y,
      }
      counter.tiles += ends.length
      for await (const block of decodeBaselineJpeg(patch, region)) {
        throwIfAborted(request.signal)
        yield Object.freeze({ ...block, x: x + block.x, y: y + block.y, format: rgb })
      }
    }
    row = next
  }
}
