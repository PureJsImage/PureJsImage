import { type AbortOptions, throwIfAborted } from '../abort.ts'
import type {
  DecodeRequest,
  DecoderOptions,
  ImageCodec,
  ImageDecoder,
  ImageMetadata,
  MetadataPreservationOptions,
  PreservedMetadata,
} from '../codec.ts'
import type { PixelColorSemantics } from '../color.ts'
import {
  decodeCcittGroup3,
  decodeCcittGroup4,
  decodeCcittModifiedHuffman,
} from '../compression/ccitt.ts'
import { decodeZstd } from '../compression/zstd/index.ts'
import {
  ImageError,
  invalidInput,
  limitExceeded,
  truncatedInput,
  unsupportedOperation,
} from '../errors.ts'
import { halfFloat } from '../float16.ts'
import { floatToHalf } from '../float16-encode.ts'
import {
  type ImageLimits,
  resolveDeclaredLimits,
  resolveLimits,
  validateImageDimensions,
  validateInputSize,
} from '../limits.ts'
import {
  hasCompleteRows,
  type PixelBlock,
  type PixelFormat,
  type PixelSampleDisplayRange,
} from '../pixel.ts'
import type {
  RasterBlock,
  RasterDecodeRequest,
  RasterDecoder,
  RasterFormat,
  RasterSampleType,
} from '../raster.ts'
import type { ScientificPlaneStorage } from '../scientific/dataset.ts'
import {
  bindImageSourceSignal,
  type ImageSource,
  type ImageSourceReadOptions,
  MemorySource,
  openFile,
  openFileOf,
  readExactly,
  sourceSessionEnd,
  sourceSessionStart,
  stableSourceBuffers,
} from '../source.ts'
import { imageSourceIdentity, inheritImageSourceIdentity } from '../source-identity-contract.ts'
import { inflateBytes } from '../stream-inflate.ts'
import { tiffCompressionCapability, tiffCompressionName } from '../tiff/compressions.ts'
import type {
  TiffByteReadOptions,
  TiffDirectory,
  TiffDocument,
  TiffDocumentOptions,
  TiffTagInfo,
  TiffTagReadOptions,
  TiffTagValue,
} from '../tiff/types.ts'
import {
  type CmykIccTransform,
  ColorManagedDecoder,
  labToSrgb,
  labToSrgbMatrix,
  MAX_ICC_PROFILE_BYTES,
  parseCmykIccTransform,
  parseGrayIccTransform16,
  parseRgbIccTransform,
  type RgbIccTransform,
  writeCmykIcc,
} from './icc.ts'
import { decodeJpeg } from './jpeg-decoder-entry.ts'
import { decodePackBits } from './packbits.ts'
import { decodeLerc2 } from './tiff-lerc.ts'
import { decodeLogLuvSegment, type LogLuvEncoding } from './tiff-logluv.ts'
import { isTiff } from './tiff-signature.ts'

interface TiffLimits extends ImageLimits {
  readonly openJpegXlSequence?: TiffDocumentOptions['openJpegXlSequence']
  readonly webpCodec?: ImageCodec | undefined
  readonly maxSegmentCount: number
  readonly maxSegmentTableBytes: number
  readonly maxEncodedSegmentBytes: number
}

const defaultTiffStructuralLimits = Object.freeze({
  maxSegmentCount: 1_048_576,
  maxSegmentTableBytes: 33_554_432,
  maxEncodedSegmentBytes: 134_217_728,
})

const positiveTiffLimit = (
  name: keyof typeof defaultTiffStructuralLimits,
  value: number,
): number => {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw invalidInput(`${name} must be a positive safe integer`)
  }
  return value
}

// A document reads directories, then the strips or tiles of one region.
const resolveTiffLimits = (options: Readonly<TiffDocumentOptions>): Readonly<TiffLimits> => {
  const { maxInputBytes, maxWidth, maxHeight, maxPixels } = resolveDeclaredLimits(options)
  return Object.freeze({
    ...resolveLimits(options),
    maxInputBytes,
    maxWidth,
    maxHeight,
    maxPixels,
    openJpegXlSequence: options.openJpegXlSequence,
    webpCodec: options.embeddedCodecs?.find(({ format }) => format === 'webp'),
    maxSegmentCount: positiveTiffLimit(
      'maxSegmentCount',
      options.maxSegmentCount ?? defaultTiffStructuralLimits.maxSegmentCount,
    ),
    maxSegmentTableBytes: positiveTiffLimit(
      'maxSegmentTableBytes',
      options.maxSegmentTableBytes ?? defaultTiffStructuralLimits.maxSegmentTableBytes,
    ),
    maxEncodedSegmentBytes: positiveTiffLimit(
      'maxEncodedSegmentBytes',
      options.maxEncodedSegmentBytes ?? defaultTiffStructuralLimits.maxEncodedSegmentBytes,
    ),
  })
}

const withDefaultTiffLimits = (
  limits: Readonly<ImageLimits>,
  openJpegXlSequence?: TiffDocumentOptions['openJpegXlSequence'],
  webpCodec?: ImageCodec,
): Readonly<TiffLimits> =>
  Object.freeze({ ...limits, ...defaultTiffStructuralLimits, openJpegXlSequence, webpCodec })
const blockRows = 32
/** Uncompressed rows are read together up to this size. */
const plainRowReadBytes = 1_048_576
const compressionNone = 1
const compressionCcittModifiedHuffman = 2
const compressionCcittGroup3 = 3
const compressionCcittGroup4 = 4
const compressionLzw = 5
const compressionOldJpeg = 6
const compressionLerc = 34887
const compressionJpeg2000 = 34712
const compressionJpegXl = 50002
const compressionJpeg = 7
const compressionDeflate = 8
const compressionAdobeDeflate = 32946
const compressionPackBits = 32773
const compressionZstandard = 50000
const compressionWebp = 50001
const compressionAperioJpeg2000Ycbcr = 33003
const compressionAperioJpeg2000Mct = 33005
const compressionSgiLog = 34676
const compressionSgiLog24 = 34677

const unsupportedCompression = (compression: number, operation?: string): ImageError =>
  unsupportedOperation(
    `TIFF compression ${compression} (${tiffCompressionName(compression)}) is unsupported${operation === undefined ? '' : ` for ${operation}`}`,
  )
const sampleFormatUnsigned = 1
const sampleFormatSigned = 2
const sampleFormatFloat = 3
const sampleFormatComplexInt = 5
const sampleFormatComplexFloat = 6
const photometricWhiteIsZero = 0
const photometricBlackIsZero = 1
const photometricRgb = 2
const photometricPalette = 3
const photometricSeparated = 5
const photometricYCbCr = 6
const photometricCieLab = 8
const photometricLogL = 32844
const photometricLogLuv = 32845
const reversedNibbles = Uint8Array.of(0, 8, 4, 12, 2, 10, 6, 14, 1, 9, 5, 13, 3, 11, 7, 15)

interface IfdEntry {
  readonly fieldType: number
  readonly count: number
  readonly inline: Uint8Array
}

interface TiffLayout {
  readonly bigTiff: boolean
  readonly countBytes: 2 | 8
  readonly entryBytes: 12 | 20
  readonly inlineBytes: 4 | 8
  readonly nextOffsetBytes: 4 | 8
}

interface TiffIfd {
  readonly end: number
  readonly offset: number
  readonly entries: ReadonlyMap<number, IfdEntry>
  readonly nextOffset: number
}

const classicTiffLayout: TiffLayout = {
  bigTiff: false,
  countBytes: 2,
  entryBytes: 12,
  inlineBytes: 4,
  nextOffsetBytes: 4,
}

const bigTiffLayout: TiffLayout = {
  bigTiff: true,
  countBytes: 8,
  entryBytes: 20,
  inlineBytes: 8,
  nextOffsetBytes: 8,
}

interface TiffDescription {
  readonly littleEndian: boolean
  readonly width: number
  readonly height: number
  readonly bitsPerSample: Uint32Array
  readonly sampleFormats: Uint32Array
  readonly bitsPerPixel: number
  readonly sampleBitOffsets: Uint32Array
  readonly rowBytes: Uint32Array
  readonly compression: number
  readonly lercAdditionalCompression: 0 | 1 | 2
  readonly group3TwoDimensional: boolean
  readonly photometric: number
  readonly fillOrder: number
  readonly samplesPerPixel: number
  readonly tiled: boolean
  readonly segmentWidth: number
  readonly segmentHeight: number
  readonly segmentsAcross: number
  readonly segmentsDown: number
  readonly segmentsPerPlane: number
  readonly segments: Pick<TiffSegmentTable, 'length' | 'offset' | 'byteCount' | 'ensure'>
  readonly planarConfiguration: number
  readonly predictor: number
  readonly palette: Uint8Array | undefined
  readonly cmykDotRange: Uint32Array | undefined
  readonly ycbcr: YCbCrDescription | undefined
  /** Colors of an old-style JPEG image whose black and white are not 0 and 255. */
  readonly jpegYcbcr: YCbCrColors | undefined
  readonly logLuvEncoding: LogLuvEncoding | undefined
  readonly alphaSample: number | undefined
  readonly associatedAlpha: boolean
  readonly omitExtra: boolean
  readonly orientation: number
  readonly frames: number
  readonly resolutionLevels: number
  readonly pixelFormat: PixelFormat | undefined
  readonly displayRanges: readonly PixelSampleDisplayRange[] | undefined
  readonly colorTransform: RgbIccTransform | undefined
  readonly cmykColorTransform: CmykIccTransform | undefined
  readonly cieLabSamples: 1 | 3 | undefined
  readonly labMatrix: Float64Array | undefined
  readonly iccProfile: Uint8Array | undefined
  /** The profile describes gray samples. */
  readonly grayProfile: boolean
  readonly jpegTables: Uint8Array | undefined
  readonly jpegInterchange: Uint8Array | undefined
  readonly oldJpeg: OldJpegDescription | undefined
  /** GDAL_NODATA of a map file, or 0. Undefined when a segment without data is an error. */
  readonly missingValue: string | undefined
}

interface YCbCrDescription extends YCbCrColors {
  readonly horizontalSubsampling: number
  readonly verticalSubsampling: number
}

interface YCbCrColors {
  readonly lumaRed: number
  readonly lumaGreen: number
  readonly lumaBlue: number
  readonly referenceBlackWhite: Float64Array
}

interface OldJpegDescription {
  readonly quantizationTables: readonly Uint8Array[]
  readonly dcTables: readonly Uint8Array[]
  readonly acTables: readonly Uint8Array[]
  readonly restartInterval: number
  readonly horizontalSampling: Uint8Array
  readonly verticalSampling: Uint8Array
}

interface Region {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

const checkedEnd = (offset: number, length: number, size: number, label: string): number => {
  if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(length) || offset < 0 || length < 0) {
    throw invalidInput(`TIFF ${label} extent is invalid`)
  }
  const end = offset + length
  if (!Number.isSafeInteger(end) || end > size) {
    throw truncatedInput(
      `The TIFF file is cut off at ${label}. Download or copy the whole file and try again.`,
    )
  }
  return end
}

const uint16 = (bytes: Uint8Array, offset: number, littleEndian: boolean): number => {
  if (offset < 0 || offset + 2 > bytes.byteLength) throw truncatedInput('TIFF SHORT is truncated')
  return new DataView(bytes.buffer, bytes.byteOffset + offset, 2).getUint16(0, littleEndian)
}

const uint32 = (bytes: Uint8Array, offset: number, littleEndian: boolean): number => {
  if (offset < 0 || offset + 4 > bytes.byteLength) throw truncatedInput('TIFF LONG is truncated')
  return new DataView(bytes.buffer, bytes.byteOffset + offset, 4).getUint32(0, littleEndian)
}

const uint64 = (
  bytes: Uint8Array,
  offset: number,
  littleEndian: boolean,
  label: string,
): number => {
  if (offset < 0 || offset + 8 > bytes.byteLength)
    throw truncatedInput(`TIFF ${label} is truncated`)
  const value = new DataView(bytes.buffer, bytes.byteOffset + offset, 8).getBigUint64(
    0,
    littleEndian,
  )
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw invalidInput(`TIFF ${label} exceeds the safe integer range`)
  }
  return Number(value)
}

const offsetValue = (
  bytes: Uint8Array,
  offset: number,
  littleEndian: boolean,
  layout: TiffLayout,
  label: string,
): number =>
  layout.bigTiff ? uint64(bytes, offset, littleEndian, label) : uint32(bytes, offset, littleEndian)

const readIfd = async (
  source: ImageSource,
  offset: number,
  littleEndian: boolean,
  layout: TiffLayout,
): Promise<TiffIfd> => {
  checkedEnd(offset, layout.countBytes, source.size, 'IFD header')
  const countBytes = await readExactly(source, offset, layout.countBytes)
  const entryCount = layout.bigTiff
    ? uint64(countBytes, 0, littleEndian, 'IFD entry count')
    : uint16(countBytes, 0, littleEndian)
  if (entryCount > 65_535) throw invalidInput(`TIFF IFD has too many entries: ${entryCount}`)
  const ifdBytes = layout.countBytes + entryCount * layout.entryBytes + layout.nextOffsetBytes
  checkedEnd(offset, ifdBytes, source.size, 'IFD')
  const bytes = await readExactly(source, offset, ifdBytes)
  const entries = new Map<number, IfdEntry>()

  for (let index = 0; index < entryCount; index += 1) {
    const entryOffset = layout.countBytes + index * layout.entryBytes
    const tag = uint16(bytes, entryOffset, littleEndian)
    const fieldType = uint16(bytes, entryOffset + 2, littleEndian)
    const count = layout.bigTiff
      ? uint64(bytes, entryOffset + 4, littleEndian, `tag ${tag} count`)
      : uint32(bytes, entryOffset + 4, littleEndian)
    const valuePosition = entryOffset + (layout.bigTiff ? 12 : 8)
    // Source views expire on the next read, and Buffer.slice() still shares their storage.
    const inline = Uint8Array.from(
      bytes.subarray(valuePosition, valuePosition + layout.inlineBytes),
    )
    if (tag === 0 && fieldType === 0 && count === 0 && inline.every((value) => value === 0))
      continue
    if (entries.has(tag)) throw invalidInput(`TIFF IFD contains duplicate tag ${tag}`)
    entries.set(tag, {
      fieldType,
      count,
      inline,
    })
  }

  const nextPosition = layout.countBytes + entryCount * layout.entryBytes
  return {
    offset,
    end: offset + ifdBytes,
    entries,
    nextOffset: offsetValue(bytes, nextPosition, littleEndian, layout, 'next IFD offset'),
  }
}
const externalValueOffset = (entry: IfdEntry, littleEndian: boolean, tag: number): number =>
  entry.inline.byteLength === 8
    ? uint64(entry.inline, 0, littleEndian, `tag ${tag} offset`)
    : uint32(entry.inline, 0, littleEndian)

const fieldBytes = (fieldType: number): number => {
  if (fieldType === 1) return 1
  if (fieldType === 3) return 2
  if (fieldType === 4 || fieldType === 13) return 4
  if (fieldType === 5 || fieldType === 16 || fieldType === 18) return 8
  throw invalidInput(`TIFF field type ${fieldType} is unsupported for this tag`)
}

const entryBytes = async (
  source: ImageSource,
  entry: IfdEntry,
  littleEndian: boolean,
  tag: number,
  byteLength: number,
): Promise<Uint8Array> => {
  if (byteLength <= entry.inline.byteLength) return entry.inline.subarray(0, byteLength)
  const offset = externalValueOffset(entry, littleEndian, tag)
  checkedEnd(offset, byteLength, source.size, `tag ${tag}`)
  return readExactly(source, offset, byteLength)
}

const entryValues = async (
  source: ImageSource,
  entry: IfdEntry,
  littleEndian: boolean,
  tag: number,
  maximumCount: number,
): Promise<Float64Array> => {
  if (entry.count < 1 || entry.count > maximumCount) {
    throw invalidInput(`TIFF tag ${tag} has invalid count ${entry.count}`)
  }
  const bytesPerValue = fieldBytes(entry.fieldType)
  if (entry.fieldType === 5) throw invalidInput(`TIFF tag ${tag} must contain integer values`)
  const byteLength = entry.count * bytesPerValue
  if (!Number.isSafeInteger(byteLength)) throw invalidInput(`TIFF tag ${tag} is too large`)
  const bytes = await entryBytes(source, entry, littleEndian, tag, byteLength)
  const values = new Float64Array(entry.count)
  for (let index = 0; index < entry.count; index += 1) {
    values[index] = integerFieldValue(
      bytes,
      index * bytesPerValue,
      entry.fieldType,
      littleEndian,
      tag,
    )
  }
  return values
}

const requiredValues = async (
  source: ImageSource,
  ifd: TiffIfd,
  littleEndian: boolean,
  tag: number,
  maximumCount: number,
): Promise<Float64Array> => {
  const entry = ifd.entries.get(tag)
  if (!entry) throw invalidInput(`TIFF required tag ${tag} is missing`)
  return entryValues(source, entry, littleEndian, tag, maximumCount)
}

const segmentTableByteLength = (entry: IfdEntry, tag: number, expectedCount: number): bigint => {
  if (entry.count !== expectedCount) {
    throw invalidInput(`TIFF tag ${tag} must contain ${expectedCount} values`)
  }
  if (entry.fieldType === 5) throw invalidInput(`TIFF tag ${tag} must contain integer values`)
  return BigInt(entry.count) * BigInt(fieldBytes(entry.fieldType))
}

const integerFieldValue = (
  bytes: Uint8Array,
  valueOffset: number,
  fieldType: number,
  littleEndian: boolean,
  tag: number,
): number => {
  if (fieldType === 1) return bytes[valueOffset] ?? 0
  if (fieldType === 3) return uint16(bytes, valueOffset, littleEndian)
  if (fieldType === 4 || fieldType === 13) return uint32(bytes, valueOffset, littleEndian)
  return uint64(bytes, valueOffset, littleEndian, `tag ${tag} value`)
}

/** Bytes of a table of segments that are read at once. */
const segmentTablePartBytes = 1024

class TiffSegmentTable {
  readonly #directory: TiffIfd
  readonly length: number
  readonly #littleEndian: boolean
  readonly #offsetTag: number
  readonly #countTag: number
  readonly #offsetEntry: IfdEntry
  readonly #countEntry: IfdEntry
  readonly #limits: TiffLimits
  readonly #offsets = new Map<number, number>()
  readonly #counts = new Map<number, number>()

  constructor(
    length: number,
    littleEndian: boolean,
    offsetTag: number,
    countTag: number,
    offsetEntry: IfdEntry,
    countEntry: IfdEntry,
    directory: TiffIfd,
    limits: TiffLimits,
  ) {
    this.length = length
    this.#littleEndian = littleEndian
    this.#offsetTag = offsetTag
    this.#countTag = countTag
    this.#offsetEntry = offsetEntry
    this.#countEntry = countEntry
    this.#directory = directory
    this.#limits = limits
  }

  offset(index: number): number {
    const value = this.#offsets.get(index)
    if (value === undefined) throw invalidInput('TIFF segment offset is missing')
    return value
  }

  byteCount(index: number): number {
    const value = this.#counts.get(index)
    if (value === undefined) throw invalidInput('TIFF segment byte count is missing')
    return value
  }

  async ensure(
    source: ImageSource,
    indices: readonly number[],
    options: Readonly<ImageSourceReadOptions> = {},
  ): Promise<void> {
    const needed: number[] = []
    for (const index of indices) {
      if (!Number.isSafeInteger(index) || index < 0 || index >= this.length) {
        throw invalidInput('TIFF segment index is invalid')
      }
      if (!this.#offsets.has(index) || !this.#counts.has(index)) needed.push(index)
    }
    if (needed.length === 0) return
    needed.sort((left, right) => left - right)
    const unique: number[] = []
    for (const index of needed) {
      if (unique[unique.length - 1] !== index) unique.push(index)
    }
    const offsetBytes = fieldBytes(this.#offsetEntry.fieldType)
    const countBytes = fieldBytes(this.#countEntry.fieldType)
    const partEntries = segmentTablePartBytes / offsetBytes
    const wanted = new Set(unique)
    const maxGapEntries = Math.max(1, Math.floor(256 / offsetBytes))
    let start = 0
    while (start < unique.length) {
      let end = start
      while (end + 1 < unique.length) {
        const next = unique[end + 1]
        const current = unique[end]
        if (next === undefined || current === undefined) break
        if (next - current > maxGapEntries) break
        end += 1
      }
      const firstNeeded = unique[start]
      const lastNeeded = unique[end]
      if (firstNeeded === undefined || lastNeeded === undefined) break
      // The tiles beside are often next, so read the table in whole parts.
      const part = Math.min(this.length, lastNeeded + partEntries - (lastNeeded % partEntries))
      const whole = this.#holds(source, part)
      const first = whole ? firstNeeded - (firstNeeded % partEntries) : firstNeeded
      const last = whole ? part - 1 : lastNeeded
      const count = last - first + 1
      const offsets = await this.#readRange(
        source,
        this.#offsetEntry,
        this.#offsetTag,
        first,
        count,
        offsetBytes,
        options,
      )
      const counts = await this.#readRange(
        source,
        this.#countEntry,
        this.#countTag,
        first,
        count,
        countBytes,
        options,
      )
      for (let index = first; index <= last; index += 1) {
        const offset = offsets[index - first]
        const encodedBytes = counts[index - first]
        if (offset === undefined || encodedBytes === undefined) {
          throw invalidInput('TIFF segment table range is truncated')
        }
        // A segment that nobody asked for must not stop the read.
        if (!wanted.has(index) && !this.#fits(source, offset, encodedBytes)) continue
        if (encodedBytes > this.#limits.maxEncodedSegmentBytes) {
          throw limitExceeded(
            `TIFF segment ${index} has ${encodedBytes} encoded bytes; maxEncodedSegmentBytes is ${this.#limits.maxEncodedSegmentBytes}`,
          )
        }
        checkedEnd(offset, encodedBytes, source.size, `segment ${index}`)
        if (
          encodedBytes > 0 &&
          offset < this.#directory.end &&
          offset + encodedBytes > this.#directory.offset
        ) {
          if (!wanted.has(index)) continue
          throw invalidInput(`TIFF segment ${index} overlaps its image directory`)
        }
        this.#offsets.set(index, offset)
        this.#counts.set(index, encodedBytes)
      }
      start = end + 1
    }
  }

  /** Are the first entries of both tables in the file? */
  #holds(source: ImageSource, entries: number) {
    return [
      [this.#offsetEntry, this.#offsetTag] as const,
      [this.#countEntry, this.#countTag] as const,
    ].every(([entry, tag]) => {
      const bytes = fieldBytes(entry.fieldType)
      if (entry.count < entries) return false
      if (entry.count * bytes <= entry.inline.byteLength) return true
      return externalValueOffset(entry, this.#littleEndian, tag) + entries * bytes <= source.size
    })
  }

  #fits(source: ImageSource, offset: number, bytes: number) {
    return bytes <= this.#limits.maxEncodedSegmentBytes && offset + bytes <= source.size
  }

  async #readRange(
    source: ImageSource,
    entry: IfdEntry,
    tag: number,
    start: number,
    count: number,
    bytesPerValue: number,
    options: Readonly<ImageSourceReadOptions>,
  ): Promise<Float64Array> {
    const values = new Float64Array(count)
    const totalBytes = entry.count * bytesPerValue
    const rangeBytes = count * bytesPerValue
    let bytes: Uint8Array
    if (totalBytes <= entry.inline.byteLength) {
      bytes = entry.inline.subarray(start * bytesPerValue, start * bytesPerValue + rangeBytes)
    } else {
      const valueOffset =
        externalValueOffset(entry, this.#littleEndian, tag) + start * bytesPerValue
      bytes = await readTableBytes(
        source,
        valueOffset,
        checkedEnd(valueOffset, rangeBytes, source.size, `tag ${tag}`) - valueOffset,
        options,
      )
    }
    if (bytes.byteLength < rangeBytes) throw invalidInput(`TIFF tag ${tag} range is truncated`)
    for (let index = 0; index < count; index += 1) {
      values[index] = integerFieldValue(
        bytes,
        index * bytesPerValue,
        entry.fieldType,
        this.#littleEndian,
        tag,
      )
    }
    return values
  }
}

const readTableBytes = async (
  source: ImageSource,
  offset: number,
  length: number,
  options: Readonly<ImageSourceReadOptions>,
): Promise<Uint8Array> => {
  const exact = source as ImageSource & {
    readonly readExact?: (
      offset: number,
      length: number,
      options?: Readonly<ImageSourceReadOptions>,
    ) => Promise<Uint8Array>
  }
  if (typeof exact.readExact === 'function') return exact.readExact(offset, length, options)
  return readExactly(source, offset, length, options)
}

const validateSegmentTables = (
  ifd: TiffIfd,
  offsetTag: number,
  byteCountTag: number,
  expectedSegments: number,
  limits: TiffLimits,
): void => {
  const offsets = ifd.entries.get(offsetTag)
  if (!offsets) throw invalidInput(`TIFF required tag ${offsetTag} is missing`)
  const byteCounts = ifd.entries.get(byteCountTag)
  if (!byteCounts) throw invalidInput(`TIFF required tag ${byteCountTag} is missing`)
  const convertedBytes = BigInt(expectedSegments) * 8n
  const offsetPayloadBytes = segmentTableByteLength(offsets, offsetTag, expectedSegments)
  const byteCountPayloadBytes = segmentTableByteLength(byteCounts, byteCountTag, expectedSegments)
  const offsetConversionPeak = offsetPayloadBytes + convertedBytes
  const byteCountConversionPeak = convertedBytes * 2n + byteCountPayloadBytes
  const peak =
    offsetConversionPeak > byteCountConversionPeak ? offsetConversionPeak : byteCountConversionPeak
  if (peak > BigInt(limits.maxSegmentTableBytes)) {
    throw limitExceeded(
      `TIFF segment tables need up to ${peak} bytes; maxSegmentTableBytes is ${limits.maxSegmentTableBytes}`,
    )
  }
}

const optionalValues = async (
  source: ImageSource,
  ifd: TiffIfd,
  littleEndian: boolean,
  tag: number,
  maximumCount: number,
): Promise<Float64Array | undefined> => {
  const entry = ifd.entries.get(tag)
  return entry ? entryValues(source, entry, littleEndian, tag, maximumCount) : undefined
}

// Bytes of one value, by TIFF field type. Zero marks an unassigned type.
const fieldTypeBytes = [0, 1, 1, 2, 4, 8, 1, 1, 2, 4, 8, 4, 8, 4, 0, 0, 8, 8, 8]

const tagFieldBytes = (fieldType: number, tag: number): number => {
  const bytes = fieldTypeBytes[fieldType]
  if (bytes) return bytes
  throw invalidInput(`TIFF tag ${tag} has unsupported field type ${fieldType}`)
}

/** One value of a field that holds plain numbers. Rationals and 64-bit integers are separate. */
const fieldNumber = (
  view: DataView,
  offset: number,
  fieldType: number,
  littleEndian: boolean,
): number | undefined => {
  if (fieldType === 1) return view.getUint8(offset)
  if (fieldType === 3) return view.getUint16(offset, littleEndian)
  if (fieldType === 4 || fieldType === 13) return view.getUint32(offset, littleEndian)
  if (fieldType === 6) return view.getInt8(offset)
  if (fieldType === 8) return view.getInt16(offset, littleEndian)
  if (fieldType === 9) return view.getInt32(offset, littleEndian)
  if (fieldType === 11) return view.getFloat32(offset, littleEndian)
  if (fieldType === 12) return view.getFloat64(offset, littleEndian)
  return undefined
}

const numericOptionalValues = async (
  source: ImageSource,
  ifd: TiffIfd,
  littleEndian: boolean,
  tag: number,
  maximumCount: number,
): Promise<Float64Array | undefined> => {
  const entry = ifd.entries.get(tag)
  if (!entry) return undefined
  if (entry.count < 1 || entry.count > maximumCount) {
    throw invalidInput(`TIFF tag ${tag} has invalid count ${entry.count}`)
  }
  const { fieldType } = entry
  if (![1, 3, 4, 6, 8, 9, 11, 12, 16].includes(fieldType))
    throw invalidInput(`TIFF tag ${tag} has unsupported numeric field type ${fieldType}`)
  const bytesPerValue = tagFieldBytes(fieldType, tag)
  const byteLength = entry.count * bytesPerValue
  const bytes = await entryBytes(source, entry, littleEndian, tag, byteLength)
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const values = new Float64Array(entry.count)
  for (let index = 0; index < entry.count; index += 1) {
    const offset = index * bytesPerValue
    const high = littleEndian ? offset + 4 : offset
    const low = littleEndian ? offset : offset + 4
    values[index] =
      fieldNumber(view, offset, fieldType, littleEndian) ??
      view.getUint32(high, littleEndian) * 4_294_967_296 + view.getUint32(low, littleEndian)
  }
  return values
}

const rationalValues = async (
  source: ImageSource,
  ifd: TiffIfd,
  littleEndian: boolean,
  tag: number,
  expectedCount: number,
): Promise<Float64Array | undefined> => {
  const entry = ifd.entries.get(tag)
  if (!entry) return undefined
  if (entry.fieldType !== 5) throw invalidInput(`TIFF tag ${tag} must use the RATIONAL field type`)
  if (entry.count !== expectedCount) {
    throw invalidInput(`TIFF tag ${tag} must contain ${expectedCount} values`)
  }
  const byteLength = entry.count * 8
  const bytes = await entryBytes(source, entry, littleEndian, tag, byteLength)
  const values = new Float64Array(entry.count)
  for (let index = 0; index < entry.count; index += 1) {
    const numerator = uint32(bytes, index * 8, littleEndian)
    const denominator = uint32(bytes, index * 8 + 4, littleEndian)
    if (denominator === 0) throw invalidInput(`TIFF tag ${tag} has a zero denominator`)
    values[index] = numerator / denominator
  }
  return values
}

const undefinedEntryBytes = async (
  source: ImageSource,
  entry: IfdEntry,
  littleEndian: boolean,
  tag: number,
): Promise<Uint8Array> => {
  if (entry.fieldType !== 7) throw invalidInput(`TIFF tag ${tag} must use the UNDEFINED field type`)
  if (entry.count < 1) throw invalidInput(`TIFF tag ${tag} is empty`)
  if (entry.count > MAX_ICC_PROFILE_BYTES) {
    throw limitExceeded(`TIFF tag ${tag} exceeds 16 MiB`)
  }
  if (entry.count <= entry.inline.byteLength) return entry.inline.subarray(0, entry.count)
  const valueOffset = externalValueOffset(entry, littleEndian, tag)
  return readExactly(
    source,
    valueOffset,
    checkedEnd(valueOffset, entry.count, source.size, `tag ${tag}`) - valueOffset,
  )
}

/** GDAL_NODATA as one number, or 0 when it is absent or not a number. */
const missingSampleText = async (
  source: ImageSource,
  entry: IfdEntry,
  littleEndian: boolean,
): Promise<string> => {
  const bytes = await entryBytes(source, entry, littleEndian, 42113, entry.count).catch((error) => {
    // A damaged tag matters only for missing segments, so it is no reason to refuse the file.
    if (error instanceof ImageError) return new Uint8Array()
    throw error
  })
  const text = new TextDecoder().decode(bytes).split('\0', 1)[0]?.trim()
  return text && (/^nan$/i.test(text) || !Number.isNaN(Number(text))) ? text : '0'
}

const singleValue = async (
  source: ImageSource,
  ifd: TiffIfd,
  littleEndian: boolean,
  tag: number,
  fallback?: number,
): Promise<number> => {
  const values = await optionalValues(source, ifd, littleEndian, tag, 1)
  const value = values?.[0] ?? fallback
  if (value === undefined) throw invalidInput(`TIFF required tag ${tag} is missing`)
  return value
}

interface TiffIfdGraph {
  readonly littleEndian: boolean
  readonly layout: TiffLayout
  readonly topLevel: readonly TiffIfd[]
  /** Index of each page in the physical chain. Smaller copies can follow it. */
  readonly frameStarts: readonly number[]
  readonly directories: ReadonlyMap<number, TiffIfd>
  readonly descendants: ReadonlyMap<number, readonly TiffIfd[]>
}

interface SelectedTiffIfd {
  readonly ifd: TiffIfd
  readonly frames: number
  readonly resolutionLevels: number
}

const subIfdOffsets = async (
  source: ImageSource,
  ifd: TiffIfd,
  littleEndian: boolean,
  maximumCount: number,
): Promise<Float64Array> => {
  const entry = ifd.entries.get(330)
  if (!entry) return new Float64Array()
  if (
    entry.fieldType !== 4 &&
    entry.fieldType !== 13 &&
    entry.fieldType !== 16 &&
    entry.fieldType !== 18
  ) {
    throw invalidInput('TIFF SubIFDs must contain IFD offsets')
  }
  return entryValues(source, entry, littleEndian, 330, maximumCount)
}

/** An overview shrinks the page alike on both sides and keeps its sample layout. */
async function followsPage(
  source: ImageSource,
  littleEndian: boolean,
  root: TiffIfd,
  previous: TiffIfd,
  current: TiffIfd,
) {
  const value = (ifd: TiffIfd, tag: number, fallback?: number) =>
    singleValue(source, ifd, littleEndian, tag, fallback)
  try {
    const type = await readPublicTag(source, current, littleEndian, 254, { maxBytes: 16 })
    if (type?.kind !== 'numbers' || !((type.values[0] ?? 0) & 1)) return false
    const [width, height] = [await value(current, 256), await value(current, 257)]
    const [across, down] = [await value(root, 256), await value(root, 257)]
    const [w, h] = [await value(previous, 256), await value(previous, 257)]
    // Sides are rounded, by some scanners to whole tiles. A label of a slide has another shape
    // and is a page of its own.
    const more = 2 + (await value(current, 322, 0))
    const higher = 2 + (await value(current, 323, 0))
    return (
      (width < w || (width === 1 && w === 1 && height < h)) &&
      (height < h || (height === 1 && h === 1)) &&
      Math.abs(width * down - height * across) <= more * down + higher * across &&
      (await value(current, 277, 1)) === (await value(root, 277, 1)) &&
      (await value(current, 262)) === (await value(root, 262)) &&
      ((await value(current, 284, 1)) === 2) === ((await value(root, 284, 1)) === 2)
    )
  } catch (error) {
    // A damaged directory is still a page. Report its error when it is selected.
    if (error instanceof ImageError) return false
    throw error
  }
}

const readTiffIfdGraph = async (
  source: ImageSource,
  limits: ImageLimits,
): Promise<TiffIfdGraph> => {
  if (source.size < 8)
    throw truncatedInput('The TIFF header is cut off. Copy the whole file and try again.')
  const header = await readExactly(source, 0, Math.min(source.size, 16))
  if (!isTiff(header)) throw invalidInput('TIFF byte order or version is invalid')
  const littleEndian = header[0] === 0x49
  const version = uint16(header, 2, littleEndian)
  const layout = version === 43 ? bigTiffLayout : classicTiffLayout
  if (layout.bigTiff) {
    if (header.byteLength < 16)
      throw truncatedInput('The BigTIFF header is cut off. Copy the whole file and try again.')
    if (uint16(header, 4, littleEndian) !== 8 || uint16(header, 6, littleEndian) !== 0) {
      throw invalidInput('BigTIFF offset size or reserved field is invalid')
    }
  }
  const minimumIfdOffset = layout.bigTiff ? 16 : 8
  const firstIfdOffset = layout.bigTiff
    ? uint64(header, 8, littleEndian, 'first IFD offset')
    : uint32(header, 4, littleEndian)
  if (firstIfdOffset < minimumIfdOffset) throw invalidInput('TIFF first IFD offset is invalid')

  const topLevel: TiffIfd[] = []
  const directories = new Map<number, TiffIfd>()
  const topLevelOffsets = new Set<number>()
  let nextOffset = firstIfdOffset
  while (nextOffset !== 0) {
    if (nextOffset < minimumIfdOffset) throw invalidInput('TIFF IFD offset is invalid')
    if (topLevelOffsets.has(nextOffset)) {
      throw invalidInput('TIFF top-level IFD chain contains a loop')
    }
    if (directories.size >= limits.maxFrames) {
      throw limitExceeded(`TIFF image directory count exceeds maxFrames ${limits.maxFrames}`)
    }
    const ifd = await readIfd(source, nextOffset, littleEndian, layout)
    directories.set(nextOffset, ifd)
    topLevelOffsets.add(nextOffset)
    topLevel.push(ifd)
    nextOffset = ifd.nextOffset
  }

  const descendants = new Map<number, readonly TiffIfd[]>()
  for (const root of topLevel) {
    const levels: TiffIfd[] = []
    const active = new Set<number>([root.offset])
    const reachable = new Set<number>()
    const visit = async (offset: number): Promise<void> => {
      if (offset < minimumIfdOffset) throw invalidInput('TIFF SubIFD offset is invalid')
      if (active.has(offset)) throw invalidInput('TIFF SubIFD graph contains a loop')
      if (reachable.has(offset)) return
      let ifd = directories.get(offset)
      if (!ifd) {
        if (directories.size >= limits.maxFrames) {
          throw limitExceeded(`TIFF image directory count exceeds maxFrames ${limits.maxFrames}`)
        }
        ifd = await readIfd(source, offset, littleEndian, layout)
        directories.set(offset, ifd)
      }
      active.add(offset)
      reachable.add(offset)
      levels.push(ifd)
      const childOffsets = await subIfdOffsets(source, ifd, littleEndian, limits.maxFrames)
      for (const childOffset of childOffsets) await visit(childOffset)
      if (ifd.nextOffset !== 0) await visit(ifd.nextOffset)
      active.delete(offset)
    }
    const offsets = await subIfdOffsets(source, root, littleEndian, limits.maxFrames)
    for (const offset of offsets) await visit(offset)
    descendants.set(root.offset, levels)
  }
  // Some writers put the levels after the page instead of in SubIFDs.
  const frameStarts: number[] = []
  let root: TiffIfd | undefined
  for (const [index, current] of topLevel.entries()) {
    const previous = topLevel[index - 1]
    if (
      previous &&
      root &&
      !descendants.get(root.offset)?.length &&
      current.entries.has(254) &&
      (await followsPage(source, littleEndian, root, previous, current))
    )
      continue
    root = current
    frameStarts.push(index)
  }
  return {
    littleEndian,
    layout,
    topLevel,
    directories,
    descendants,
    frameStarts: Object.freeze(frameStarts),
  }
}

const openGraphs = new WeakMap<object, TiffIfdGraph>()

/** Each page of an open file needs the list of all pages. Read that list once. */
const tiffGraph = async (source: ImageSource, limits: ImageLimits): Promise<TiffIfdGraph> => {
  const file = openFileOf(source)
  const known = file && openGraphs.get(file)
  if (known) {
    if (known.directories.size > limits.maxFrames)
      throw limitExceeded(`TIFF image directory count exceeds maxFrames ${limits.maxFrames}`)
    return known
  }
  const graph = await readTiffIfdGraph(source, limits)
  if (file) openGraphs.set(file, graph)
  return graph
}

/** A scan needs only the selected page's decoder. Leave maps, pyramids, extra
 * channels and calibration profiles to the reader that understands them. */
const scanTags = new Set([
  256, 257, 258, 259, 262, 266, 269, 271, 272, 273, 274, 277, 278, 279, 282, 283, 284, 285, 292,
  293, 296, 297, 305, 306, 315, 317, 322, 323, 324, 325, 339, 347, 34675,
])

interface Scan {
  readonly picture: boolean
  readonly mixed: boolean
  readonly dpi: boolean
  readonly reusable: boolean
  readonly channels: number
}

// Blobs are immutable. Never share directories across opens of mutable bytes or paths.
// Keep at most 1024 plain directories per live Blob, with only the tags above.
const scans = new WeakMap<Blob, { graph: TiffIfdGraph; scan: Scan }>()

export async function tiffScan(source: ImageSource, blob?: Blob): Promise<Scan | undefined> {
  const key = openFileOf(source)
  const known = blob && scans.get(blob)
  if (known && key) {
    openGraphs.set(key, known.graph)
    return known.scan
  }
  const graph = await tiffGraph(source, resolveLimits({ maxFrames: 16_384 }))
  const { topLevel, littleEndian } = graph
  if (topLevel.length < 2) return
  let first: string | undefined
  let mixed = false
  let bilevel = false
  let deep = false
  let channels = 0
  let dpi = false
  let described = false
  for (const page of topLevel) {
    for (const tag of page.entries.keys()) {
      if (tag === 270) described = true
      else if (!scanTags.has(tag)) return
    }
    const samples = await singleValue(source, page, littleEndian, 277, 1)
    const color = await singleValue(source, page, littleEndian, 262)
    if (!(color <= 1 && samples === 1) && !(color === 2 && samples === 3)) return
    const depths = await optionalValues(source, page, littleEndian, 258, samples)
    const bits = depths?.[0] ?? 1
    if (bits !== 8 && bits !== 16 && !(bits === 1 && samples === 1)) return
    deep ||= bits === 16
    const formats = await optionalValues(source, page, littleEndian, 339, samples)
    if (depths && depths.length !== 1 && depths.length !== samples) return
    if (formats && formats.length !== 1 && formats.length !== samples) return
    if (depths?.some((n) => n !== bits) || formats?.some((n) => n !== 1)) return
    const width = await singleValue(source, page, littleEndian, 256)
    const height = await singleValue(source, page, littleEndian, 257)
    const planar = await singleValue(source, page, littleEndian, 284, 1)
    const key = `${width},${height},${bits},${color},${planar}`
    first ??= key
    mixed ||= first !== key
    bilevel ||= bits === 1
    dpi ||= page.entries.has(282) || page.entries.has(283)
    channels = samples
  }
  // Keep existing dataset addresses for series that the native reader already opens.
  const reusable = blob !== undefined && topLevel.length <= 1024
  const scan = {
    picture: !described && !deep && (!mixed || bilevel),
    mixed,
    channels,
    dpi,
    reusable,
  }
  if (reusable) scans.set(blob, { graph, scan })
  return scan
}

export async function tiffPageSizes(source: ImageSource, count: number) {
  const { topLevel, frameStarts, littleEndian } = await tiffGraph(
    source,
    resolveLimits({ maxFrames: 16_384 }),
  )
  const sizes = []
  for (const [frame, start] of frameStarts.slice(0, count).entries()) {
    const page = topLevel[start]
    if (!page) continue
    const width = await singleValue(source, page, littleEndian, 256)
    const height = await singleValue(source, page, littleEndian, 257)
    const orientation = await singleValue(source, page, littleEndian, 274, 1)
    const swap = orientation >= 5 && orientation <= 8
    const bits = await optionalValues(source, page, littleEndian, 258, 65535)
    if (!width || !height) throw invalidInput('A TIFF page has no width or height.')
    sizes.push({
      frame,
      width: swap ? height : width,
      height: swap ? width : height,
      bitDepth: bits?.[0] ?? 1,
    })
  }
  return sizes
}

export async function heldTiffTags(source: ImageSource, frame: number, signal?: AbortSignal) {
  const graph = await tiffGraph(
    bindImageSourceSignal(source, signal),
    resolveLimits({ maxFrames: 16_384 }),
  )
  const tags = graph.topLevel[graph.frameStarts[frame] ?? -1]?.entries
  const has = (tag: number) => tags?.has(tag) === true
  return { exif: has(34665) || has(34853), icc: has(34675), xmp: has(700), position: has(34853) }
}

const selectTiffIfd = async (
  source: ImageSource,
  graph: TiffIfdGraph,
  options: Readonly<DecoderOptions>,
): Promise<SelectedTiffIfd> => {
  const frame = options.frame ?? 0
  const resolutionLevel = options.resolutionLevel ?? 0
  if (!Number.isSafeInteger(frame) || frame < 0) {
    throw invalidInput('TIFF frame must be a non-negative safe integer')
  }
  if (!Number.isSafeInteger(resolutionLevel) || resolutionLevel < 0) {
    throw invalidInput('TIFF resolutionLevel must be a non-negative safe integer')
  }
  const start = graph.frameStarts[frame] ?? -1
  const root = graph.topLevel[start]
  if (!root) {
    throw invalidInput(`TIFF frame ${frame} is outside the ${graph.frameStarts.length}-frame image`)
  }
  const rootWidth = await singleValue(source, root, graph.littleEndian, 256)
  const rootHeight = await singleValue(source, root, graph.littleEndian, 257)
  const reduced: { readonly ifd: TiffIfd; readonly pixels: bigint }[] = []
  for (const candidate of graph.descendants.get(root.offset) ?? []) {
    const width = await singleValue(source, candidate, graph.littleEndian, 256)
    const height = await singleValue(source, candidate, graph.littleEndian, 257)
    const newSubfileType = await singleValue(source, candidate, graph.littleEndian, 254, 0)
    const isMask = (newSubfileType & 4) !== 0
    const isReduced =
      (newSubfileType & 1) !== 0 ||
      (width <= rootWidth && height <= rootHeight && (width < rootWidth || height < rootHeight))
    if (!isMask && isReduced) {
      reduced.push({ ifd: candidate, pixels: BigInt(width) * BigInt(height) })
    }
  }
  reduced.sort((left, right) =>
    left.pixels === right.pixels ? 0 : left.pixels > right.pixels ? -1 : 1,
  )
  const levels = reduced.length
    ? [root, ...reduced.map((level) => level.ifd)]
    : graph.topLevel.slice(start, graph.frameStarts[frame + 1])
  const ifd = levels[resolutionLevel]
  if (!ifd) {
    throw invalidInput(
      `TIFF resolutionLevel ${resolutionLevel} is outside the ${levels.length}-level frame ${frame}`,
    )
  }
  return {
    ifd,
    frames: graph.frameStarts.length,
    resolutionLevels: levels.length,
  }
}

const paletteFor = async (
  source: ImageSource,
  ifd: TiffIfd,
  littleEndian: boolean,
  bitDepth: number,
): Promise<Uint8Array> => {
  const colors = 2 ** bitDepth
  const values = await requiredValues(source, ifd, littleEndian, 320, colors * 3)
  if (values.length !== colors * 3) {
    throw invalidInput(`TIFF color map must contain ${colors * 3} entries`)
  }
  const palette = new Uint8Array(colors * 3)
  // The high byte gives 8-bit colors back when they were stored as v * 257 or as v * 256.
  // Some writers store plain 8-bit values instead, so a map without any larger entry is taken as is.
  const shift = values.some((value) => value > 255) ? 8 : 0
  for (let index = 0; index < colors; index += 1) {
    palette[index * 3] = (values[index] ?? 0) >> shift
    palette[index * 3 + 1] = (values[colors + index] ?? 0) >> shift
    palette[index * 3 + 2] = (values[colors * 2 + index] ?? 0) >> shift
  }
  return palette
}

const oldJpegFixedTables = async (
  source: ImageSource,
  offsets: Float64Array,
  bytesPerTable: number,
  label: string,
): Promise<readonly Uint8Array[]> => {
  const tables: Uint8Array[] = []
  for (let index = 0; index < offsets.length; index += 1) {
    const offset = offsets[index]
    if (offset === undefined) throw invalidInput(`TIFF ${label} table offset is missing`)
    checkedEnd(offset, bytesPerTable, source.size, `${label} table ${index}`)
    tables.push(Uint8Array.from(await readExactly(source, offset, bytesPerTable)))
  }
  return tables
}

const oldJpegHuffmanTables = async (
  source: ImageSource,
  offsets: Float64Array,
  label: string,
): Promise<readonly Uint8Array[]> => {
  const tables: Uint8Array[] = []
  for (let index = 0; index < offsets.length; index += 1) {
    const offset = offsets[index]
    if (offset === undefined) throw invalidInput(`TIFF ${label} table offset is missing`)
    checkedEnd(offset, 16, source.size, `${label} table ${index}`)
    const counts = await readExactly(source, offset, 16)
    let values = 0
    for (const count of counts) values += count
    if (values < 1 || values > 256) throw invalidInput(`TIFF ${label} table ${index} is invalid`)
    const byteLength = 16 + values
    checkedEnd(offset, byteLength, source.size, `${label} table ${index}`)
    tables.push(Uint8Array.from(await readExactly(source, offset, byteLength)))
  }
  return tables
}

const describeOldJpeg = async (
  source: ImageSource,
  ifd: TiffIfd,
  littleEndian: boolean,
  samplesPerPixel: number,
  photometric: number,
): Promise<OldJpegDescription | undefined> => {
  const quantizationOffsets = await optionalValues(source, ifd, littleEndian, 519, samplesPerPixel)
  const dcOffsets = await optionalValues(source, ifd, littleEndian, 520, samplesPerPixel)
  const acOffsets = await optionalValues(source, ifd, littleEndian, 521, samplesPerPixel)
  if (!quantizationOffsets && !dcOffsets && !acOffsets) return undefined
  if (
    quantizationOffsets?.length !== samplesPerPixel ||
    dcOffsets?.length !== samplesPerPixel ||
    acOffsets?.length !== samplesPerPixel
  ) {
    throw invalidInput('TIFF old-style JPEG requires Q, DC, and AC tables for every component')
  }
  const process = await singleValue(source, ifd, littleEndian, 512)
  if (process !== 1) {
    throw unsupportedOperation(`TIFF old-style JPEG process ${process} is unsupported`)
  }
  const restartInterval = await singleValue(source, ifd, littleEndian, 515, 0)
  if (!Number.isSafeInteger(restartInterval) || restartInterval < 0 || restartInterval > 65_535) {
    throw invalidInput('TIFF JPEGRestartInterval is invalid')
  }
  const horizontalSampling = new Uint8Array(samplesPerPixel).fill(1)
  const verticalSampling = new Uint8Array(samplesPerPixel).fill(1)
  if (photometric === photometricYCbCr) {
    const subsampling =
      (await optionalValues(source, ifd, littleEndian, 530, 2)) ?? Float64Array.of(2, 2)
    if (
      subsampling.length !== 2 ||
      ![1, 2, 4].includes(subsampling[0] ?? 0) ||
      ![1, 2, 4].includes(subsampling[1] ?? 0)
    ) {
      throw unsupportedOperation('TIFF old-style JPEG subsampling factors are unsupported')
    }
    horizontalSampling[0] = subsampling[0] ?? 1
    verticalSampling[0] = subsampling[1] ?? 1
  }
  return {
    quantizationTables: await oldJpegFixedTables(source, quantizationOffsets, 64, 'JPEGQTables'),
    dcTables: await oldJpegHuffmanTables(source, dcOffsets, 'JPEGDCTables'),
    acTables: await oldJpegHuffmanTables(source, acOffsets, 'JPEGACTables'),
    restartInterval,
    horizontalSampling,
    verticalSampling,
  }
}

type TiffDescriptionMode = 'pixels' | 'raster'

const validateSampleDepths = (bits: Float64Array, formats: Float64Array): void => {
  if (bits[0] === 128 && formats[0] === sampleFormatComplexFloat)
    throw unsupportedOperation('Complex TIFF float64 components are unsupported')
  if (bits.some((n) => !Number.isSafeInteger(n) || n < 1 || n > 64))
    throw invalidInput('TIFF BitsPerSample contains an invalid value')
}

const jpegBlackWhite = [0, 255, 128, 255, 128, 255]

const ycbcrColors = async (
  source: ImageSource,
  ifd: TiffIfd,
  littleEndian: boolean,
): Promise<YCbCrColors> => {
  const coefficients =
    (await rationalValues(source, ifd, littleEndian, 529, 3)) ??
    Float64Array.of(0.299, 0.587, 0.114)
  // Files from before TIFF 6.0 store whole numbers here.
  const referenceBlackWhite =
    (ifd.entries.get(532)?.fieldType === 5
      ? await rationalValues(source, ifd, littleEndian, 532, 6)
      : await optionalValues(source, ifd, littleEndian, 532, 6)) ??
    Float64Array.from(jpegBlackWhite)
  const lumaRed = coefficients[0] ?? 0
  const lumaGreen = coefficients[1] ?? 0
  const lumaBlue = coefficients[2] ?? 0
  if (
    lumaRed <= 0 ||
    lumaGreen <= 0 ||
    lumaBlue <= 0 ||
    Math.abs(lumaRed + lumaGreen + lumaBlue - 1) > 0.001
  ) {
    throw invalidInput('TIFF YCbCrCoefficients are invalid')
  }
  if (referenceBlackWhite.length !== 6)
    throw invalidInput('TIFF ReferenceBlackWhite must contain 6 values')
  for (let pair = 0; pair < 3; pair += 1) {
    if ((referenceBlackWhite[pair * 2 + 1] ?? 0) <= (referenceBlackWhite[pair * 2] ?? 0)) {
      throw invalidInput('TIFF ReferenceBlackWhite range is invalid')
    }
  }
  return { lumaRed, lumaGreen, lumaBlue, referenceBlackWhite }
}

const describeTiffIfd = async (
  source: ImageSource,
  limits: TiffLimits,
  graph: TiffIfdGraph,
  selected: SelectedTiffIfd,
  options: Readonly<DecoderOptions>,
  mode: TiffDescriptionMode,
  lazyFullImage = false,
  display = false,
): Promise<TiffDescription> => {
  const { ifd, frames, resolutionLevels } = selected
  const { littleEndian } = graph
  const width = await singleValue(source, ifd, littleEndian, 256)
  const height = await singleValue(source, ifd, littleEndian, 257)
  if (lazyFullImage) {
    validateImageDimensions(width, height, 1, { ...limits, maxDecodedBytes: limits.maxPixels }, 1)
  } else {
    validateImageDimensions(width, height, 1, limits)
  }

  let samplesPerPixel = await singleValue(source, ifd, littleEndian, 277, 1)
  const maximumSamples = mode === 'raster' ? 65_535 : 5
  if (
    !Number.isSafeInteger(samplesPerPixel) ||
    samplesPerPixel < 1 ||
    samplesPerPixel > maximumSamples
  ) {
    throw unsupportedOperation(`TIFF SamplesPerPixel ${samplesPerPixel} is unsupported`)
  }
  const rawBits =
    (await optionalValues(source, ifd, littleEndian, 258, samplesPerPixel)) ?? Float64Array.of(1)
  let rawSampleFormats =
    (await optionalValues(source, ifd, littleEndian, 339, samplesPerPixel)) ??
    Float64Array.of(sampleFormatUnsigned)
  validateSampleDepths(rawBits, rawSampleFormats)
  let bitsPerSample =
    rawBits.length === 1 && samplesPerPixel > 1
      ? new Uint32Array(samplesPerPixel).fill(rawBits[0] ?? 1)
      : Uint32Array.from(rawBits)
  if (bitsPerSample.length !== samplesPerPixel) {
    throw invalidInput('TIFF BitsPerSample count does not match SamplesPerPixel')
  }

  const complexInt = rawSampleFormats[0] === sampleFormatComplexInt
  const complex = complexInt || rawSampleFormats[0] === sampleFormatComplexFloat
  if (complex) {
    if (
      mode !== 'raster' ||
      samplesPerPixel !== 1 ||
      bitsPerSample[0] !== (complexInt ? 32 : 64) ||
      graph.layout.bigTiff ||
      graph.directories.size !== 1 ||
      ifd.entries.has(338) ||
      ifd.entries.has(42112) ||
      ifd.entries.has(42113) ||
      (await singleValue(source, ifd, littleEndian, 254, 0)) !== 0
    )
      throw unsupportedOperation('Expected one unmasked complex int16 or float32 TIFF raster')
    // A complex sample counts as one TIFF sample. Split it only in the
    // decoder layout so endian conversion operates on each half separately.
    // TiffDirectory still exposes the original tag values.
    samplesPerPixel = 2
    bitsPerSample = new Uint32Array(2).fill(complexInt ? 16 : 32)
    rawSampleFormats = Float64Array.of(complexInt ? sampleFormatSigned : sampleFormatFloat)
  }
  if (
    rawSampleFormats.some(
      (format) =>
        !Number.isSafeInteger(format) ||
        (format !== sampleFormatUnsigned &&
          format !== sampleFormatSigned &&
          format !== sampleFormatFloat),
    )
  ) {
    throw unsupportedOperation('TIFF SampleFormat contains an unsupported value')
  }
  const sampleFormats =
    rawSampleFormats.length === 1 && samplesPerPixel > 1
      ? new Uint32Array(samplesPerPixel).fill(rawSampleFormats[0] ?? sampleFormatUnsigned)
      : Uint32Array.from(rawSampleFormats)
  if (sampleFormats.length !== samplesPerPixel) {
    throw invalidInput('TIFF SampleFormat count does not match SamplesPerPixel')
  }
  const baseSampleFormat = sampleFormats[0] ?? sampleFormatUnsigned
  if (sampleFormats.some((format) => format !== baseSampleFormat)) {
    throw unsupportedOperation('TIFF mixed sample formats are unsupported')
  }

  const compression = await singleValue(source, ifd, littleEndian, 259, compressionNone)
  const rawLercParameters =
    compression === compressionLerc
      ? await optionalValues(source, ifd, littleEndian, 50674, 2)
      : undefined
  if (
    compression === compressionLerc &&
    (rawLercParameters === undefined ||
      rawLercParameters.length !== 2 ||
      !Number.isSafeInteger(rawLercParameters[0]) ||
      (rawLercParameters[0] ?? 0) < 2 ||
      (rawLercParameters[0] ?? 0) > 6)
  ) {
    throw invalidInput('TIFF LercParameters must declare a supported LERC2 version')
  }
  const rawLercAdditionalCompression = rawLercParameters?.[1] ?? 0
  if (
    rawLercAdditionalCompression !== 0 &&
    rawLercAdditionalCompression !== 1 &&
    rawLercAdditionalCompression !== 2
  ) {
    throw invalidInput('TIFF LERC additional compression is invalid')
  }
  const lercAdditionalCompression = rawLercAdditionalCompression
  const compressionCapability = tiffCompressionCapability(compression)
  if (
    compressionCapability === undefined ||
    compressionCapability.decodeSupport === 'unsupported'
  ) {
    throw unsupportedCompression(compression)
  }
  // Reject here so metadata probes do not report segments that cannot be decoded.
  if (compression === compressionJpegXl && limits.openJpegXlSequence === undefined) {
    throw unsupportedOperation('TIFF JPEG XL requires openJpegXlSequence from purejsimage/jpegxl')
  }
  const byteRasterCompression =
    compression === compressionNone ||
    compression === compressionLzw ||
    compression === compressionDeflate ||
    compression === compressionAdobeDeflate ||
    compression === compressionZstandard ||
    compression === compressionPackBits ||
    compression === compressionLerc ||
    compression === compressionJpeg2000 ||
    compression === compressionJpegXl ||
    compression === compressionJpeg ||
    (compression === compressionWebp && limits.webpCodec !== undefined)
  const faxCompression =
    compression === compressionCcittModifiedHuffman ||
    compression === compressionCcittGroup3 ||
    compression === compressionCcittGroup4
  if (mode === 'raster' && !byteRasterCompression && !faxCompression) {
    throw unsupportedCompression(compression, 'native raster decoding')
  }
  const photometric = await singleValue(source, ifd, littleEndian, 262)
  if (
    mode === 'pixels' &&
    photometric !== photometricWhiteIsZero &&
    photometric !== photometricBlackIsZero &&
    photometric !== photometricRgb &&
    photometric !== photometricPalette &&
    photometric !== photometricSeparated &&
    photometric !== photometricYCbCr &&
    photometric !== photometricCieLab &&
    photometric !== photometricLogL &&
    photometric !== photometricLogLuv
  ) {
    throw unsupportedOperation(`TIFF photometric interpretation ${photometric} is unsupported`)
  }
  const baseSamples =
    mode === 'raster'
      ? samplesPerPixel
      : photometric === photometricCieLab
        ? samplesPerPixel <= 2
          ? 1
          : 3
        : photometric === photometricRgb ||
            photometric === photometricYCbCr ||
            photometric === photometricLogLuv
          ? 3
          : photometric === photometricSeparated
            ? 4
            : 1
  if (mode === 'pixels' && (samplesPerPixel < baseSamples || samplesPerPixel > baseSamples + 1)) {
    throw unsupportedOperation('TIFF supports at most one alpha sample')
  }
  const extra = mode === 'pixels' && samplesPerPixel === baseSamples + 1
  const extraSamples =
    mode === 'pixels'
      ? ((await optionalValues(source, ifd, littleEndian, 338, samplesPerPixel - baseSamples)) ??
        new Uint32Array())
      : new Uint32Array()
  if (
    mode === 'pixels' &&
    (extraSamples.length > 1 ||
      extraSamples.some((value) => value !== 0 && value !== 1 && value !== 2))
  ) {
    throw unsupportedOperation('TIFF extra sample metadata is unsupported')
  }
  // A fourth scanner band is not opacity. Keep the codec's original layout
  // for direct callers. Only the picture used by inspect and convert omits it.
  const omitExtra =
    display &&
    extra &&
    (extraSamples[0] ?? 0) === 0 &&
    (photometric === photometricRgb || photometric === photometricSeparated) &&
    baseSampleFormat === sampleFormatUnsigned &&
    (bitsPerSample[0] === 8 || bitsPerSample[0] === 16)
  const alphaSample = extra && !omitExtra ? baseSamples : undefined
  if (mode === 'pixels' && extraSamples.length > 0 && !extra) {
    throw invalidInput('TIFF ExtraSamples does not match SamplesPerPixel')
  }
  if (mode === 'pixels' && baseSampleFormat !== sampleFormatUnsigned && alphaSample !== undefined) {
    throw unsupportedOperation('TIFF signed or floating-point alpha samples are unsupported')
  }
  if (mode === 'pixels' && photometric === photometricCieLab && extraSamples[0] === 1) {
    throw unsupportedOperation('TIFF CIELab associated alpha is unsupported')
  }
  if (mode === 'pixels' && photometric === photometricCieLab && !byteRasterCompression) {
    throw unsupportedOperation(
      'TIFF CIELab decoding supports uncompressed, PackBits, LZW, and Deflate segments',
    )
  }
  const logLuvPhotometric = photometric === photometricLogL || photometric === photometricLogLuv
  if (
    mode === 'pixels' &&
    baseSampleFormat !== sampleFormatUnsigned &&
    !logLuvPhotometric &&
    photometric !== photometricWhiteIsZero &&
    photometric !== photometricBlackIsZero &&
    photometric !== photometricRgb &&
    photometric !== photometricSeparated
  ) {
    throw unsupportedOperation(
      'TIFF signed or floating-point decoding supports only grayscale, RGB, CMYK, and LogLuv photometrics',
    )
  }

  const baseBitDepth = bitsPerSample[0] ?? 0
  const uniformBitDepth = bitsPerSample.every((bits) => bits === baseBitDepth)
  if (!uniformBitDepth) {
    throw unsupportedOperation('TIFF decoding requires uniform sample depths')
  }
  const logLuvEncoding: LogLuvEncoding | undefined =
    mode === 'raster'
      ? undefined
      : photometric === photometricLogL
        ? 'logl16'
        : photometric === photometricLogLuv
          ? compression === compressionSgiLog24
            ? 'logluv24'
            : 'logluv32'
          : undefined
  if (logLuvEncoding) {
    const validCompression =
      compression === compressionSgiLog ||
      (compression === compressionSgiLog24 && photometric === photometricLogLuv)
    if (
      !validCompression ||
      baseSampleFormat !== sampleFormatSigned ||
      baseBitDepth !== 16 ||
      samplesPerPixel !== baseSamples ||
      alphaSample !== undefined
    ) {
      throw unsupportedOperation(
        'TIFF LogLuv decoding requires signed 16-bit LogL or chunky three-sample LogLuv data with SGILog compression',
      )
    }
  } else if (compression === compressionSgiLog || compression === compressionSgiLog24) {
    throw unsupportedOperation('TIFF SGILog compression requires LogL or LogLuv photometric data')
  }
  const packedGray =
    samplesPerPixel === 1 &&
    (photometric === photometricWhiteIsZero || photometric === photometricBlackIsZero) &&
    baseBitDepth > 1 &&
    baseBitDepth < 16
  if (mode === 'raster') {
    const validRasterDepth =
      baseSampleFormat === sampleFormatUnsigned
        ? [8, 16, 32, 64].includes(baseBitDepth) ||
          (baseBitDepth === 1 &&
            samplesPerPixel === 1 &&
            (photometric === photometricBlackIsZero || photometric === photometricWhiteIsZero))
        : baseSampleFormat === sampleFormatSigned
          ? [8, 16, 32, 64].includes(baseBitDepth)
          : [16, 32, 64].includes(baseBitDepth)
    if (!validRasterDepth) {
      throw unsupportedOperation(
        `TIFF raster decoding does not support SampleFormat ${baseSampleFormat} with ${baseBitDepth}-bit samples`,
      )
    }
  } else if (logLuvEncoding) {
    // SGILog defines its own signed logarithmic sample representation.
  } else if (baseSampleFormat === sampleFormatUnsigned) {
    if (photometric === photometricRgb || photometric === photometricSeparated) {
      const supportedColorDepth =
        photometric === photometricRgb
          ? [2, 4, 8, 10, 12, 14, 16, 24, 32, 64].includes(baseBitDepth)
          : baseBitDepth === 8 || baseBitDepth === 16
      if (!supportedColorDepth) {
        throw unsupportedOperation('TIFF color decoding requires supported unsigned sample depths')
      }
    } else if (photometric === photometricYCbCr) {
      if (baseBitDepth !== 8) {
        throw unsupportedOperation('TIFF YCbCr decoding requires 8-bit samples')
      }
    } else if (photometric === photometricCieLab) {
      if (baseBitDepth !== 8) {
        throw unsupportedOperation('TIFF CIELab decoding requires unsigned 8-bit samples')
      }
    } else if (photometric === photometricPalette) {
      if (![1, 2, 4, 8, 16].includes(baseBitDepth)) {
        throw unsupportedOperation(`TIFF ${baseBitDepth}-bit palette data is unsupported`)
      }
    } else if (!packedGray && ![1, 2, 4, 6, 8, 10, 12, 14, 16, 24, 32, 64].includes(baseBitDepth)) {
      throw unsupportedOperation(`TIFF ${baseBitDepth}-bit grayscale data is unsupported`)
    }
  } else if (baseSampleFormat === sampleFormatSigned) {
    if (baseBitDepth !== 8 && baseBitDepth !== 16) {
      throw unsupportedOperation(
        'TIFF signed integer decoding supports only 8-bit and 16-bit samples',
      )
    }
  } else if (![16, 32, 64].includes(baseBitDepth)) {
    throw unsupportedOperation(
      'TIFF floating-point decoding supports only 16-bit, 32-bit, and 64-bit samples',
    )
  }
  if (
    mode === 'pixels' &&
    alphaSample !== undefined &&
    bitsPerSample[alphaSample] !== 8 &&
    bitsPerSample[alphaSample] !== 16
  ) {
    throw unsupportedOperation('TIFF alpha decoding requires an 8-bit or 16-bit alpha sample')
  }

  const fillOrder = await singleValue(source, ifd, littleEndian, 266, 1)
  if (fillOrder !== 1 && !(fillOrder === 2 && (faxCompression || byteRasterCompression))) {
    throw unsupportedOperation(`TIFF FillOrder ${fillOrder} is unsupported`)
  }
  const planarConfiguration = await singleValue(source, ifd, littleEndian, 284, 1)
  if (planarConfiguration !== 1 && planarConfiguration !== 2) {
    throw unsupportedOperation(`TIFF PlanarConfiguration ${planarConfiguration} is unsupported`)
  }
  if (logLuvEncoding && planarConfiguration !== 1) {
    throw unsupportedOperation('TIFF LogLuv decoding requires chunky planar configuration')
  }
  if (planarConfiguration === 1 && alphaSample !== undefined && baseBitDepth < 8) {
    throw unsupportedOperation('TIFF packed grayscale or palette alpha requires planar storage')
  }
  const predictor = await singleValue(source, ifd, littleEndian, 317, 1)
  if (predictor !== 1 && predictor !== 2 && predictor !== 3) {
    throw unsupportedOperation(`TIFF Predictor ${predictor} is unsupported`)
  }
  if (logLuvEncoding && predictor !== 1) {
    throw unsupportedOperation('TIFF LogLuv decoding does not use TIFF predictors')
  }
  if (compression === compressionLerc && (fillOrder !== 1 || predictor !== 1)) {
    throw unsupportedOperation('TIFF LERC compression requires FillOrder 1 and no TIFF predictor')
  }
  if (compression === compressionJpeg && fillOrder !== 1) {
    throw unsupportedOperation('TIFF JPEG decoding requires FillOrder 1')
  }
  const supportedHorizontalDepth =
    baseSampleFormat === sampleFormatUnsigned
      ? packedGray || [2, 4, 6, 8, 10, 12, 14, 16, 24, 32, 64].includes(baseBitDepth)
      : baseSampleFormat === sampleFormatSigned
        ? mode === 'raster'
          ? [8, 16, 32, 64].includes(baseBitDepth)
          : baseBitDepth === 8 || baseBitDepth === 16
        : baseBitDepth === 16 || baseBitDepth === 32 || baseBitDepth === 64
  if (predictor === 2 && !supportedHorizontalDepth) {
    throw unsupportedOperation('TIFF horizontal prediction is unsupported for this sample layout')
  }
  if (
    predictor === 3 &&
    (baseSampleFormat !== sampleFormatFloat || ![16, 32, 64].includes(baseBitDepth))
  ) {
    throw unsupportedOperation(
      'TIFF floating-point prediction requires 16-bit, 32-bit, or 64-bit floating samples',
    )
  }
  if (compression === compressionLerc) {
    const supportedLercSamples =
      (baseSampleFormat === sampleFormatUnsigned &&
        (baseBitDepth === 8 || baseBitDepth === 16 || baseBitDepth === 32)) ||
      (baseSampleFormat === sampleFormatSigned &&
        (baseBitDepth === 8 || baseBitDepth === 16 || baseBitDepth === 32)) ||
      (baseSampleFormat === sampleFormatFloat && (baseBitDepth === 32 || baseBitDepth === 64))
    if (!supportedLercSamples) {
      throw unsupportedOperation('TIFF LERC compression does not support this sample type')
    }
  }

  const wideUnsigned =
    baseSampleFormat === sampleFormatUnsigned && (baseBitDepth === 24 || baseBitDepth > 16)
  const rawMinimums =
    mode === 'raster' ||
    logLuvEncoding ||
    (baseSampleFormat === sampleFormatUnsigned && !wideUnsigned)
      ? undefined
      : await numericOptionalValues(source, ifd, littleEndian, 340, samplesPerPixel)
  const rawMaximums =
    mode === 'raster' ||
    logLuvEncoding ||
    (baseSampleFormat === sampleFormatUnsigned && !wideUnsigned)
      ? undefined
      : await numericOptionalValues(source, ifd, littleEndian, 341, samplesPerPixel)
  if (
    (rawMinimums !== undefined &&
      rawMinimums.length !== 1 &&
      rawMinimums.length !== samplesPerPixel) ||
    (rawMaximums !== undefined &&
      rawMaximums.length !== 1 &&
      rawMaximums.length !== samplesPerPixel)
  ) {
    throw invalidInput('TIFF SMinSampleValue and SMaxSampleValue counts are invalid')
  }
  let displayRanges: readonly PixelSampleDisplayRange[] | undefined
  if (
    mode === 'pixels' &&
    !logLuvEncoding &&
    (baseSampleFormat !== sampleFormatUnsigned || wideUnsigned)
  ) {
    const defaultMinimum =
      baseSampleFormat === sampleFormatFloat
        ? 0
        : baseSampleFormat === sampleFormatUnsigned
          ? 0
          : baseBitDepth === 8
            ? -128
            : -32_768
    const defaultMaximum =
      baseSampleFormat === sampleFormatFloat
        ? 1
        : baseSampleFormat === sampleFormatUnsigned
          ? 2 ** baseBitDepth - 1
          : baseBitDepth === 8
            ? 127
            : 32_767
    const ranges: PixelSampleDisplayRange[] = []
    for (let sample = 0; sample < baseSamples; sample += 1) {
      const minimum = rawMinimums?.[rawMinimums.length === 1 ? 0 : sample] ?? defaultMinimum
      const maximum = rawMaximums?.[rawMaximums.length === 1 ? 0 : sample] ?? defaultMaximum
      if (!Number.isFinite(minimum) || !Number.isFinite(maximum) || minimum >= maximum) {
        throw invalidInput('TIFF numeric sample display range is invalid')
      }
      ranges.push(
        photometric === photometricWhiteIsZero
          ? Object.freeze({ black: maximum, white: minimum })
          : Object.freeze({ black: minimum, white: maximum }),
      )
    }
    displayRanges = Object.freeze(ranges)
  }
  if (
    faxCompression &&
    (baseSampleFormat !== sampleFormatUnsigned ||
      samplesPerPixel !== 1 ||
      baseBitDepth !== 1 ||
      predictor !== 1)
  ) {
    throw unsupportedOperation('TIFF CCITT fax decoding requires one 1-bit bilevel sample')
  }
  if (
    compression === compressionWebp &&
    (baseSampleFormat !== sampleFormatUnsigned ||
      photometric !== photometricRgb ||
      (samplesPerPixel !== 3 && samplesPerPixel !== 4) ||
      bitsPerSample.some((bits) => bits !== 8) ||
      predictor !== 1 ||
      planarConfiguration !== 1 ||
      (alphaSample !== undefined && extraSamples[0] !== 2))
  ) {
    throw unsupportedOperation(
      'TIFF WebP decoding requires chunky 8-bit RGB or unassociated RGBA samples',
    )
  }
  if (
    (compression === compressionJpeg2000 || compression === compressionJpegXl) &&
    (samplesPerPixel !== 1 ||
      photometric !== photometricBlackIsZero ||
      baseSampleFormat !== sampleFormatUnsigned ||
      (baseBitDepth !== 8 && baseBitDepth !== 16) ||
      planarConfiguration !== 1 ||
      predictor !== 1 ||
      fillOrder !== 1)
  ) {
    throw unsupportedOperation(
      `TIFF ${tiffCompressionName(compression)} requires unsigned 8/16-bit BlackIsZero grayscale without a predictor`,
    )
  }
  const jpeg2000Compression =
    compression === compressionAperioJpeg2000Ycbcr || compression === compressionAperioJpeg2000Mct
  if (
    jpeg2000Compression &&
    (baseSampleFormat !== sampleFormatUnsigned ||
      samplesPerPixel !== 3 ||
      (photometric !== photometricRgb && photometric !== photometricYCbCr) ||
      bitsPerSample.some((bits) => bits !== 8) ||
      predictor !== 1 ||
      planarConfiguration !== 1 ||
      alphaSample !== undefined)
  ) {
    throw unsupportedOperation(
      'Aperio JPEG 2000 TIFF decoding requires chunky unsigned 8-bit RGB or YCbCr samples',
    )
  }
  const jpegCompression =
    compression === compressionOldJpeg || compression === compressionJpeg || jpeg2000Compression
  const jpegSamplesMatchPhotometric =
    (samplesPerPixel === 1 && photometric === photometricBlackIsZero) ||
    (samplesPerPixel === 3 &&
      (photometric === photometricRgb || photometric === photometricYCbCr)) ||
    (mode === 'raster'
      ? samplesPerPixel === 4 && photometric === photometricRgb
      : (samplesPerPixel === 4 && photometric === photometricSeparated) ||
        (omitExtra && compression === compressionJpeg && photometric === photometricRgb))
  if (
    jpegCompression &&
    (baseSampleFormat !== sampleFormatUnsigned ||
      !jpegSamplesMatchPhotometric ||
      bitsPerSample.some((bits) => bits !== 8) ||
      predictor !== 1 ||
      planarConfiguration !== 1)
  ) {
    if (mode === 'raster') {
      throw unsupportedOperation(
        `TIFF JPEG native raster decoding does not support photometric ${photometric} with ${samplesPerPixel} sample(s) and planar configuration ${planarConfiguration}`,
      )
    }
    throw unsupportedOperation(
      'TIFF JPEG decoding requires chunky 8-bit grayscale, RGB, YCbCr, or CMYK samples',
    )
  }
  const oldJpeg =
    compression === compressionOldJpeg
      ? await describeOldJpeg(source, ifd, littleEndian, samplesPerPixel, photometric)
      : undefined
  const jpegInterchangeOffset = await optionalValues(source, ifd, littleEndian, 513, 1)
  const jpegInterchangeLength = await optionalValues(source, ifd, littleEndian, 514, 1)
  if ((jpegInterchangeOffset === undefined) !== (jpegInterchangeLength === undefined)) {
    throw invalidInput('TIFF JPEGInterchangeFormat and length must be provided together')
  }
  const interchangeOffset = jpegInterchangeOffset?.[0]
  const interchangeLength = jpegInterchangeLength?.[0]
  if (interchangeLength !== undefined && interchangeLength > limits.maxEncodedSegmentBytes) {
    throw limitExceeded(
      `TIFF JPEG interchange data has ${interchangeLength} encoded bytes; maxEncodedSegmentBytes is ${limits.maxEncodedSegmentBytes}`,
    )
  }
  let group3TwoDimensional = false
  if (compression === compressionCcittGroup3) {
    const t4Options = await singleValue(source, ifd, littleEndian, 292, 0)
    if ((t4Options & ~7) !== 0) {
      throw unsupportedOperation(`TIFF T4Options ${t4Options} contains unsupported flags`)
    }
    group3TwoDimensional = (t4Options & 1) !== 0
  }
  if (compression === compressionCcittGroup4) {
    const t6Options = await singleValue(source, ifd, littleEndian, 293, 0)
    if ((t6Options & ~2) !== 0) {
      throw unsupportedOperation(`TIFF T6Options ${t6Options} contains unsupported flags`)
    }
  }

  const tileDimensionTags = [322, 323]
  const presentTileDimensionTags = tileDimensionTags.filter((tag) => ifd.entries.has(tag)).length
  if (presentTileDimensionTags === 1) {
    throw invalidInput('TIFF tiled image is missing a required tile tag')
  }
  const tileStorageTags = [324, 325]
  const presentTileStorageTags = tileStorageTags.filter((tag) => ifd.entries.has(tag)).length
  if (presentTileStorageTags === 1) {
    throw invalidInput('TIFF tiled image is missing a required tile tag')
  }
  const presentStripTags = Number(ifd.entries.has(273)) + Number(ifd.entries.has(279))
  if (presentTileStorageTags === tileStorageTags.length && presentTileDimensionTags === 0) {
    throw invalidInput('TIFF tiled image is missing required tile dimensions')
  }
  const tiled = presentTileDimensionTags === tileDimensionTags.length
  const orientation = await singleValue(source, ifd, littleEndian, 274, 1)
  if (
    complex &&
    ((compression !== compressionNone &&
      !(compression === compressionLzw && !complexInt && littleEndian)) ||
      photometric !== photometricBlackIsZero ||
      planarConfiguration !== 1 ||
      fillOrder !== 1 ||
      predictor !== 1 ||
      tiled ||
      orientation !== 1)
  ) {
    throw unsupportedOperation(
      'Complex TIFF requires uncompressed or little-endian float32 LZW top-left BlackIsZero chunky strips',
    )
  }
  if (orientation < 1 || orientation > 8)
    throw invalidInput(`TIFF Orientation ${orientation} is invalid`)
  const legacyTileStorage = tiled && presentTileStorageTags === 0
  if (legacyTileStorage && (!ifd.entries.has(273) || !ifd.entries.has(279))) {
    throw invalidInput('TIFF tiled image is missing required tile offsets and byte counts')
  }
  if (presentStripTags === 1) throw invalidInput('TIFF strip layout is missing a required tag')
  const interchangeOnly =
    compression === compressionOldJpeg &&
    presentStripTags === 0 &&
    interchangeOffset !== undefined &&
    interchangeLength !== undefined
  let segmentWidth: number
  let segmentHeight: number
  let segmentsAcross: number
  let segmentsDown: number
  let offsetTag: number
  let byteCountTag: number
  if (tiled) {
    segmentWidth = await singleValue(source, ifd, littleEndian, 322)
    segmentHeight = await singleValue(source, ifd, littleEndian, 323)
    if (
      !Number.isSafeInteger(segmentWidth) ||
      !Number.isSafeInteger(segmentHeight) ||
      segmentWidth < 1 ||
      segmentHeight < 1
    ) {
      throw invalidInput('TIFF tile dimensions must be positive')
    }
    segmentsAcross = Math.ceil(width / segmentWidth)
    segmentsDown = Math.ceil(height / segmentHeight)
    offsetTag = legacyTileStorage ? 273 : 324
    byteCountTag = legacyTileStorage ? 279 : 325
  } else if (interchangeOnly) {
    segmentWidth = width
    segmentHeight = height
    segmentsAcross = 1
    segmentsDown = 1
    offsetTag = 513
    byteCountTag = 514
  } else {
    const declaredRowsPerStrip = await singleValue(source, ifd, littleEndian, 278, 0xffffffff)
    if (declaredRowsPerStrip < 1) throw invalidInput('TIFF RowsPerStrip must be positive')
    segmentWidth = width
    segmentHeight = Math.min(declaredRowsPerStrip, height)
    segmentsAcross = 1
    segmentsDown = Math.ceil(height / segmentHeight)
    offsetTag = 273
    byteCountTag = 279
  }
  const segmentsPerPlaneBig = BigInt(segmentsAcross) * BigInt(segmentsDown)
  const expectedSegmentsBig =
    segmentsPerPlaneBig * BigInt(planarConfiguration === 2 ? samplesPerPixel : 1)
  if (expectedSegmentsBig > BigInt(limits.maxSegmentCount)) {
    throw limitExceeded(
      `TIFF segment count ${expectedSegmentsBig} exceeds maxSegmentCount ${limits.maxSegmentCount}`,
    )
  }
  if (expectedSegmentsBig > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw invalidInput('TIFF segment count exceeds the safe integer range')
  }
  let segmentsPerPlane = Number(segmentsPerPlaneBig)
  const expectedSegments = Number(expectedSegmentsBig)
  validateSegmentTables(ifd, offsetTag, byteCountTag, expectedSegments, limits)
  const offsetEntry = ifd.entries.get(offsetTag)
  const byteCountEntry = ifd.entries.get(byteCountTag)
  if (offsetEntry === undefined || byteCountEntry === undefined) {
    throw invalidInput('TIFF segment offset or byte-count table is missing')
  }
  let segments: TiffDescription['segments'] = new TiffSegmentTable(
    expectedSegments,
    littleEndian,
    offsetTag,
    byteCountTag,
    offsetEntry,
    byteCountEntry,
    ifd,
    limits,
  )

  let cmykDotRange: Uint32Array | undefined
  if (mode === 'pixels' && photometric === photometricSeparated) {
    const inkSet = await singleValue(source, ifd, littleEndian, 332, 1)
    const numberOfInks = await singleValue(source, ifd, littleEndian, 334, 4)
    if (inkSet !== 1 || numberOfInks !== 4 || (samplesPerPixel !== 4 && samplesPerPixel !== 5)) {
      throw unsupportedOperation(
        'TIFF separated decoding currently supports four-component CMYK with optional alpha',
      )
    }
    const rawDotRange = await optionalValues(source, ifd, littleEndian, 336, 8)
    if (rawDotRange && rawDotRange.length !== 2 && rawDotRange.length !== 8) {
      throw invalidInput('TIFF CMYK DotRange must contain 2 or 8 values')
    }
    if (baseSampleFormat !== sampleFormatUnsigned && rawDotRange) {
      throw unsupportedOperation('TIFF DotRange is supported only for unsigned CMYK samples')
    }
    if (baseSampleFormat === sampleFormatUnsigned) {
      const maximum = 2 ** baseBitDepth - 1
      cmykDotRange = new Uint32Array(8)
      for (let sample = 0; sample < 4; sample += 1) {
        const pair = rawDotRange?.length === 8 ? sample * 2 : 0
        const low = rawDotRange?.[pair] ?? 0
        const high = rawDotRange?.[pair + 1] ?? maximum
        if (low < 0 || high > maximum || low >= high) {
          throw invalidInput('TIFF CMYK DotRange is invalid')
        }
        cmykDotRange[sample * 2] = low
        cmykDotRange[sample * 2 + 1] = high
      }
    }
  }

  let ycbcr: YCbCrDescription | undefined
  if (mode === 'pixels' && photometric === photometricYCbCr && !jpegCompression) {
    if (samplesPerPixel !== 3) throw invalidInput('TIFF YCbCr requires three samples per pixel')
    const subsampling =
      (await optionalValues(source, ifd, littleEndian, 530, 2)) ?? Float64Array.of(2, 2)
    if (subsampling.length !== 2) throw invalidInput('TIFF YCbCrSubSampling must contain 2 values')
    const horizontalSubsampling = subsampling[0] ?? 0
    const verticalSubsampling = subsampling[1] ?? 0
    if (
      ![1, 2, 4].includes(horizontalSubsampling) ||
      ![1, 2, 4].includes(verticalSubsampling) ||
      verticalSubsampling > horizontalSubsampling
    ) {
      throw unsupportedOperation('TIFF YCbCr subsampling factors are unsupported')
    }
    if (predictor !== 1) throw unsupportedOperation('TIFF YCbCr prediction is unsupported')
    if (planarConfiguration === 2 && (horizontalSubsampling !== 1 || verticalSubsampling !== 1)) {
      throw unsupportedOperation('TIFF planar YCbCr decoding requires 1x1 chroma sampling')
    }
    const positioning = await singleValue(source, ifd, littleEndian, 531, 1)
    if (positioning !== 1 && positioning !== 2) {
      throw invalidInput(`TIFF YCbCrPositioning ${positioning} is invalid`)
    }
    ycbcr = {
      horizontalSubsampling,
      verticalSubsampling,
      ...(await ycbcrColors(source, ifd, littleEndian)),
    }
  }
  let labMatrix: Float64Array | undefined
  if (mode === 'pixels' && photometric === photometricCieLab) {
    // The TIFF notes of Adobe Photoshop from 2002 give D50 to a file without this tag.
    const [x = 0, y = 0] = (await rationalValues(source, ifd, littleEndian, 318, 2)) ?? [
      0.3457, 0.3585,
    ]
    labMatrix = labToSrgbMatrix(x, y)
  }
  // A JPEG decoder assumes that black is 0 and white is 255. Old-style files can say otherwise.
  let jpegYcbcr: YCbCrColors | undefined
  if (
    compression === compressionOldJpeg &&
    photometric === photometricYCbCr &&
    samplesPerPixel === 3 &&
    ifd.entries.has(532)
  ) {
    const colors = await ycbcrColors(source, ifd, littleEndian)
    if (colors.referenceBlackWhite.some((value, index) => value !== jpegBlackWhite[index]))
      jpegYcbcr = colors
  }

  const palette =
    mode === 'pixels' && photometric === photometricPalette
      ? await paletteFor(source, ifd, littleEndian, baseBitDepth)
      : undefined
  const iccEntry = mode === 'pixels' ? ifd.entries.get(34675) : undefined
  let colorTransform: RgbIccTransform | undefined
  let cmykColorTransform: CmykIccTransform | undefined
  let iccProfile: Uint8Array | undefined
  let grayProfile = false
  if (iccEntry) {
    if (baseSampleFormat !== sampleFormatUnsigned || baseBitDepth > 16) {
      throw unsupportedOperation(
        'TIFF ICC color management is not implemented for signed, floating-point, or wide unsigned samples',
      )
    }
    iccProfile = Uint8Array.from(await undefinedEntryBytes(source, iccEntry, littleEndian, 34675))
    if (photometric === photometricWhiteIsZero || photometric === photometricBlackIsZero) {
      // A JPEG decoder can expand gray to RGB, but the profile describes the stored samples.
      grayProfile = String.fromCharCode(...iccProfile.subarray(16, 20)) === 'GRAY'
      if (!grayProfile) iccProfile = undefined
    } else if (
      photometric === photometricSeparated &&
      (!jpegCompression || compression === compressionJpeg)
    ) {
      if (options.preserveIcc === true) {
        throw unsupportedOperation(
          'Preserving a CMYK TIFF ICC profile requires a raw CMYK pixel format',
        )
      }
      cmykColorTransform = parseCmykIccTransform(iccProfile)
    } else if (
      photometric === photometricRgb ||
      photometric === photometricPalette ||
      jpegCompression
    ) {
      colorTransform = parseRgbIccTransform(iccProfile)
    } else if (photometric === photometricCieLab) {
      throw unsupportedOperation('TIFF CIELab ICC transforms are not implemented')
    } else {
      throw unsupportedOperation(
        'TIFF ICC color management is not implemented for this color space',
      )
    }
  }
  const jpegTablesEntry =
    mode === 'pixels' || (mode === 'raster' && compression === compressionJpeg)
      ? ifd.entries.get(347)
      : undefined
  const jpegTables = jpegTablesEntry
    ? Uint8Array.from(await undefinedEntryBytes(source, jpegTablesEntry, littleEndian, 347))
    : undefined
  let jpegInterchange: Uint8Array | undefined
  if (mode === 'pixels' && interchangeOffset !== undefined && interchangeLength !== undefined) {
    jpegInterchange = Uint8Array.from(
      await readExactly(
        source,
        interchangeOffset,
        checkedEnd(interchangeOffset, interchangeLength, source.size, 'JPEG interchange data') -
          interchangeOffset,
      ),
    )
  }
  const sampleBitOffsets = new Uint32Array(samplesPerPixel)
  let bitsPerPixel = 0
  for (let sample = 0; sample < samplesPerPixel; sample += 1) {
    sampleBitOffsets[sample] = bitsPerPixel
    bitsPerPixel += bitsPerSample[sample] ?? 0
  }
  const rowBytes = new Uint32Array(planarConfiguration === 2 ? samplesPerPixel : 1)
  const checkedRowBytes = (bits: bigint): number => {
    const bytes = (bits + 7n) / 8n
    if (bytes > 0xffff_ffffn) throw limitExceeded('TIFF segment row is too large')
    return Number(bytes)
  }
  if (logLuvEncoding) {
    rowBytes[0] = checkedRowBytes(
      BigInt(segmentWidth) * BigInt(logLuvEncoding === 'logl16' ? 32 : 96),
    )
  } else if (planarConfiguration === 1) {
    rowBytes[0] = ycbcr
      ? checkedRowBytes(
          BigInt(Math.ceil(segmentWidth / ycbcr.horizontalSubsampling)) *
            BigInt(ycbcr.horizontalSubsampling * ycbcr.verticalSubsampling + 2) *
            8n,
        )
      : checkedRowBytes(BigInt(segmentWidth) * BigInt(bitsPerPixel))
  } else {
    for (let sample = 0; sample < samplesPerPixel; sample += 1) {
      rowBytes[sample] = checkedRowBytes(BigInt(segmentWidth) * BigInt(bitsPerSample[sample] ?? 0))
    }
  }
  let maximumSegmentBytes = 0n
  for (const bytes of rowBytes) {
    const rows =
      ycbcr && planarConfiguration === 1
        ? Math.ceil(segmentHeight / ycbcr.verticalSubsampling)
        : segmentHeight
    maximumSegmentBytes += BigInt(bytes) * BigInt(rows)
  }
  // Many writers store a complete uncompressed picture as one strip. Read a large one in parts.
  if (
    compression === compressionNone &&
    !tiled &&
    !ycbcr &&
    segmentsDown === 1 &&
    maximumSegmentBytes > BigInt(limits.maxEncodedSegmentBytes)
  ) {
    const strips = new TiffSegmentTable(
      expectedSegments,
      littleEndian,
      offsetTag,
      byteCountTag,
      offsetEntry,
      byteCountEntry,
      ifd,
      { ...limits, maxEncodedSegmentBytes: Number.MAX_SAFE_INTEGER },
    )
    await strips.ensure(source, [...rowBytes.keys()])
    for (const [plane, bytes] of rowBytes.entries())
      if (strips.byteCount(plane) < bytes * height)
        throw invalidInput(
          `TIFF uncompressed strip has ${strips.byteCount(plane)}, expected ${bytes * height} bytes`,
        )
    segmentHeight = Math.max(1, Math.floor(262_144 / Math.max(...rowBytes)))
    segmentsDown = Math.ceil(height / segmentHeight)
    segmentsPerPlane = segmentsDown
    maximumSegmentBytes /= BigInt(height)
    maximumSegmentBytes *= BigInt(segmentHeight)
    const [partRows, parts] = [segmentHeight, segmentsDown]
    const bytesPerRow = (index: number) => rowBytes[Math.floor(index / parts)] ?? 0
    segments = {
      length: parts * rowBytes.length,
      offset: (index) =>
        strips.offset(Math.floor(index / parts)) + (index % parts) * partRows * bytesPerRow(index),
      byteCount: (index) =>
        Math.min(partRows, height - (index % parts) * partRows) * bytesPerRow(index),
      async ensure() {},
    }
  }
  if (maximumSegmentBytes > BigInt(limits.maxDecodedBytes)) {
    throw limitExceeded(
      `TIFF segment needs ${maximumSegmentBytes} bytes; maxDecodedBytes is ${limits.maxDecodedBytes}`,
    )
  }

  const preserve16 =
    baseSampleFormat === sampleFormatUnsigned &&
    baseBitDepth > 8 &&
    (photometric === photometricWhiteIsZero ||
      photometric === photometricBlackIsZero ||
      photometric === photometricRgb)
  let pixelFormat: TiffDescription['pixelFormat']
  if (mode === 'raster') {
    pixelFormat = undefined
  } else if (logLuvEncoding) {
    pixelFormat = logLuvEncoding === 'logl16' ? 'yf32' : 'xyzf32'
  } else if (photometric === photometricSeparated && baseSampleFormat !== sampleFormatUnsigned) {
    pixelFormat = 'rgb8'
  } else if (wideUnsigned) {
    if (baseSamples === 1) pixelFormat = baseBitDepth <= 32 ? 'gray32' : 'gray64'
    else pixelFormat = baseBitDepth <= 32 ? 'rgb32' : 'rgb64'
  } else if (baseSampleFormat === sampleFormatSigned) {
    if (baseSamples === 1) pixelFormat = baseBitDepth === 8 ? 'grayi8' : 'grayi16'
    else pixelFormat = baseBitDepth === 8 ? 'rgbi8' : 'rgbi16'
  } else if (baseSampleFormat === sampleFormatFloat) {
    if (baseSamples === 1) {
      pixelFormat = baseBitDepth === 16 ? 'grayf16' : baseBitDepth === 32 ? 'grayf32' : 'grayf64'
    } else {
      pixelFormat = baseBitDepth === 16 ? 'rgbf16' : baseBitDepth === 32 ? 'rgbf32' : 'rgbf64'
    }
  } else {
    pixelFormat = jpegCompression
      ? 'rgb8'
      : alphaSample !== undefined
        ? preserve16
          ? 'rgba16'
          : 'rgba8'
        : photometric === photometricWhiteIsZero || photometric === photometricBlackIsZero
          ? preserve16
            ? 'gray16'
            : 'gray8'
          : photometric === photometricRgb && preserve16
            ? 'rgb16'
            : 'rgb8'
  }
  const missingEntry = ifd.entries.get(42113)
  const missingValue =
    missingEntry?.fieldType === 2 && missingEntry.count <= 64
      ? await missingSampleText(source, missingEntry, littleEndian)
      : [33550, 34264, 34735, 42112].some((tag) => ifd.entries.has(tag))
        ? '0'
        : undefined
  return {
    littleEndian,
    width,
    height,
    bitsPerSample,
    sampleFormats,
    bitsPerPixel,
    sampleBitOffsets,
    rowBytes,
    compression,
    group3TwoDimensional,
    photometric,
    fillOrder,
    samplesPerPixel,
    tiled,
    segmentWidth,
    segmentHeight,
    segmentsAcross,
    segmentsDown,
    segmentsPerPlane,
    segments,
    planarConfiguration,
    predictor,
    palette,
    cmykDotRange,
    ycbcr,
    logLuvEncoding,
    alphaSample,
    associatedAlpha: extraSamples[0] === 1,
    omitExtra,
    orientation,
    frames,
    lercAdditionalCompression,
    resolutionLevels,
    pixelFormat,
    displayRanges,
    colorTransform,
    cmykColorTransform,
    jpegYcbcr,
    cieLabSamples: photometric === photometricCieLab ? (baseSamples === 1 ? 1 : 3) : undefined,
    labMatrix,
    iccProfile,
    grayProfile,
    jpegTables,
    jpegInterchange,
    oldJpeg,
    missingValue,
  }
}

const describeTiff = async (
  source: ImageSource,
  limits: TiffLimits,
  options: Readonly<DecoderOptions> = {},
  display = false,
): Promise<TiffDescription> => {
  const graph = await tiffGraph(source, limits)
  const selected = await selectTiffIfd(source, graph, options)
  return describeTiffIfd(source, limits, graph, selected, options, 'pixels', false, display)
}

class LzwBitReader {
  readonly #data: Uint8Array
  readonly #leastSignificantBitFirst: boolean
  #bitOffset = 0

  constructor(data: Uint8Array, leastSignificantBitFirst = false) {
    this.#data = data
    this.#leastSignificantBitFirst = leastSignificantBitFirst
  }

  read(width: number): number | undefined {
    if (this.#bitOffset + width > this.#data.byteLength * 8) return undefined
    // A 9 to 12 bit code spans at most three bytes.
    const index = Math.floor(this.#bitOffset / 8)
    const shift = this.#bitOffset & 7
    this.#bitOffset += width
    const a = this.#data[index] ?? 0
    const b = this.#data[index + 1] ?? 0
    const c = this.#data[index + 2] ?? 0
    const bits = this.#leastSignificantBitFirst
      ? (a | (b << 8) | (c << 16)) >>> shift
      : ((a << 16) | (b << 8) | c) >>> (24 - shift - width)
    return bits & ((1 << width) - 1)
  }
}

const decodeLzw = (
  encoded: Uint8Array,
  expectedBytes: number,
  maximumBytes = expectedBytes,
): Uint8Array => {
  const clearCode = 256
  const endCode = 257
  // Each new entry is the previous string followed by the first byte of the
  // current string. Those bytes already sit together in the decoded strip.
  const starts = maximumBytes > 0x100000000 ? new Float64Array(4096) : new Uint32Array(4096)
  const lengths = new Uint16Array(4096)
  const output = new Uint8Array(maximumBytes)
  const standardInitialCode = new LzwBitReader(encoded).read(9)
  const legacyInitialCode = new LzwBitReader(encoded, true).read(9)
  const legacyBitPacking = standardInitialCode !== clearCode && legacyInitialCode === clearCode
  const reader = new LzwBitReader(encoded, legacyBitPacking)
  let nextCode = 258
  let codeWidth = 9
  let previousStart = -1
  let outputOffset = 0
  let ended = false

  while (outputOffset < maximumBytes) {
    const code = reader.read(codeWidth)
    if (code === undefined) break
    if (code === clearCode) {
      nextCode = 258
      codeWidth = 9
      previousStart = -1
      continue
    }
    if (code === endCode) {
      ended = true
      break
    }

    const start = outputOffset
    if (code < 256) {
      output[outputOffset++] = code
    } else {
      const special = code === nextCode && previousStart >= 0
      if (code >= nextCode && !special) throw invalidInput(`TIFF LZW code ${code} is invalid`)
      const from = special ? previousStart : (starts[code] ?? 0)
      const length = special ? start - previousStart : (lengths[code] ?? 0)
      if (start + length + Number(special) > maximumBytes) {
        throw invalidInput('TIFF LZW output exceeds the maximum strip size')
      }
      if (length < 16) {
        for (let i = 0; i < length; i++) output[start + i] = output[from + i] ?? 0
      } else output.copyWithin(start, from, from + length)
      outputOffset += length
      if (special) output[outputOffset++] = output[from] ?? 0
    }

    if (previousStart >= 0 && nextCode < 4096) {
      starts[nextCode] = previousStart
      lengths[nextCode] = start - previousStart + 1
      nextCode += 1
      const widthLimit = legacyBitPacking ? 1 << codeWidth : (1 << codeWidth) - 1
      if (codeWidth < 12 && nextCode === widthLimit) codeWidth += 1
    }
    previousStart = start
  }

  if (outputOffset < expectedBytes) {
    throw truncatedInput(`TIFF LZW produced ${outputOffset} of at least ${expectedBytes} bytes`)
  }
  if (!ended) {
    const end = reader.read(codeWidth)
    if (end !== undefined && end !== endCode) {
      throw invalidInput('TIFF LZW data continues past the declared strip size')
    }
  }
  return output.subarray(0, expectedBytes)
}
const decodeDeflate = async (
  encoded: Uint8Array,
  expectedBytes: number,
  maximumBytes: number,
): Promise<Uint8Array> => {
  const output = await inflateBytes(
    encoded,
    'deflate',
    maximumBytes,
    'TIFF Deflate',
    undefined,
    expectedBytes,
  )
  if (output.byteLength < expectedBytes) {
    throw truncatedInput(
      `TIFF Deflate produced ${output.byteLength} of at least ${expectedBytes} bytes`,
    )
  }
  return output.subarray(0, expectedBytes)
}
const lercDataTypeForSegment = (
  description: TiffDescription,
  physicalSegment: number,
): 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 => {
  const sample =
    description.planarConfiguration === 1
      ? 0
      : Math.floor(physicalSegment / description.segmentsPerPlane)
  const bits = description.bitsPerSample[sample]
  const format = description.sampleFormats[sample]
  if (format === sampleFormatSigned) {
    if (bits === 8) return 0
    if (bits === 16) return 2
    if (bits === 32) return 4
  } else if (format === sampleFormatUnsigned) {
    if (bits === 8) return 1
    if (bits === 16) return 3
    if (bits === 32) return 5
  } else if (format === sampleFormatFloat) {
    if (bits === 32) return 6
    if (bits === 64) return 7
  }
  throw unsupportedOperation('TIFF LERC compression does not support this sample type')
}

const swapSampleBytes = (data: Uint8Array, bytesPerSample: number): void => {
  for (let offset = 0; offset < data.byteLength; offset += bytesPerSample) {
    for (let left = 0, right = bytesPerSample - 1; left < right; left += 1, right -= 1) {
      const value = data[offset + left] ?? 0
      data[offset + left] = data[offset + right] ?? 0
      data[offset + right] = value
    }
  }
}

const decodeLercSegment = async (
  encoded: Uint8Array,
  description: TiffDescription,
  physicalSegment: number,
  expectedBytes: number,
  rows: number,
): Promise<Uint8Array> => {
  const maximumLercBytes = expectedBytes + Math.floor(expectedBytes / 3) + 256
  if (!Number.isSafeInteger(maximumLercBytes)) throw limitExceeded('TIFF LERC segment is too large')
  const blob =
    description.lercAdditionalCompression === 1
      ? await inflateBytes(encoded, 'deflate', maximumLercBytes, 'TIFF LERC Deflate')
      : description.lercAdditionalCompression === 2
        ? decodeZstd(encoded, { maxOutputBytes: maximumLercBytes })
        : encoded
  const decoded = decodeLerc2(blob, expectedBytes)
  const dataType = lercDataTypeForSegment(description, physicalSegment)
  const expectedDepth = description.planarConfiguration === 1 ? description.samplesPerPixel : 1
  const alphaFromMask =
    description.planarConfiguration === 1 &&
    dataType === 1 &&
    description.alphaSample === description.samplesPerPixel - 1 &&
    !description.associatedAlpha &&
    decoded.depth === expectedDepth - 1
  if (
    decoded.width !== description.segmentWidth ||
    decoded.height !== rows ||
    decoded.dataType !== dataType ||
    (!alphaFromMask && decoded.depth !== expectedDepth)
  ) {
    throw invalidInput('TIFF LERC segment dimensions or sample type do not match its directory')
  }
  let output: Uint8Array
  if (alphaFromMask) {
    const pixels = decoded.width * decoded.height
    output = new Uint8Array(expectedBytes)
    for (let pixel = 0; pixel < pixels; pixel += 1) {
      const sourceOffset = pixel * decoded.depth
      const targetOffset = pixel * expectedDepth
      output.set(decoded.data.subarray(sourceOffset, sourceOffset + decoded.depth), targetOffset)
      output[targetOffset + expectedDepth - 1] = decoded.mask[pixel] === 0 ? 0 : 255
    }
  } else {
    if (decoded.data.byteLength !== expectedBytes) {
      throw invalidInput(
        `TIFF LERC decoder produced ${decoded.data.byteLength}, expected ${expectedBytes} bytes`,
      )
    }
    output = decoded.data
    if (dataType === 6 || dataType === 7) {
      const view = new DataView(output.buffer, output.byteOffset, output.byteLength)
      const samplesPerPixel = decoded.depth
      for (let pixel = 0; pixel < decoded.mask.length; pixel += 1) {
        for (let sample = 0; sample < samplesPerPixel; sample += 1) {
          const sampleMask = decoded.sampleMasks[sample] ?? decoded.mask
          if (sampleMask[pixel] !== 0) continue
          const index = pixel * samplesPerPixel + sample
          if (dataType === 6) view.setFloat32(index * 4, Number.NaN, description.littleEndian)
          else view.setFloat64(index * 8, Number.NaN, description.littleEndian)
        }
      }
    }
  }
  // libtiff swaps the samples of a big-endian file before it compresses them, so the bytes that
  // come out of the blob already have the order of the file.
  return output
}

const readPackedUnsigned = (data: Uint8Array, bitOffset: number, bitDepth: number): number => {
  if (
    bitOffset < 0 ||
    bitDepth < 1 ||
    bitDepth > 15 ||
    bitOffset + bitDepth > data.byteLength * 8
  ) {
    throw truncatedInput('TIFF packed sample is truncated')
  }
  const byteOffset = bitOffset >>> 3
  const bitWithinByte = bitOffset & 7
  const word =
    ((data[byteOffset] ?? 0) << 16) |
    ((data[byteOffset + 1] ?? 0) << 8) |
    (data[byteOffset + 2] ?? 0)
  return (word >>> (24 - bitWithinByte - bitDepth)) & (2 ** bitDepth - 1)
}

const writePackedUnsigned = (
  data: Uint8Array,
  bitOffset: number,
  bitDepth: number,
  value: number,
): void => {
  for (let bit = 0; bit < bitDepth; bit += 1) {
    const outputBit = bitOffset + bit
    const byteOffset = outputBit >>> 3
    const shift = 7 - (outputBit & 7)
    const mask = 1 << shift
    if (((value >>> (bitDepth - bit - 1)) & 1) === 0) {
      data[byteOffset] = (data[byteOffset] ?? 0) & ~mask
    } else {
      data[byteOffset] = (data[byteOffset] ?? 0) | mask
    }
  }
}

const reversePredictor = (
  data: Uint8Array,
  rowBytes: number,
  rows: number,
  samplesPerRow: number,
  stride: number,
  bitDepth: number,
  littleEndian: boolean,
): void => {
  if (bitDepth === 24) {
    for (let row = 0; row < rows; row += 1) {
      const rowSample = row * samplesPerRow
      for (let sample = stride; sample < samplesPerRow; sample += 1) {
        const offset = (rowSample + sample) * 3
        const previousOffset = (rowSample + sample - stride) * 3
        const value = littleEndian
          ? (data[offset] ?? 0) | ((data[offset + 1] ?? 0) << 8) | ((data[offset + 2] ?? 0) << 16)
          : ((data[offset] ?? 0) << 16) | ((data[offset + 1] ?? 0) << 8) | (data[offset + 2] ?? 0)
        const previous = littleEndian
          ? (data[previousOffset] ?? 0) |
            ((data[previousOffset + 1] ?? 0) << 8) |
            ((data[previousOffset + 2] ?? 0) << 16)
          : ((data[previousOffset] ?? 0) << 16) |
            ((data[previousOffset + 1] ?? 0) << 8) |
            (data[previousOffset + 2] ?? 0)
        const sum = (value + previous) & 0xff_ffff
        if (littleEndian) {
          data[offset] = sum
          data[offset + 1] = sum >>> 8
          data[offset + 2] = sum >>> 16
        } else {
          data[offset] = sum >>> 16
          data[offset + 1] = sum >>> 8
          data[offset + 2] = sum
        }
      }
    }
    return
  }
  if (bitDepth === 64) {
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
    for (let row = 0; row < rows; row += 1) {
      const rowSample = row * samplesPerRow
      for (let sample = stride; sample < samplesPerRow; sample += 1) {
        const offset = (rowSample + sample) * 8
        const previousOffset = (rowSample + sample - stride) * 8
        const lowOffset = littleEndian ? offset : offset + 4
        const highOffset = littleEndian ? offset + 4 : offset
        const previousLowOffset = littleEndian ? previousOffset : previousOffset + 4
        const previousHighOffset = littleEndian ? previousOffset + 4 : previousOffset
        const low = view.getUint32(lowOffset, littleEndian)
        const previousLow = view.getUint32(previousLowOffset, littleEndian)
        const sumLow = (low + previousLow) >>> 0
        const carry = sumLow < low ? 1 : 0
        const sumHigh =
          (view.getUint32(highOffset, littleEndian) +
            view.getUint32(previousHighOffset, littleEndian) +
            carry) >>>
          0
        view.setUint32(lowOffset, sumLow, littleEndian)
        view.setUint32(highOffset, sumHigh, littleEndian)
      }
    }
    return
  }
  if (bitDepth === 32) {
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
    for (let row = 0; row < rows; row += 1) {
      const rowSample = row * samplesPerRow
      for (let sample = stride; sample < samplesPerRow; sample += 1) {
        const offset = (rowSample + sample) * 4
        const previousOffset = (rowSample + sample - stride) * 4
        view.setUint32(
          offset,
          (view.getUint32(offset, littleEndian) + view.getUint32(previousOffset, littleEndian)) >>>
            0,
          littleEndian,
        )
      }
    }
    return
  }
  if (bitDepth === 16) {
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
    for (let row = 0; row < rows; row += 1) {
      const rowSample = row * samplesPerRow
      for (let sample = stride; sample < samplesPerRow; sample += 1) {
        const offset = (rowSample + sample) * 2
        const previousOffset = (rowSample + sample - stride) * 2
        const value =
          (view.getUint16(offset, littleEndian) + view.getUint16(previousOffset, littleEndian)) &
          0xffff
        view.setUint16(offset, value, littleEndian)
      }
    }
    return
  }
  if (bitDepth === 8) {
    for (let row = 0; row < rows; row += 1) {
      const rowOffset = row * rowBytes
      for (let sample = stride; sample < samplesPerRow; sample += 1) {
        const index = rowOffset + sample
        data[index] = ((data[index] ?? 0) + (data[index - stride] ?? 0)) & 0xff
      }
    }
    return
  }
  const maximum = 2 ** bitDepth - 1
  const samples = new Uint16Array(samplesPerRow)
  for (let row = 0; row < rows; row += 1) {
    const rowBitOffset = row * rowBytes * 8
    for (let sample = 0; sample < samplesPerRow; sample += 1) {
      samples[sample] = readPackedUnsigned(data, rowBitOffset + sample * bitDepth, bitDepth)
    }
    for (let sample = stride; sample < samplesPerRow; sample += 1) {
      samples[sample] = ((samples[sample] ?? 0) + (samples[sample - stride] ?? 0)) & maximum
    }
    for (let sample = 0; sample < samplesPerRow; sample += 1) {
      writePackedUnsigned(data, rowBitOffset + sample * bitDepth, bitDepth, samples[sample] ?? 0)
    }
  }
}

export { decodeLzw as decodeTiffLzw, reversePredictor as reverseTiffPredictor }

export const reverseFloatingPredictor = (
  data: Uint8Array,
  rowBytes: number,
  rows: number,
  stride: number,
  bitDepth: number,
  littleEndian: boolean,
): void => {
  const bytesPerSample = bitDepth / 8
  if (
    !Number.isSafeInteger(bytesPerSample) ||
    rowBytes % (bytesPerSample * stride) !== 0 ||
    rowBytes * rows > data.byteLength
  ) {
    throw invalidInput('TIFF floating-point predictor row layout is invalid')
  }
  const samplesPerRow = rowBytes / bytesPerSample
  const scratch = new Uint8Array(rowBytes)
  for (let row = 0; row < rows; row += 1) {
    const rowOffset = row * rowBytes
    for (let index = stride; index < rowBytes; index += 1) {
      const offset = rowOffset + index
      data[offset] = ((data[offset] ?? 0) + (data[offset - stride] ?? 0)) & 0xff
    }
    scratch.set(data.subarray(rowOffset, rowOffset + rowBytes))
    for (let sample = 0; sample < samplesPerRow; sample += 1) {
      const outputOffset = rowOffset + sample * bytesPerSample
      for (let byte = 0; byte < bytesPerSample; byte += 1) {
        const plane = littleEndian ? bytesPerSample - byte - 1 : byte
        data[outputOffset + byte] = scratch[plane * samplesPerRow + sample] ?? 0
      }
    }
  }
}

const reverseFillOrder = (data: Uint8Array): void => {
  for (let offset = 0; offset < data.byteLength; offset += 1) {
    const value = data[offset] ?? 0
    data[offset] = ((reversedNibbles[value & 0x0f] ?? 0) << 4) | (reversedNibbles[value >>> 4] ?? 0)
  }
}
const tiffEncodedCoalesceGapBytes = 256
const tiffEncodedCoalesceMaxBytes = 65_536
const tiffEncodedCacheSlots = 16
const tiffEncodedCacheMaxBytes = 1_048_576
const tiffExactRegionBytes = 1024
const tiffStructuralPrefetchBytes = 4_096

interface TiffEncodedSpan {
  readonly offset: number
  readonly length: number
}

export interface TiffEncodedCacheStats {
  readonly hits: number
  readonly misses: number
  readonly entries: number
  readonly residentBytes: number
}

interface SessionManagedSource extends ImageSource {
  [sourceSessionStart](): void
  [sourceSessionEnd](): Promise<void>
}

const isSessionManagedSource = (source: ImageSource): source is SessionManagedSource =>
  sourceSessionStart in source &&
  typeof source[sourceSessionStart] === 'function' &&
  sourceSessionEnd in source &&
  typeof source[sourceSessionEnd] === 'function'

class TiffEncodedCacheSource implements ImageSource {
  readonly size: number
  readonly [openFile]: object | undefined
  readonly #source: ImageSource
  readonly #memory: boolean
  readonly #stable: boolean
  readonly #entries: { offset: number; data: Uint8Array; lastUsed: number }[] = []
  #access = 0
  #residentBytes = 0
  #hits = 0
  #misses = 0

  constructor(source: ImageSource) {
    this.#source = source
    this.size = source.size
    this[openFile] = openFileOf(source)
    this.#memory = source instanceof MemorySource && source.read === MemorySource.prototype.read
    this.#stable = stableSourceBuffers in source && source[stableSourceBuffers] === true
  }

  [imageSourceIdentity](): ReturnType<typeof inheritImageSourceIdentity> {
    return inheritImageSourceIdentity(this.#source)
  }

  [sourceSessionStart](): void {
    if (isSessionManagedSource(this.#source)) this.#source[sourceSessionStart]()
  }

  async [sourceSessionEnd](): Promise<void> {
    if (isSessionManagedSource(this.#source)) await this.#source[sourceSessionEnd]()
  }

  #cached(offset: number, length: number, record = true): Uint8Array | undefined {
    for (const entry of this.#entries) {
      if (offset >= entry.offset && offset + length <= entry.offset + entry.data.byteLength) {
        entry.lastUsed = ++this.#access
        if (record) this.#hits += 1
        return entry.data.subarray(offset - entry.offset, offset - entry.offset + length)
      }
    }
    if (record) this.#misses += 1
    return undefined
  }

  get stats(): TiffEncodedCacheStats {
    return Object.freeze({
      hits: this.#hits,
      misses: this.#misses,
      entries: this.#entries.length,
      residentBytes: this.#residentBytes,
    })
  }

  get needsStripCopy(): boolean {
    return !this.#memory && !this.#stable
  }

  async copyStrip(
    offset: number,
    target: Uint8Array,
    options: Readonly<ImageSourceReadOptions>,
  ): Promise<void> {
    const bytes =
      this.#cached(offset, target.length) ??
      (await readExactly(this.#source, offset, target.length, options))
    target.set(bytes)
  }

  #store(offset: number, data: Uint8Array): void {
    if (data.byteLength > tiffEncodedCacheMaxBytes) return
    const existing = this.#entries.findIndex((entry) => entry.offset === offset)
    if (existing >= 0) {
      const previous = this.#entries[existing]
      if (previous !== undefined) this.#residentBytes -= previous.data.byteLength
      this.#entries[existing] = { offset, data, lastUsed: ++this.#access }
      this.#residentBytes += data.byteLength
      return
    }
    while (
      this.#entries.length >= tiffEncodedCacheSlots ||
      this.#residentBytes + data.byteLength > tiffEncodedCacheMaxBytes
    ) {
      if (this.#entries.length === 0) return
      let oldest = 0
      for (let index = 1; index < this.#entries.length; index += 1) {
        if ((this.#entries[index]?.lastUsed ?? 0) < (this.#entries[oldest]?.lastUsed ?? 0)) {
          oldest = index
        }
      }
      const removed = this.#entries.splice(oldest, 1)[0]
      if (removed !== undefined) this.#residentBytes -= removed.data.byteLength
    }
    this.#entries.push({ offset, data, lastUsed: ++this.#access })
    this.#residentBytes += data.byteLength
  }

  async prefetch(
    spans: readonly TiffEncodedSpan[],
    options: Readonly<ImageSourceReadOptions> = {},
  ): Promise<void> {
    const pending: TiffEncodedSpan[] = []
    for (const span of spans) {
      // The cache cannot keep a longer one, so it would be read twice.
      if (span.length < 1 || span.length > tiffEncodedCacheMaxBytes) continue
      if (this.#cached(span.offset, span.length) === undefined) pending.push(span)
    }
    pending.sort((left, right) => left.offset - right.offset)
    // Writers may store identical tiles, such as blank ones, once and point to them many times.
    let unique = 0
    for (const span of pending) {
      const previous = pending[unique - 1]
      if (previous?.offset === span.offset && previous.length === span.length) continue
      pending[unique] = span
      unique += 1
    }
    pending.length = unique
    let index = 0
    while (index < pending.length) {
      const first = pending[index]
      if (first === undefined) break
      const spanStart = first.offset
      let spanEnd = first.offset + first.length
      let last = index
      while (last + 1 < pending.length) {
        const next = pending[last + 1]
        if (next === undefined) break
        const nextEnd = next.offset + next.length
        if (next.offset < spanEnd) {
          throw invalidInput('TIFF encoded segments overlap')
        }
        if (next.offset - spanEnd > tiffEncodedCoalesceGapBytes) break
        if (nextEnd - spanStart > tiffEncodedCoalesceMaxBytes) break
        spanEnd = nextEnd
        last += 1
      }
      const span = await readExactly(this.#source, spanStart, spanEnd - spanStart, options)
      for (let spanIndex = index; spanIndex <= last; spanIndex += 1) {
        const item = pending[spanIndex]
        if (item === undefined) continue
        const start = item.offset - spanStart
        // MemorySource already holds the entire input. For other stable reads, only
        // keep exact buffers so a small tile cannot pin a large read-ahead page.
        const borrow = this.#memory || (this.#stable && span.buffer.byteLength === item.length)
        const segment =
          borrow && span.buffer instanceof ArrayBuffer
            ? new Uint8Array(span.buffer, span.byteOffset + start, item.length)
            : Uint8Array.from(span.subarray(start, start + item.length))
        this.#store(item.offset, segment)
      }
      index = last + 1
    }
  }

  async read(
    offset: number,
    length: number,
    options: Readonly<ImageSourceReadOptions> = {},
  ): Promise<Uint8Array> {
    const cached = this.#cached(offset, length)
    if (cached !== undefined) return cached
    if (length >= tiffExactRegionBytes) {
      const data = Uint8Array.from(await this.#source.read(offset, length, options))
      this.#store(offset, data)
      return data
    }
    const amount = Math.min(tiffStructuralPrefetchBytes, this.size - offset)
    if (amount >= length && this.#cached(offset, amount, false) === undefined) {
      this.#store(offset, Uint8Array.from(await this.#source.read(offset, amount, options)))
    }
    return this.#cached(offset, length, false) ?? this.#source.read(offset, length, options)
  }

  async readExact(
    offset: number,
    length: number,
    options: Readonly<ImageSourceReadOptions> = {},
  ): Promise<Uint8Array> {
    const cached = this.#cached(offset, length)
    if (cached !== undefined) return cached
    const data = Uint8Array.from(await this.#source.read(offset, length, options))
    this.#store(offset, data)
    return data
  }
}

export { TiffEncodedCacheSource }

const encodedSegmentSpan = (
  description: TiffDescription,
  physicalSegment: number,
): TiffEncodedSpan | undefined => {
  const offset = description.segments.offset(physicalSegment)
  const length = description.segments.byteCount(physicalSegment)
  if (length < 1) return undefined
  return { offset, length }
}

const physicalSegmentsForRow = (
  description: TiffDescription,
  segmentRow: number,
  firstColumn: number,
  lastColumn: number,
): number[] => {
  const indices: number[] = []
  const planes = description.planarConfiguration === 2 ? description.samplesPerPixel : 1
  for (let plane = 0; plane < planes; plane += 1) {
    for (let column = firstColumn; column <= lastColumn; column += 1) {
      indices.push(
        plane * description.segmentsPerPlane + segmentRow * description.segmentsAcross + column,
      )
    }
  }
  return indices
}

const prefetchEncodedRow = async (
  source: TiffEncodedCacheSource,
  description: TiffDescription,
  segmentRow: number,
  firstColumn: number,
  lastColumn: number,
  options: Readonly<ImageSourceReadOptions>,
): Promise<void> => {
  const spans: TiffEncodedSpan[] = []
  for (let column = firstColumn; column <= lastColumn; column += 1) {
    const logicalSegment = segmentRow * description.segmentsAcross + column
    if (description.planarConfiguration === 2) {
      for (let sample = 0; sample < description.samplesPerPixel; sample += 1) {
        const span = encodedSegmentSpan(
          description,
          sample * description.segmentsPerPlane + logicalSegment,
        )
        if (span !== undefined) spans.push(span)
      }
    } else {
      const span = encodedSegmentSpan(description, logicalSegment)
      if (span !== undefined) spans.push(span)
    }
  }
  await source.prefetch(spans, options)
}

/** Samples of a segment that a sparse map file leaves out. GDAL reads them as nodata, or as 0. */
const missingSegment = (
  description: TiffDescription,
  physicalSegment: number,
  bytes: number,
): Uint8Array | undefined => {
  const { littleEndian, missingValue, segments } = description
  if (
    missingValue === undefined ||
    segments.offset(physicalSegment) !== 0 ||
    segments.byteCount(physicalSegment) !== 0
  )
    return undefined
  const output = new Uint8Array(bytes)
  const value = Number(missingValue)
  if (value === 0) return output
  const bits = description.bitsPerSample[0] ?? 0
  const format = description.sampleFormats[0]
  if (![8, 16, 32, 64].includes(bits) || description.bitsPerSample.some((other) => other !== bits))
    throw unsupportedOperation(`TIFF ${bits}-bit samples cannot fill a missing segment`)
  const sample = new DataView(new ArrayBuffer(8))
  if (format === sampleFormatFloat) {
    if (bits === 64) sample.setFloat64(0, value, littleEndian)
    else if (bits === 16) sample.setUint16(0, floatToHalf(value), littleEndian)
    else sample.setFloat32(0, value, littleEndian)
  } else if (Number.isFinite(value)) {
    const low = format === sampleFormatSigned ? -(1n << BigInt(bits - 1)) : 0n
    const high = low + (1n << BigInt(bits)) - 1n
    // Like GDAL, round a fraction and use the closest value when the number does not fit.
    const whole = BigInt(/^-?\d+$/.test(missingValue) ? missingValue : Math.round(value))
    const fitted = whole < low ? low : whole > high ? high : whole
    sample.setBigInt64(0, littleEndian ? fitted : fitted << BigInt(64 - bits), littleEndian)
  }
  const step = bits / 8
  for (let index = 0; index < bytes; index += 1) output[index] = sample.getUint8(index % step)
  return output
}

const readEncodedSegment = async (
  source: ImageSource,
  description: TiffDescription,
  limits: TiffLimits,
  physicalSegment: number,
): Promise<Uint8Array> => {
  const offset = description.segments.offset(physicalSegment)
  const byteCount = description.segments.byteCount(physicalSegment)
  if (byteCount < 1) throw invalidInput('TIFF segment is missing')
  if (byteCount > limits.maxEncodedSegmentBytes) {
    throw limitExceeded(
      `TIFF segment ${physicalSegment} has ${byteCount} encoded bytes; maxEncodedSegmentBytes is ${limits.maxEncodedSegmentBytes}`,
    )
  }
  return readExactly(source, offset, byteCount)
}

const decodeSegment = async (
  source: ImageSource,
  description: TiffDescription,
  limits: TiffLimits,
  physicalSegment: number,
  expectedBytes: number,
  rowBytes: number,
  rows: number,
  predictorStride: number,
): Promise<Uint8Array> => {
  const missing = missingSegment(description, physicalSegment, expectedBytes)
  if (missing) return missing
  const encoded = await readEncodedSegment(source, description, limits, physicalSegment)
  let decoded: Uint8Array
  if (description.logLuvEncoding) {
    decoded = decodeLogLuvSegment(
      encoded,
      description.segmentWidth,
      rows,
      description.logLuvEncoding,
    )
    if (decoded.byteLength !== expectedBytes) {
      throw invalidInput(
        `TIFF SGILog decoder produced ${decoded.byteLength}, expected ${expectedBytes} bytes`,
      )
    }
  } else if (description.compression === compressionNone) {
    // Some writers store the last strip at full height. The rows below the image are padding.
    if (encoded.byteLength < expectedBytes) {
      throw invalidInput(
        `TIFF uncompressed strip has ${encoded.byteLength}, expected ${expectedBytes} bytes`,
      )
    }
    // Copy only when a later in-place step (fill-order reversal or predictor)
    // would mutate the cached encoded bytes. Conversion reads planes without
    // writing to them, so the cached view can be used directly.
    decoded =
      description.fillOrder === 2 || description.predictor === 2 || description.predictor === 3
        ? Uint8Array.from(encoded.subarray(0, expectedBytes))
        : encoded.subarray(0, expectedBytes)
  } else if (description.compression === compressionPackBits) {
    decoded = decodePackBits(encoded, expectedBytes)
  } else if (description.compression === compressionLzw) {
    const maximumBytes = description.ycbcr
      ? rowBytes * Math.ceil(description.segmentHeight / description.ycbcr.verticalSubsampling)
      : expectedBytes
    decoded = decodeLzw(encoded, expectedBytes, maximumBytes)
  } else if (
    description.compression === compressionJpeg2000 ||
    description.compression === compressionJpegXl
  ) {
    const { decodeTiffGraySegment } = await import('./tiff-gray-segment.ts')
    decoded = await decodeTiffGraySegment(
      encoded,
      description.compression === compressionJpegXl,
      description.segmentWidth,
      rows,
      description.bitsPerSample[0] ?? 0,
      limits,
      limits.openJpegXlSequence,
    )
    if (!description.littleEndian && description.bitsPerSample[0] === 16)
      swapSampleBytes(decoded, 2)
  } else if (description.compression === compressionLerc) {
    decoded = await decodeLercSegment(encoded, description, physicalSegment, expectedBytes, rows)
  } else if (description.compression === compressionZstandard) {
    decoded = decodeZstd(encoded, {
      expectedOutputBytes: expectedBytes,
      maxOutputBytes: expectedBytes,
    })
  } else if (description.compression === compressionCcittModifiedHuffman) {
    decoded = decodeCcittModifiedHuffman(
      encoded,
      description.segmentWidth,
      rows,
      rowBytes,
      description.fillOrder,
    )
  } else if (description.compression === compressionCcittGroup3) {
    decoded = decodeCcittGroup3(
      encoded,
      description.segmentWidth,
      rows,
      rowBytes,
      description.fillOrder,
      description.group3TwoDimensional,
    )
  } else if (description.compression === compressionCcittGroup4) {
    decoded = decodeCcittGroup4(
      encoded,
      description.segmentWidth,
      rows,
      rowBytes,
      description.fillOrder,
    )
  } else {
    const maximumBytes = description.ycbcr
      ? rowBytes * Math.ceil(description.segmentHeight / description.ycbcr.verticalSubsampling)
      : rowBytes * description.segmentHeight
    decoded = await decodeDeflate(encoded, expectedBytes, maximumBytes)
  }
  if (
    description.fillOrder === 2 &&
    description.compression !== compressionCcittModifiedHuffman &&
    description.compression !== compressionCcittGroup3 &&
    description.compression !== compressionCcittGroup4
  ) {
    reverseFillOrder(decoded)
  }
  if (description.predictor === 2) {
    const bitDepth =
      description.planarConfiguration === 1
        ? (description.bitsPerSample[0] ?? 8)
        : (description.bitsPerSample[Math.floor(physicalSegment / description.segmentsPerPlane)] ??
          8)
    reversePredictor(
      decoded,
      rowBytes,
      rows,
      description.segmentWidth * predictorStride,
      predictorStride,
      bitDepth,
      description.littleEndian,
    )
  }
  if (description.predictor === 3) {
    const bitDepth =
      description.planarConfiguration === 1
        ? (description.bitsPerSample[0] ?? 8)
        : (description.bitsPerSample[Math.floor(physicalSegment / description.segmentsPerPlane)] ??
          8)
    reverseFloatingPredictor(
      decoded,
      rowBytes,
      rows,
      predictorStride,
      bitDepth,
      description.littleEndian,
    )
  }
  return decoded
}

const hasJpegBoundary = (data: Uint8Array, first: number, second: number): boolean =>
  data[0] === first && data[1] === second

const jpegMarkerEnd = (data: Uint8Array, offset: number): number => {
  const length = uint16(data, offset, false)
  const end = offset + length
  if (length < 2 || end > data.length) throw truncatedInput('TIFF JPEG marker is truncated')
  return end
}

/** Both modern JPEG strips and old interchange streams can carry a header. */
const jpegHeader = (data: Uint8Array) => {
  let transform: number | undefined
  let entropy: Uint8Array | undefined
  if (hasJpegBoundary(data, 0xff, 0xd8)) {
    let offset = 2
    while (offset < data.length) {
      if (data[offset] !== 0xff) throw invalidInput('TIFF JPEG interchange marker is invalid')
      while (data[offset] === 0xff) offset++
      const marker = data[offset++]
      if (marker === undefined || marker === 0xd9) break
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue
      const end = jpegMarkerEnd(data, offset)
      if (marker === 0xda) {
        const eoi = data.at(-2) === 0xff && data.at(-1) === 0xd9
        entropy = data.subarray(end, eoi ? -2 : undefined)
        break
      }
      if (
        marker === 0xee &&
        end - offset >= 14 &&
        String.fromCharCode(...data.subarray(offset + 2, offset + 8)) === 'Adobe\0'
      )
        transform = offset + 13
      offset = end
    }
  }
  return { transform, entropy }
}

const oldJpegStripEntropy = (data: Uint8Array): Uint8Array =>
  hasJpegBoundary(data, 0xff, 0xda) ? data.subarray(jpegMarkerEnd(data, 2)) : data

const jpegWithTables = (tables: Uint8Array | undefined, segment: Uint8Array): Uint8Array => {
  if (!hasJpegBoundary(segment, 0xff, 0xd8))
    throw invalidInput('TIFF JPEG segment is missing its SOI marker')
  if (!tables) return segment
  if (
    !hasJpegBoundary(tables, 0xff, 0xd8) ||
    tables[tables.byteLength - 2] !== 0xff ||
    tables[tables.byteLength - 1] !== 0xd9
  ) {
    throw invalidInput('TIFF JPEGTables must be bounded by SOI and EOI markers')
  }
  const output = new Uint8Array(tables.byteLength + segment.byteLength - 4)
  output.set(tables.subarray(0, tables.byteLength - 2))
  output.set(segment.subarray(2), tables.byteLength - 2)
  return output
}

/** An Adobe segment of the JPEG stream can say YCbCr where the TIFF file says RGB. */
const jpegWithoutTransform = (input: Uint8Array): Uint8Array => {
  const { transform } = jpegHeader(input)
  if (transform === undefined || input[transform] === 0) return input
  const output = Uint8Array.from(input)
  output[transform] = 0
  return output
}

const pushJpegMarker = (output: number[], marker: number, payload: Uint8Array): void => {
  const length = payload.byteLength + 2
  output.push(0xff, marker, length >>> 8, length & 0xff)
  for (const value of payload) output.push(value)
}

const oldJpegStream = (
  description: TiffDescription,
  entropy: Uint8Array,
  rows: number,
): Uint8Array => {
  const oldJpeg = description.oldJpeg
  if (!oldJpeg) {
    throw unsupportedOperation(
      'TIFF old-style JPEG strips require a complete stream or JPEG table tags',
    )
  }
  if (description.segmentWidth > 65_535 || rows > 65_535) {
    throw unsupportedOperation('TIFF old-style JPEG segment dimensions exceed baseline JPEG limits')
  }
  const header: number[] = [0xff, 0xd8]
  if (
    description.photometric === photometricRgb ||
    description.photometric === photometricSeparated
  ) {
    pushJpegMarker(header, 0xee, Uint8Array.of(0x41, 0x64, 0x6f, 0x62, 0x65, 0, 0, 100, 0, 0, 0, 0))
  }
  for (let sample = 0; sample < description.samplesPerPixel; sample += 1) {
    const quantization = oldJpeg.quantizationTables[sample]
    const dc = oldJpeg.dcTables[sample]
    const ac = oldJpeg.acTables[sample]
    if (!quantization || !dc || !ac) throw invalidInput('TIFF old-style JPEG table is missing')
    const dqt = new Uint8Array(65)
    dqt[0] = sample
    dqt.set(quantization, 1)
    pushJpegMarker(header, 0xdb, dqt)
    const dhtDc = new Uint8Array(dc.byteLength + 1)
    dhtDc[0] = sample
    dhtDc.set(dc, 1)
    pushJpegMarker(header, 0xc4, dhtDc)
    const dhtAc = new Uint8Array(ac.byteLength + 1)
    dhtAc[0] = 0x10 | sample
    dhtAc.set(ac, 1)
    pushJpegMarker(header, 0xc4, dhtAc)
  }
  if (oldJpeg.restartInterval > 0) {
    pushJpegMarker(
      header,
      0xdd,
      Uint8Array.of(oldJpeg.restartInterval >>> 8, oldJpeg.restartInterval & 0xff),
    )
  }
  const frame = new Uint8Array(6 + description.samplesPerPixel * 3)
  frame[0] = 8
  frame[1] = rows >>> 8
  frame[2] = rows & 0xff
  frame[3] = description.segmentWidth >>> 8
  frame[4] = description.segmentWidth & 0xff
  frame[5] = description.samplesPerPixel
  for (let sample = 0; sample < description.samplesPerPixel; sample += 1) {
    const component = 6 + sample * 3
    frame[component] =
      description.photometric === photometricRgb
        ? ([0x52, 0x47, 0x42][sample] ?? sample + 1)
        : sample + 1
    frame[component + 1] =
      ((oldJpeg.horizontalSampling[sample] ?? 1) << 4) | (oldJpeg.verticalSampling[sample] ?? 1)
    frame[component + 2] = sample
  }
  pushJpegMarker(header, 0xc0, frame)
  const scan = new Uint8Array(1 + description.samplesPerPixel * 2 + 3)
  scan[0] = description.samplesPerPixel
  for (let sample = 0; sample < description.samplesPerPixel; sample += 1) {
    scan[1 + sample * 2] = frame[6 + sample * 3] ?? sample + 1
    scan[2 + sample * 2] = (sample << 4) | sample
  }
  scan[scan.byteLength - 3] = 0
  scan[scan.byteLength - 2] = 63
  scan[scan.byteLength - 1] = 0
  pushJpegMarker(header, 0xda, scan)
  const entropyLength =
    entropy[entropy.byteLength - 2] === 0xff && entropy[entropy.byteLength - 1] === 0xd9
      ? entropy.byteLength - 2
      : entropy.byteLength
  const output = new Uint8Array(header.length + entropyLength + 2)
  output.set(header)
  output.set(entropy.subarray(0, entropyLength), header.length)
  output.set([0xff, 0xd9], header.length + entropyLength)
  return output
}

/** Stored ink samples. PhotometricInterpretation and InkSet define them, not JPEG conventions. */
const jpegCmykSamples = (description: TiffDescription): boolean =>
  description.compression === compressionJpeg && description.photometric === photometricSeparated

/** The rgb8 pixels of the first `height` rows of a segment that has its own codec. */
const segmentPixels = async (
  decoder: ImageDecoder,
  width: number,
  height: number,
  label: string,
): Promise<Uint8Array> => {
  if (decoder.pixelFormat !== 'rgb8' || decoder.width !== width || decoder.height < height)
    throw invalidInput(
      `${label} dimensions ${decoder.width}x${decoder.height} do not match ${width}x${height}`,
    )
  const output = new Uint8Array(width * height * 3)
  for await (const block of decoder.decode({ x: 0, y: 0, width, height })) {
    if (block.format !== 'rgb8') throw invalidInput(`${label} changed pixel format`)
    for (let row = 0; row < block.height; row += 1) {
      const sourceStart = row * block.stride
      const targetStart = ((block.y + row) * width + block.x) * 3
      output.set(block.data.subarray(sourceStart, sourceStart + block.width * 3), targetStart)
    }
  }
  return output
}

const decodeJpegSegment = async (
  source: ImageSource,
  description: TiffDescription,
  limits: TiffLimits,
  physicalSegment: number,
  rows: number,
): Promise<Uint8Array> => {
  const missing = missingSegment(description, physicalSegment, description.segmentWidth * rows * 3)
  if (missing) return missing
  let encoded = await readEncodedSegment(source, description, limits, physicalSegment)
  if (
    description.compression === compressionOldJpeg &&
    description.oldJpeg &&
    !hasJpegBoundary(encoded, 0xff, 0xd8)
  ) {
    const interchangeEntropy =
      description.segments.length === 1 && description.jpegInterchange
        ? jpegHeader(description.jpegInterchange).entropy
        : undefined
    encoded = oldJpegStream(description, oldJpegStripEntropy(interchangeEntropy ?? encoded), rows)
  } else if (!hasJpegBoundary(encoded, 0xff, 0xd8) && description.jpegInterchange) {
    encoded = description.jpegInterchange
  }
  encoded = jpegWithTables(
    description.compression === compressionJpeg ? description.jpegTables : undefined,
    encoded,
  )
  // TIFF's PhotometricInterpretation is authoritative for JPEG component semantics.
  const rgb = description.photometric === photometricRgb
  if (rgb) encoded = jpegWithoutTransform(encoded)
  const colors = description.jpegYcbcr
  const decoder = await decodeJpeg(
    new MemorySource(encoded),
    limits,
    rgb || colors ? { pdfColorTransform: 0 } : {},
  )
  const pixels = await segmentPixels(decoder, description.segmentWidth, rows, 'TIFF JPEG segment')
  if (colors)
    for (let index = 0; index < pixels.byteLength; index += 3) {
      const color = ycbcrSamplesRgb(
        colors,
        pixels[index] ?? 0,
        pixels[index + 1] ?? 0,
        pixels[index + 2] ?? 0,
      )
      pixels[index] = color >>> 16
      pixels[index + 1] = color >>> 8
      pixels[index + 2] = color
    }
  return pixels
}

const decodeJpegRasterSegment = async (
  source: ImageSource,
  description: TiffDescription,
  limits: TiffLimits,
  physicalSegment: number,
  rows: number,
): Promise<Uint8Array> => {
  const convertToRgb =
    description.samplesPerPixel === 3 &&
    (description.photometric === photometricRgb || description.photometric === photometricYCbCr)
  if (convertToRgb) return decodeJpegSegment(source, description, limits, physicalSegment, rows)

  const missing = missingSegment(
    description,
    physicalSegment,
    description.segmentWidth * rows * description.samplesPerPixel,
  )
  if (missing) return missing
  const encoded = jpegWithTables(
    description.jpegTables,
    await readEncodedSegment(source, description, limits, physicalSegment),
  )
  const transform = jpegCmykSamples(description) ? jpegHeader(encoded).transform : undefined
  const { decodeTiffJpegRaster } = await import('./tiff-jpeg-raster.ts')
  return decodeTiffJpegRaster(
    encoded,
    description.segmentWidth,
    rows,
    description.samplesPerPixel,
    limits,
    transform !== undefined && encoded[transform] === 2,
  )
}

const decodeJpeg2000Segment = async (
  source: ImageSource,
  description: TiffDescription,
  limits: TiffLimits,
  physicalSegment: number,
  rows: number,
): Promise<Uint8Array> => {
  const encoded = await readEncodedSegment(source, description, limits, physicalSegment)
  const { codestreamDecoder } = await import('./jpeg2000-codestream.ts')
  const decoder = codestreamDecoder(encoded, {
    ...limits,
    colorSpace: description.compression === compressionAperioJpeg2000Ycbcr ? 'ycbcr' : 'rgb',
  })
  return segmentPixels(decoder, description.segmentWidth, rows, 'TIFF JPEG 2000 segment')
}

const decodeWebpSegment = async (
  source: ImageSource,
  description: TiffDescription,
  limits: TiffLimits,
  physicalSegment: number,
  rows: number,
): Promise<Uint8Array> => {
  const createDecoder = limits.webpCodec?.createDecoder
  if (!createDecoder) {
    throw unsupportedOperation(
      `TIFF compression ${compressionWebp} (${tiffCompressionName(compressionWebp)}) requires an explicitly composed WebP codec`,
    )
  }
  const missing = missingSegment(
    description,
    physicalSegment,
    description.segmentWidth * rows * description.samplesPerPixel,
  )
  if (missing) return missing
  const encoded = await readEncodedSegment(source, description, limits, physicalSegment)
  const decoder = await createDecoder(new MemorySource(encoded), limits)
  if (decoder.width !== description.segmentWidth || decoder.height !== rows) {
    throw invalidInput(
      `TIFF WebP segment dimensions ${decoder.width}x${decoder.height} do not match ${description.segmentWidth}x${rows}`,
    )
  }
  if (decoder.pixelFormat !== 'rgb8' && decoder.pixelFormat !== 'rgba8') {
    throw invalidInput(`TIFF WebP segment produced ${decoder.pixelFormat} pixels`)
  }
  if (description.samplesPerPixel === 4 && decoder.pixelFormat !== 'rgba8') {
    throw invalidInput('TIFF WebP RGBA segment did not produce alpha')
  }
  const output = new Uint8Array(description.segmentWidth * rows * description.samplesPerPixel)
  const sourceChannels = decoder.pixelFormat === 'rgb8' ? 3 : 4
  let nextRow = 0
  for await (const block of decoder.decode()) {
    if (
      block.x !== 0 ||
      block.y !== nextRow ||
      block.width !== description.segmentWidth ||
      block.y + block.height > rows ||
      !hasCompleteRows(block, decoder.pixelFormat, block.width * sourceChannels)
    ) {
      throw invalidInput('TIFF WebP segment produced malformed pixel rows')
    }
    for (let row = 0; row < block.height; row += 1) {
      const sourceRow = row * block.stride
      const targetRow = (block.y + row) * description.segmentWidth * description.samplesPerPixel
      if (sourceChannels === description.samplesPerPixel) {
        output.set(
          block.data.subarray(
            sourceRow,
            sourceRow + description.segmentWidth * description.samplesPerPixel,
          ),
          targetRow,
        )
      } else {
        for (let x = 0; x < description.segmentWidth; x += 1) {
          const sourcePixel = sourceRow + x * sourceChannels
          const targetPixel = targetRow + x * description.samplesPerPixel
          output[targetPixel] = block.data[sourcePixel] ?? 0
          output[targetPixel + 1] = block.data[sourcePixel + 1] ?? 0
          output[targetPixel + 2] = block.data[sourcePixel + 2] ?? 0
        }
      }
    }
    nextRow += block.height
  }
  if (nextRow !== rows) {
    throw truncatedInput(`TIFF WebP segment produced ${nextRow} of ${rows} rows`)
  }
  return output
}

const chunkySegmentBytes = (
  description: TiffDescription,
  rowBytes: number,
  rows: number,
): number =>
  description.ycbcr
    ? rowBytes * Math.ceil(rows / description.ycbcr.verticalSubsampling)
    : rowBytes * rows

const decodedSegmentStorageBytes = (description: TiffDescription, rows: number): bigint => {
  if (jpegCmykSamples(description)) return BigInt(description.segmentWidth) * BigInt(rows) * 4n
  if (
    description.compression === compressionOldJpeg ||
    description.compression === compressionJpeg ||
    description.compression === compressionAperioJpeg2000Ycbcr ||
    description.compression === compressionAperioJpeg2000Mct
  ) {
    return BigInt(description.segmentWidth) * BigInt(rows) * 3n
  }
  if (description.compression === compressionWebp) {
    return BigInt(description.segmentWidth) * BigInt(rows) * BigInt(description.samplesPerPixel)
  }
  let bytes = 0n
  for (const rowBytes of description.rowBytes) {
    const storedRows =
      description.ycbcr && description.planarConfiguration === 1
        ? Math.ceil(rows / description.ycbcr.verticalSubsampling)
        : rows
    bytes += BigInt(rowBytes) * BigInt(storedRows)
  }
  return bytes
}

const largestEncodedSegmentBytes = (
  description: TiffDescription,
  segmentRow: number,
  firstSegmentColumn: number,
  segmentColumns: number,
): bigint => {
  let largest = 0
  const planes = description.planarConfiguration === 2 ? description.samplesPerPixel : 1
  for (let plane = 0; plane < planes; plane += 1) {
    const planeOffset = plane * description.segmentsPerPlane
    for (let column = 0; column < segmentColumns; column += 1) {
      const logicalSegment = segmentRow * description.segmentsAcross + firstSegmentColumn + column
      const byteCount = description.segments.byteCount(planeOffset + logicalSegment)
      if (byteCount > largest) largest = byteCount
    }
  }
  return BigInt(largest)
}

const validateDecodedWorkingPeak = (
  description: TiffDescription,
  limits: TiffLimits,
  segmentRow: number,
  firstSegmentColumn: number,
  segmentColumns: number,
  segmentRows: number,
  outputBytes: bigint,
  label: string,
): void => {
  if (!Number.isSafeInteger(segmentColumns) || segmentColumns < 1 || outputBytes < 0n) {
    throw limitExceeded(`${label} working-memory geometry is invalid`)
  }
  let conversionScratch = 0n
  if (description.predictor === 3) {
    for (const rowBytes of description.rowBytes) {
      conversionScratch =
        conversionScratch > BigInt(rowBytes) ? conversionScratch : BigInt(rowBytes)
    }
  }
  const peak =
    decodedSegmentStorageBytes(description, segmentRows) * BigInt(segmentColumns) +
    largestEncodedSegmentBytes(description, segmentRow, firstSegmentColumn, segmentColumns) +
    outputBytes +
    conversionScratch
  if (peak > BigInt(limits.maxDecodedBytes)) {
    throw limitExceeded(
      `${label} needs up to ${peak} decoded working bytes; maxDecodedBytes is ${limits.maxDecodedBytes}`,
    )
  }
}

const regionFor = (description: TiffDescription, request: DecodeRequest): Region => {
  const x = request.x ?? 0
  const y = request.y ?? 0
  const width = request.width ?? description.width - x
  const height = request.height ?? description.height - y
  if (
    !Number.isSafeInteger(x) ||
    !Number.isSafeInteger(y) ||
    !Number.isSafeInteger(width) ||
    !Number.isSafeInteger(height) ||
    x < 0 ||
    y < 0 ||
    width < 1 ||
    height < 1 ||
    x + width > description.width ||
    y + height > description.height
  ) {
    throw invalidInput('TIFF decode region is invalid')
  }
  return { x, y, width, height }
}

const packedSample = (
  data: Uint8Array,
  bitOffset: number,
  bitDepth: number,
  littleEndian: boolean,
): number => {
  if (bitDepth === 16) {
    if ((bitOffset & 7) !== 0) {
      throw unsupportedOperation('TIFF 16-bit samples must be byte-aligned')
    }
    return uint16(data, bitOffset >>> 3, littleEndian)
  }
  if (bitDepth <= 8) {
    const byte = data[bitOffset >>> 3]
    if (byte === undefined) throw truncatedInput('TIFF packed sample is truncated')
    const shift = 8 - bitDepth - (bitOffset & 7)
    if (shift >= 0) return (byte >>> shift) & ((1 << bitDepth) - 1)
  }
  return readPackedUnsigned(data, bitOffset, bitDepth)
}

const sampleAt = (
  planes: readonly Uint8Array[],
  description: TiffDescription,
  rowWithinStrip: number,
  x: number,
  sample: number,
): number => {
  const bitDepth = description.bitsPerSample[sample]
  if (bitDepth === undefined) throw invalidInput('TIFF sample index is invalid')
  if (description.planarConfiguration === 2) {
    const plane = planes[sample]
    if (!plane) throw truncatedInput('TIFF sample plane is missing')
    const rowBytes = description.rowBytes[sample]
    if (rowBytes === undefined) throw invalidInput('TIFF sample row size is missing')
    const bitOffset = rowWithinStrip * rowBytes * 8 + x * bitDepth
    if (bitDepth === 8) {
      const value = plane[bitOffset >>> 3]
      if (value === undefined) throw truncatedInput('TIFF sample is truncated')
      return value
    }
    return packedSample(plane, bitOffset, bitDepth, description.littleEndian)
  }

  const plane = planes[0]
  if (!plane) throw truncatedInput('TIFF chunky strip is missing')
  const pixelBits = description.bitsPerPixel
  const rowBytes = description.rowBytes[0]
  const sampleOffset = description.sampleBitOffsets[sample]
  if (rowBytes === undefined || sampleOffset === undefined) {
    throw invalidInput('TIFF chunky sample layout is missing')
  }
  const bitOffset = rowWithinStrip * rowBytes * 8 + x * pixelBits + sampleOffset
  if (bitDepth === 8) {
    const value = plane[bitOffset >>> 3]
    if (value === undefined) throw truncatedInput('TIFF sample is truncated')
    return value
  }
  return packedSample(plane, bitOffset, bitDepth, description.littleEndian)
}

const numericSampleAt = (
  views: readonly DataView[],
  description: TiffDescription,
  rowWithinSegment: number,
  x: number,
  sample: number,
): number => {
  const bitDepth = description.bitsPerSample[sample]
  if (bitDepth === undefined || (bitDepth & 7) !== 0) {
    throw invalidInput('TIFF numeric CMYK sample layout is invalid')
  }
  const bytesPerSample = bitDepth >>> 3
  const planeIndex = description.planarConfiguration === 2 ? sample : 0
  const view = views[planeIndex]
  let source: number
  if (description.planarConfiguration === 2) {
    const rowBytes = description.rowBytes[sample]
    if (rowBytes === undefined) throw invalidInput('TIFF numeric CMYK row size is missing')
    source = rowWithinSegment * rowBytes + x * bytesPerSample
  } else {
    const rowBytes = description.rowBytes[0]
    const sampleBitOffset = description.sampleBitOffsets[sample]
    if (rowBytes === undefined || sampleBitOffset === undefined || (sampleBitOffset & 7) !== 0) {
      throw invalidInput('TIFF numeric CMYK chunky layout is invalid')
    }
    source =
      rowWithinSegment * rowBytes + x * (description.bitsPerPixel >>> 3) + (sampleBitOffset >>> 3)
  }
  if (!view || source < 0 || source + bytesPerSample > view.byteLength) {
    throw truncatedInput('TIFF numeric CMYK sample is truncated')
  }
  const sampleFormat = description.sampleFormats[sample]
  if (sampleFormat === sampleFormatSigned) {
    if (bitDepth === 8) return view.getInt8(source)
    if (bitDepth === 16) return view.getInt16(source, description.littleEndian)
  } else if (sampleFormat === sampleFormatFloat) {
    if (bitDepth === 16) {
      return halfFloat(view.getUint16(source, description.littleEndian))
    }
    if (bitDepth === 32) return view.getFloat32(source, description.littleEndian)
    if (bitDepth === 64) return view.getFloat64(source, description.littleEndian)
  }
  throw invalidInput('TIFF numeric CMYK sample format is invalid')
}

/** Copy stored samples that touch each other, as big-endian samples. */
const copyRun = (
  output: Uint8Array,
  target: number,
  plane: Uint8Array,
  source: number,
  bytes: number,
  bytesPerSample: number,
  littleEndian: boolean,
): void => {
  if (bytesPerSample === 1 || !littleEndian) {
    output.set(plane.subarray(source, source + bytes), target)
    return
  }
  if (bytesPerSample === 2) {
    for (let i = 0; i < bytes; i += 2) {
      output[target + i] = plane[source + i + 1] ?? 0
      output[target + i + 1] = plane[source + i] ?? 0
    }
    return
  }
  if (bytesPerSample === 4) {
    for (let i = 0; i < bytes; i += 4) {
      output[target + i] = plane[source + i + 3] ?? 0
      output[target + i + 1] = plane[source + i + 2] ?? 0
      output[target + i + 2] = plane[source + i + 1] ?? 0
      output[target + i + 3] = plane[source + i] ?? 0
    }
    return
  }
  const last = bytesPerSample - 1
  for (let i = 0; i < bytes; i += bytesPerSample)
    for (let byte = 0; byte <= last; byte += 1)
      output[target + i + byte] = plane[source + i + last - byte] ?? 0
}

/**
 * Copy `width` pixels of one row from `x` as big-endian samples. Smaller samples get zero bytes in
 * front. `planeStride` is the distance between output channels, or 0 when they are interleaved.
 */
const writeRawRow = (
  output: Uint8Array,
  target: number,
  planes: readonly Uint8Array[],
  description: TiffDescription,
  row: number,
  x: number,
  width: number,
  channels: number,
  outputBytesPerSample: number,
  planeStride: number,
): void => {
  const separate = description.planarConfiguration === 2
  const { littleEndian } = description
  if (description.bitsPerPixel === 1) {
    // A row ends on a byte boundary. Keep the stored bit, including for WhiteIsZero.
    const plane = planes[0]
    const start = row * (description.rowBytes[0] ?? 0)
    if (!plane || start + Math.ceil((x + width) / 8) > plane.length)
      throw truncatedInput('The TIFF row is cut off. Copy the whole file and try again.')
    for (let i = 0; i < width; i++) {
      const bit = x + i
      output[target + i] = ((plane[start + (bit >>> 3)] ?? 0) >>> (7 - (bit & 7))) & 1
    }
    return
  }
  const pixelBytes = description.bitsPerPixel >>> 3
  const targetStep = outputBytesPerSample * (planeStride === 0 ? channels : 1)
  // Interleaved samples without gaps on both sides are one run.
  let packed = !separate && planeStride === 0 && pixelBytes === targetStep
  for (let sample = 0; sample < channels && packed; sample += 1)
    packed =
      description.bitsPerSample[sample] === outputBytesPerSample * 8 &&
      description.sampleBitOffsets[sample] === sample * outputBytesPerSample * 8
  const runs = packed ? 1 : channels
  for (let sample = 0; sample < runs; sample += 1) {
    const bitDepth = description.bitsPerSample[sample]
    const rowBytes = description.rowBytes[separate ? sample : 0]
    const bitOffset = separate ? 0 : description.sampleBitOffsets[sample]
    if (
      bitDepth === undefined ||
      rowBytes === undefined ||
      bitOffset === undefined ||
      ((bitDepth | bitOffset) & 7) !== 0
    )
      throw invalidInput('TIFF raw numeric sample layout is invalid')
    const bytesPerSample = bitDepth >>> 3
    const step = separate ? bytesPerSample : pixelBytes
    const source = row * rowBytes + x * step + (bitOffset >>> 3)
    const plane = planes[separate ? sample : 0]
    const end = packed ? source + width * step : source + (width - 1) * step + bytesPerSample
    if (!plane || end > plane.byteLength) throw truncatedInput('TIFF numeric sample is truncated')
    const start = target + sample * (planeStride || outputBytesPerSample)
    if (packed || (step === bytesPerSample && targetStep === bytesPerSample)) {
      copyRun(output, start, plane, source, width * step, bytesPerSample, littleEndian)
      continue
    }
    const padding = outputBytesPerSample - bytesPerSample
    for (let column = 0; column < width; column += 1) {
      const from = source + column * step
      const to = start + column * targetStep
      for (let byte = 0; byte < padding; byte += 1) output[to + byte] = 0
      for (let byte = 0; byte < bytesPerSample; byte += 1)
        output[to + padding + byte] =
          plane[from + (littleEndian ? bytesPerSample - 1 - byte : byte)] ?? 0
    }
  }
}

const scaleSample = (value: number, bits: number, maximum: 255 | 65_535): number => {
  if (maximum === 255) {
    return bits === 8 ? value : Math.round((value * 255) / ((1 << bits) - 1))
  }
  return bits === 16 ? value : Math.round((value * 65_535) / (2 ** bits - 1))
}

const clampByte = (value: number): number => Math.max(0, Math.min(255, Math.round(value)))

const cmykCoverage = (value: number, sample: number, description: TiffDescription): number => {
  if (description.sampleFormats[sample] === sampleFormatUnsigned) {
    const low = description.cmykDotRange?.[sample * 2] ?? 0
    const high = description.cmykDotRange?.[sample * 2 + 1] ?? 255
    return clampByte(((value - low) * 255) / (high - low))
  }
  const range = description.displayRanges?.[sample]
  if (!range) throw invalidInput('TIFF numeric CMYK display range is missing')
  if (Number.isNaN(value) || value <= range.black) return 0
  if (value >= range.white) return 255
  return Math.floor(
    Math.round(((value - range.black) * 65_535) / (range.white - range.black)) / 257,
  )
}

const ycbcrSampleAt = (
  planes: readonly Uint8Array[],
  description: TiffDescription,
  row: number,
  x: number,
  sample: number,
): number => {
  const ycbcr = description.ycbcr
  if (!ycbcr) throw invalidInput('TIFF YCbCr metadata is missing')
  if (description.planarConfiguration === 2) {
    return sampleAt(planes, description, row, x, sample)
  }
  const plane = planes[0]
  if (!plane) throw truncatedInput('TIFF YCbCr segment is missing')
  const horizontal = ycbcr.horizontalSubsampling
  const vertical = ycbcr.verticalSubsampling
  const unitYCount = horizontal * vertical
  const unitBytes = unitYCount + 2
  const unitsAcross = Math.ceil(description.segmentWidth / horizontal)
  const unitX = Math.floor(x / horizontal)
  const unitY = Math.floor(row / vertical)
  const unitOffset = (unitY * unitsAcross + unitX) * unitBytes
  const offset =
    sample === 0
      ? unitOffset + (row % vertical) * horizontal + (x % horizontal)
      : unitOffset + unitYCount + sample - 1
  const value = plane[offset]
  if (value === undefined) throw truncatedInput('TIFF YCbCr data unit is truncated')
  return value
}

const ycbcrRgb = (
  planes: readonly Uint8Array[],
  description: TiffDescription,
  row: number,
  x: number,
): number => {
  const ycbcr = description.ycbcr
  if (!ycbcr) throw invalidInput('TIFF YCbCr metadata is missing')
  return ycbcrSamplesRgb(
    ycbcr,
    ycbcrSampleAt(planes, description, row, x, 0),
    ycbcrSampleAt(planes, description, row, x, 1),
    ycbcrSampleAt(planes, description, row, x, 2),
  )
}

const ycbcrSamplesRgb = (
  ycbcr: YCbCrColors,
  storedY: number,
  storedCb: number,
  storedCr: number,
): number => {
  const reference = ycbcr.referenceBlackWhite
  const y = ((storedY - (reference[0] ?? 0)) * 255) / ((reference[1] ?? 255) - (reference[0] ?? 0))
  const cb =
    ((storedCb - (reference[2] ?? 128)) * 127) / ((reference[3] ?? 255) - (reference[2] ?? 128))
  const cr =
    ((storedCr - (reference[4] ?? 128)) * 127) / ((reference[5] ?? 255) - (reference[4] ?? 128))
  const red = y + cr * (2 - 2 * ycbcr.lumaRed)
  const blue = y + cb * (2 - 2 * ycbcr.lumaBlue)
  const green = (y - ycbcr.lumaBlue * blue - ycbcr.lumaRed * red) / ycbcr.lumaGreen
  return (clampByte(red) << 16) | (clampByte(green) << 8) | clampByte(blue)
}

const unassociate = (value: number, alpha: number, maximum: 255 | 65_535): number =>
  alpha === 0
    ? 0
    : alpha === maximum
      ? value
      : Math.min(maximum, Math.round((value * maximum) / alpha))

const writeUint16BigEndian = (output: Uint8Array, offset: number, value: number): void => {
  output[offset] = value >>> 8
  output[offset + 1] = value
}

const rasterSampleType = (description: TiffDescription): RasterSampleType => {
  const bits = description.bitsPerSample[0]
  const format = description.sampleFormats[0]
  if (format === sampleFormatUnsigned) {
    if (bits === 1 || bits === 8) return 'uint8'
    if (bits === 16) return 'uint16'
    if (bits === 32) return 'uint32'
    if (bits === 64) return 'uint64'
  } else if (format === sampleFormatSigned) {
    if (bits === 8) return 'int8'
    if (bits === 16) return 'int16'
    if (bits === 32) return 'int32'
    if (bits === 64) return 'int64'
  } else if (format === sampleFormatFloat) {
    if (bits === 16) return 'float16'
    if (bits === 32) return 'float32'
    if (bits === 64) return 'float64'
  }
  throw unsupportedOperation('TIFF raster sample type is unsupported')
}

const decodeRasterPlanes = async (
  source: ImageSource,
  description: TiffDescription,
  limits: TiffLimits,
  logicalSegment: number,
  segmentRows: number,
): Promise<readonly Uint8Array[]> => {
  if (description.compression === compressionJpeg) {
    if (description.planarConfiguration !== 1) {
      throw unsupportedOperation(
        `TIFF JPEG native raster decoding does not support photometric ${description.photometric} with ${description.samplesPerPixel} sample(s) and planar configuration ${description.planarConfiguration}`,
      )
    }
    return [await decodeJpegRasterSegment(source, description, limits, logicalSegment, segmentRows)]
  }
  if (description.compression === compressionWebp)
    return [await decodeWebpSegment(source, description, limits, logicalSegment, segmentRows)]
  if (description.planarConfiguration === 1) {
    const rowBytes = description.rowBytes[0]
    if (rowBytes === undefined) throw invalidInput('TIFF chunky row size is missing')
    return [
      await decodeSegment(
        source,
        description,
        limits,
        logicalSegment,
        rowBytes * segmentRows,
        rowBytes,
        segmentRows,
        description.samplesPerPixel,
      ),
    ]
  }
  const planes: Uint8Array[] = []
  for (let sample = 0; sample < description.samplesPerPixel; sample += 1) {
    const rowBytes = description.rowBytes[sample]
    if (rowBytes === undefined) throw invalidInput('TIFF planar row size is missing')
    planes.push(
      await decodeSegment(
        source,
        description,
        limits,
        sample * description.segmentsPerPlane + logicalSegment,
        rowBytes * segmentRows,
        rowBytes,
        segmentRows,
        1,
      ),
    )
  }
  return planes
}

class TiffRasterDecoder implements RasterDecoder {
  readonly width: number
  readonly height: number
  readonly format: RasterFormat
  readonly #source: TiffEncodedCacheSource
  readonly #description: TiffDescription
  readonly #limits: TiffLimits
  readonly #bytesPerSample: 1 | 2 | 4 | 8
  /** Uncompressed strips whose rows can be read alone. */
  readonly #plainRows: boolean
  readonly storage: ScientificPlaneStorage

  constructor(source: ImageSource, description: TiffDescription, limits: TiffLimits) {
    this.#source =
      source instanceof TiffEncodedCacheSource ? source : new TiffEncodedCacheSource(source)
    this.#description = description
    this.#limits = limits
    this.width = description.width
    this.height = description.height
    const bits = description.bitsPerSample[0] ?? 0
    this.#bytesPerSample = bits === 64 ? 8 : bits === 32 ? 4 : bits === 16 ? 2 : 1
    this.format = Object.freeze({
      sampleType: rasterSampleType(description),
      channels: description.samplesPerPixel,
      planar: description.planarConfiguration === 2,
    })
    const { tiled, compression, fillOrder, predictor, segmentWidth, segmentHeight } = description
    this.#plainRows =
      !tiled && compression === compressionNone && fillOrder === 1 && predictor === 1
    // One compressed strip holds the complete picture, so its decoder can only move down.
    const forward = !tiled && !this.#plainRows && description.segmentsDown === 1
    this.storage = {
      tile: [segmentWidth, this.#plainRows || forward ? 1 : segmentHeight],
      forward,
      // The strip is decoded to its end before the first row is given out.
      ...(forward ? { ahead: this.height } : {}),
    }
  }

  // Sparse TIFF profiles can skip absent tiles without bypassing the lazy
  // segment index or changing how ordinary decoders handle missing segments.
  static async tilePresence(
    decoder: RasterDecoder,
    row: number,
    first: number,
    last: number,
    options: Readonly<AbortOptions> = {},
  ): Promise<Uint8Array> {
    throwIfAborted(options.signal)
    if (!(decoder instanceof TiffRasterDecoder)) throw invalidInput('Expected TIFF raster decoder')
    const image = decoder.#description
    if (
      !image.tiled ||
      image.planarConfiguration !== 1 ||
      !Number.isSafeInteger(row) ||
      row < 0 ||
      row >= image.segmentsDown ||
      !Number.isSafeInteger(first) ||
      first < 0 ||
      !Number.isSafeInteger(last) ||
      last < first ||
      last >= image.segmentsAcross
    )
      throw invalidInput('Invalid chunky TIFF tile selection')
    const indices = physicalSegmentsForRow(image, row, first, last)
    await image.segments.ensure(decoder.#source, indices, options)
    const present = new Uint8Array(indices.length)
    for (const [i, index] of indices.entries()) {
      const offset = image.segments.offset(index)
      const size = image.segments.byteCount(index)
      if (offset === 0 && size === 0) continue
      if (offset < 8 || size < 1) throw invalidInput('Invalid TIFF tile offset or byte count')
      present[i] = 1
    }
    return present
  }

  /** Copy rows out of decoded segments. `planes[0]` starts at `segmentX`, `segmentY`. */
  #output(
    region: Region,
    imageY: number,
    rows: number,
    segments: readonly (readonly Uint8Array[])[],
    firstSegmentColumn: number,
    segmentY: number,
  ): RasterBlock {
    const { segmentWidth } = this.#description
    const { channels, planar } = this.format
    const pixelBytes = this.#bytesPerSample * (planar ? 1 : channels)
    const rowBytes = region.width * pixelBytes
    const planeStride = rowBytes * rows
    const outputBytes = planeStride * (planar ? channels : 1)
    if (!Number.isSafeInteger(outputBytes) || outputBytes > this.#limits.maxDecodedBytes) {
      throw limitExceeded(
        `TIFF raster block needs ${outputBytes} bytes; maxDecodedBytes is ${this.#limits.maxDecodedBytes}`,
      )
    }
    const output = new Uint8Array(outputBytes)
    for (const [index, planes] of segments.entries()) {
      const segmentX = (firstSegmentColumn + index) * segmentWidth
      const copyStart = Math.max(region.x, segmentX)
      const copyEnd = Math.min(region.x + region.width, segmentX + segmentWidth, this.width)
      for (let localY = 0; localY < rows; localY += 1)
        writeRawRow(
          output,
          localY * rowBytes + (copyStart - region.x) * pixelBytes,
          planes,
          this.#description,
          imageY + localY - segmentY,
          copyStart - segmentX,
          copyEnd - copyStart,
          channels,
          this.#bytesPerSample,
          planar ? planeStride : 0,
        )
    }
    return {
      x: 0,
      y: imageY - region.y,
      width: region.width,
      height: rows,
      stride: rowBytes,
      ...(planar ? { planeStride } : {}),
      format: this.format,
      data: output,
    }
  }

  /** Fill `target` with complete rows of uncompressed strips. Strips that touch are one read. */
  async #readRows(
    sample: number,
    top: number,
    target: Uint8Array,
    options: Readonly<ImageSourceReadOptions>,
  ): Promise<void> {
    const { segments, segmentHeight, segmentsPerPlane, rowBytes } = this.#description
    const bytes = rowBytes[sample] ?? 0
    const bottom = top + target.byteLength / bytes
    let start = 0
    let end = 0
    // Adjacent strips are read at once. A run is the bytes from `start` to `end`, for `at`.
    let at = 0
    const finishRun = async () => {
      if (end > start)
        await this.#source.copyStrip(start, target.subarray(at, at + end - start), options)
      start = end = 0
    }
    for (let row = top; row < bottom; ) {
      const strip = Math.floor(row / segmentHeight)
      const stripTop = strip * segmentHeight
      const index = sample * segmentsPerPlane + strip
      const expected = Math.min(segmentHeight, this.height - stripTop) * bytes
      const next = Math.min(bottom, stripTop + segmentHeight)
      const filled = (row - top) * bytes
      const missing = missingSegment(this.#description, index, (next - row) * bytes)
      if (missing) {
        await finishRun()
        target.set(missing, filled)
      } else {
        if (segments.byteCount(index) < expected)
          throw invalidInput(
            `TIFF uncompressed strip has ${segments.byteCount(index)}, expected ${expected} bytes`,
          )
        const from = segments.offset(index) + (row - stripTop) * bytes
        if (from !== end) {
          await finishRun()
          start = from
          at = filled
        }
        end = from + (next - row) * bytes
      }
      row = next
    }
    await finishRun()
  }

  async *#decodeRows(
    region: Region,
    { signal, counter }: RasterDecodeRequest,
  ): AsyncGenerator<RasterBlock> {
    const options = signal === undefined ? {} : { signal }
    const { rowBytes, segmentHeight, segmentsPerPlane } = this.#description
    const planes = this.format.planar ? this.format.channels : 1
    let storedBytes = 0
    for (let sample = 0; sample < planes; sample += 1) storedBytes += rowBytes[sample] ?? 0
    const bandRows = Math.min(
      region.height,
      Math.max(1, Math.floor(plainRowReadBytes / storedBytes / blockRows)) * blockRows,
    )
    if (bandRows * storedBytes > this.#limits.maxDecodedBytes)
      throw limitExceeded(
        `TIFF rows need ${bandRows * storedBytes} bytes; maxDecodedBytes is ${this.#limits.maxDecodedBytes}`,
      )
    const band = Array.from(
      { length: planes },
      (_, sample) => new Uint8Array(bandRows * (rowBytes[sample] ?? 0)),
    )
    const bottom = region.y + region.height
    for (let top = region.y; top < bottom; top += bandRows) {
      const rows = Math.min(bandRows, bottom - top)
      const strips: number[] = []
      const last = Math.floor((top + rows - 1) / segmentHeight)
      for (let sample = 0; sample < planes; sample += 1)
        for (let strip = Math.floor(top / segmentHeight); strip <= last; strip += 1)
          strips.push(sample * segmentsPerPlane + strip)
      await this.#description.segments.ensure(this.#source, strips, options)
      for (const [sample, data] of band.entries())
        await this.#readRows(sample, top, data.subarray(0, rows * (rowBytes[sample] ?? 0)), options)
      if (counter) counter.tiles += rows
      for (let y = top; y < top + rows; y += blockRows) {
        throwIfAborted(signal)
        yield this.#output(region, y, Math.min(blockRows, top + rows - y), [band], 0, top)
      }
    }
  }

  async *decode(request: RasterDecodeRequest = {}): AsyncGenerator<RasterBlock> {
    const description = this.#description
    throwIfAborted(request.signal)
    const region = regionFor(description, request)
    if (this.#plainRows) {
      yield* this.#decodeRows(region, request)
      return
    }
    const firstSegmentRow = Math.floor(region.y / description.segmentHeight)
    const lastSegmentRow = Math.floor((region.y + region.height - 1) / description.segmentHeight)
    const firstSegmentColumn = Math.floor(region.x / description.segmentWidth)
    const lastSegmentColumn = Math.floor((region.x + region.width - 1) / description.segmentWidth)
    const segmentColumns = lastSegmentColumn - firstSegmentColumn + 1
    const rowBytes =
      region.width * this.#bytesPerSample * (this.format.planar ? 1 : this.format.channels)
    if (!Number.isSafeInteger(rowBytes)) throw limitExceeded('TIFF raster row is too large')

    for (let segmentRow = firstSegmentRow; segmentRow <= lastSegmentRow; segmentRow += 1) {
      throwIfAborted(request.signal)
      const segmentY = segmentRow * description.segmentHeight
      const segmentRows = description.tiled
        ? description.segmentHeight
        : Math.min(description.segmentHeight, this.height - segmentY)
      const intersectionStart = Math.max(region.y, segmentY)
      const intersectionEnd = Math.min(
        region.y + region.height,
        segmentY + segmentRows,
        this.height,
      )
      const largestRows = Math.min(blockRows, intersectionEnd - intersectionStart)
      const largestOutputBytes =
        BigInt(rowBytes) *
        BigInt(largestRows) *
        BigInt(this.format.planar ? this.format.channels : 1)
      const readOptions = request.signal === undefined ? {} : { signal: request.signal }
      await description.segments.ensure(
        this.#source,
        physicalSegmentsForRow(description, segmentRow, firstSegmentColumn, lastSegmentColumn),
        readOptions,
      )
      validateDecodedWorkingPeak(
        description,
        this.#limits,
        segmentRow,
        firstSegmentColumn,
        segmentColumns,
        segmentRows,
        largestOutputBytes,
        'TIFF raster decode',
      )
      await prefetchEncodedRow(
        this.#source,
        description,
        segmentRow,
        firstSegmentColumn,
        lastSegmentColumn,
        readOptions,
      )
      const decodedSegments: (readonly Uint8Array[])[] = []
      for (
        let segmentColumn = firstSegmentColumn;
        segmentColumn <= lastSegmentColumn;
        segmentColumn += 1
      ) {
        const logicalSegment = segmentRow * description.segmentsAcross + segmentColumn
        decodedSegments.push(
          await decodeRasterPlanes(
            this.#source,
            description,
            this.#limits,
            logicalSegment,
            segmentRows,
          ),
        )
      }
      if (request.counter) {
        request.counter.tiles += this.storage.forward ? segmentRows : segmentColumns
        if (this.storage.forward) request.counter.starts += 1
      }
      for (let y = intersectionStart; y < intersectionEnd; y += blockRows) {
        throwIfAborted(request.signal)
        const rows = Math.min(blockRows, intersectionEnd - y)
        yield this.#output(region, y, rows, decodedSegments, firstSegmentColumn, segmentY)
      }
    }
  }
}

// Reading a static property at module load keeps the entire decoder in tag readers.
export function readTiffTilePresence(
  decoder: RasterDecoder,
  row: number,
  first: number,
  last: number,
  options?: Readonly<AbortOptions>,
) {
  return TiffRasterDecoder.tilePresence(decoder, row, first, last, options)
}

const inkAt = (
  ink: number,
  planes: readonly Uint8Array[],
  numericViews: readonly DataView[] | undefined,
  description: TiffDescription,
  row: number,
  x: number,
): number =>
  cmykCoverage(
    numericViews
      ? numericSampleAt(numericViews, description, row, x, ink)
      : sampleAt(planes, description, row, x, ink),
    ink,
    description,
  )

/** Give the grays of whole rows in sRGB. RGB pixels hold each gray three times. */
const applyGrays = (data: Uint8Array, channels: number, deep: boolean, table: Uint16Array) => {
  const step = deep ? 2 : 1
  const colors = Math.min(channels, 3) * step
  for (let pixel = 0; pixel < data.length; pixel += channels * step) {
    const high = data[pixel] ?? 0
    const value = table[high * 256 + (deep ? (data[pixel + 1] ?? 0) : high)] ?? 0
    for (let at = pixel; at < pixel + colors; at += step) {
      if (deep) writeUint16BigEndian(data, at, value)
      else data[at] = Math.round(value / 257)
    }
  }
}

class TiffDecoder implements ImageDecoder {
  readonly expandedGrayMax?: number
  readonly whiteIsZero?: 'inverted' | 'stored'
  readonly width: number
  readonly height: number
  readonly pixelFormat: PixelFormat
  readonly colorSemantics?: PixelColorSemantics
  readonly capabilities
  readonly storage: ScientificPlaneStorage
  readonly #source: TiffEncodedCacheSource
  readonly #description: TiffDescription
  readonly #limits: TiffLimits
  readonly #grays: Uint16Array | undefined

  constructor(
    source: ImageSource,
    description: TiffDescription,
    limits: TiffLimits,
    storedGray = false,
  ) {
    if (description.pixelFormat === undefined) {
      throw invalidInput('TIFF display decoder requires a display pixel format')
    }
    this.#source =
      source instanceof TiffEncodedCacheSource ? source : new TiffEncodedCacheSource(source)
    this.#description = description
    this.#limits = limits
    this.width = description.width
    this.height = description.height
    this.pixelFormat = description.pixelFormat
    const { segmentWidth, segmentHeight, tiled } = description
    this.storage = {
      tile: [segmentWidth, tiled ? segmentHeight : Math.min(segmentHeight, this.height)],
      forward: false,
    }
    if (description.grayProfile && description.iccProfile) {
      if (!storedGray) this.#grays = parseGrayIccTransform16(description.iccProfile)
      const space = storedGray ? 'source-profile' : 'srgb'
      this.colorSemantics = Object.freeze({
        family: this.pixelFormat.startsWith('gray') ? 'gray' : 'rgb',
        primaries: space,
        transfer: Object.freeze({ kind: space }),
        matrix: 'identity',
        range: 'full',
        alpha: description.alphaSample === undefined ? 'none' : 'straight',
        provenance: storedGray ? 'icc' : 'decoder-converted',
        ...(storedGray && { icc: Object.freeze({ relevance: 'emitted-pixels' }) }),
      })
    }
    const bits = description.bitsPerSample[0]
    if (bits && bits % 8 !== 0 && (this.pixelFormat === 'gray8' || this.pixelFormat === 'gray16'))
      this.expandedGrayMax = 2 ** bits - 1
    if (description.photometric === photometricWhiteIsZero && description.samplesPerPixel === 1)
      this.whiteIsZero =
        this.pixelFormat === 'gray8' || this.pixelFormat === 'gray16' ? 'inverted' : 'stored'
    this.capabilities = Object.freeze({
      sequential: true,
      regionDecode: true,
      scaledDecode: false,
      progressive: false,
    })
  }

  async *decode(request: DecodeRequest = {}): AsyncGenerator<PixelBlock> {
    const description = this.#description
    throwIfAborted(request.signal)
    const region = regionFor(description, request)
    const sourceBitDepth = description.bitsPerSample[0] ?? 8
    const numericCmyk =
      description.photometric === photometricSeparated &&
      description.sampleFormats[0] !== sampleFormatUnsigned
    const rawNumeric =
      !numericCmyk &&
      (description.logLuvEncoding !== undefined ||
        description.sampleFormats[0] !== sampleFormatUnsigned ||
        sourceBitDepth > 16)
    const output16 =
      this.pixelFormat === 'gray16' || this.pixelFormat === 'rgb16' || this.pixelFormat === 'rgba16'
    const outputMaximum = output16 ? 65_535 : 255
    const outputChannels = description.logLuvEncoding
      ? description.logLuvEncoding === 'logl16'
        ? 1
        : 3
      : rawNumeric
        ? description.samplesPerPixel
        : this.pixelFormat === 'gray8' || this.pixelFormat === 'gray16'
          ? 1
          : this.pixelFormat === 'rgb8' || this.pixelFormat === 'rgb16'
            ? 3
            : 4
    const outputBytesPerSample: 1 | 2 | 4 | 8 = description.logLuvEncoding
      ? 4
      : rawNumeric
        ? sourceBitDepth === 24
          ? 4
          : ((sourceBitDepth >>> 3) as 1 | 2 | 4 | 8)
        : output16
          ? 2
          : 1
    const outputBytesPerPixel = outputChannels * outputBytesPerSample
    const directChunkyChannels =
      description.omitExtra || jpegCmykSamples(description)
        ? 0
        : description.compression === compressionOldJpeg ||
            description.compression === compressionJpeg ||
            description.compression === compressionAperioJpeg2000Ycbcr ||
            description.compression === compressionAperioJpeg2000Mct
          ? 3
          : description.planarConfiguration === 1 &&
              description.alphaSample === undefined &&
              description.bitsPerSample.every((bits) => bits === 8)
            ? description.photometric === photometricRgb
              ? 3
              : description.photometric === photometricBlackIsZero
                ? 1
                : 0
            : 0
    const directLogLuvBytesPerPixel = description.logLuvEncoding
      ? description.logLuvEncoding === 'logl16'
        ? 4
        : 12
      : 0
    const directRgb16 =
      !rawNumeric &&
      this.pixelFormat === 'rgb16' &&
      description.planarConfiguration === 1 &&
      description.photometric === photometricRgb &&
      description.bitsPerSample.length === 3 &&
      description.bitsPerSample.every((bits) => bits === 16)
    const directBytes = directRgb16 ? 6 : directLogLuvBytesPerPixel || directChunkyChannels
    const directPackedRgb16Bits =
      this.pixelFormat === 'rgb16' &&
      description.planarConfiguration === 1 &&
      description.alphaSample === undefined &&
      description.photometric === photometricRgb &&
      description.bitsPerSample.length === 3 &&
      description.bitsPerSample.every((bits) => bits === description.bitsPerSample[0]) &&
      (description.bitsPerSample[0] === 10 ||
        description.bitsPerSample[0] === 12 ||
        description.bitsPerSample[0] === 14)
        ? description.bitsPerSample[0]
        : 0
    const directPalette8 =
      this.pixelFormat === 'rgb8' &&
      description.photometric === photometricPalette &&
      description.samplesPerPixel === 1 &&
      description.bitsPerSample[0] === 8
    const firstSegmentRow = Math.floor(region.y / description.segmentHeight)
    const lastSegmentRow = Math.floor((region.y + region.height - 1) / description.segmentHeight)
    const firstSegmentColumn = Math.floor(region.x / description.segmentWidth)
    const lastSegmentColumn = Math.floor((region.x + region.width - 1) / description.segmentWidth)
    const segmentColumns = lastSegmentColumn - firstSegmentColumn + 1
    // A consumer that releases a block hands its buffer back for the next block. Every path
    // below writes every output byte. A new 384 KB block per 32 rows made a 4000x3000 RGB
    // resize touch 36 MB of fresh pages whenever malloc had returned earlier blocks to the system.
    let recycledOutput: Uint8Array | undefined
    // Early strips of a long sequential scan would be evicted before the end.
    // Copy them into one private buffer and keep normal caching for the tail.
    const stripBytes =
      this.#source.needsStripCopy &&
      !description.tiled &&
      description.planarConfiguration === 1 &&
      description.compression === compressionNone &&
      description.fillOrder === 1 &&
      description.predictor === 1
        ? chunkySegmentBytes(description, description.rowBytes[0] ?? 0, description.segmentHeight)
        : 0
    let strip: Uint8Array | undefined

    for (let segmentRow = firstSegmentRow; segmentRow <= lastSegmentRow; segmentRow += 1) {
      throwIfAborted(request.signal)
      const segmentY = segmentRow * description.segmentHeight
      const segmentRows = description.tiled
        ? description.segmentHeight
        : Math.min(description.segmentHeight, this.height - segmentY)
      const intersectionStart = Math.max(region.y, segmentY)
      const intersectionEnd = Math.min(
        region.y + region.height,
        segmentY + segmentRows,
        this.height,
      )
      const largestRows = Math.min(blockRows, intersectionEnd - intersectionStart)
      const readOptions = request.signal === undefined ? {} : { signal: request.signal }
      await description.segments.ensure(
        this.#source,
        physicalSegmentsForRow(description, segmentRow, firstSegmentColumn, lastSegmentColumn),
        readOptions,
      )
      validateDecodedWorkingPeak(
        description,
        this.#limits,
        segmentRow,
        firstSegmentColumn,
        segmentColumns,
        segmentRows,
        BigInt(region.width) * BigInt(largestRows) * BigInt(outputBytesPerPixel),
        'TIFF display decode',
      )
      const copyStrip =
        (lastSegmentRow - segmentRow) * stripBytes > tiffEncodedCacheMaxBytes &&
        stripBytes <= this.#limits.maxEncodedSegmentBytes &&
        stripBytes === description.segments.byteCount(segmentRow)
      if (!copyStrip) {
        strip = undefined
        await prefetchEncodedRow(
          this.#source,
          description,
          segmentRow,
          firstSegmentColumn,
          lastSegmentColumn,
          readOptions,
        )
      }
      const decodedSegments: Uint8Array[][] = []
      for (
        let segmentColumn = firstSegmentColumn;
        segmentColumn <= lastSegmentColumn;
        segmentColumn += 1
      ) {
        const logicalSegment = segmentRow * description.segmentsAcross + segmentColumn
        const planes: Uint8Array[] = []
        if (copyStrip) {
          strip ??= new Uint8Array(stripBytes)
          await this.#source.copyStrip(description.segments.offset(segmentRow), strip, readOptions)
          planes.push(strip)
        } else if (description.compression === compressionWebp) {
          planes.push(
            await decodeWebpSegment(
              this.#source,
              description,
              this.#limits,
              logicalSegment,
              segmentRows,
            ),
          )
        } else if (
          description.compression === compressionAperioJpeg2000Ycbcr ||
          description.compression === compressionAperioJpeg2000Mct
        ) {
          planes.push(
            await decodeJpeg2000Segment(
              this.#source,
              description,
              this.#limits,
              logicalSegment,
              segmentRows,
            ),
          )
        } else if (
          description.compression === compressionOldJpeg ||
          description.compression === compressionJpeg
        ) {
          planes.push(
            await (description.omitExtra || jpegCmykSamples(description)
              ? decodeJpegRasterSegment
              : decodeJpegSegment)(
              this.#source,
              description,
              this.#limits,
              logicalSegment,
              segmentRows,
            ),
          )
        } else if (description.planarConfiguration === 1) {
          const rowBytes = description.rowBytes[0]
          if (rowBytes === undefined) throw invalidInput('TIFF chunky row size is missing')
          const expectedBytes = chunkySegmentBytes(description, rowBytes, segmentRows)
          planes.push(
            await decodeSegment(
              this.#source,
              description,
              this.#limits,
              logicalSegment,
              expectedBytes,
              rowBytes,
              segmentRows,
              description.samplesPerPixel,
            ),
          )
        } else {
          for (let sample = 0; sample < description.samplesPerPixel; sample += 1) {
            const rowBytes = description.rowBytes[sample]
            if (rowBytes === undefined) throw invalidInput('TIFF planar row size is missing')
            planes.push(
              await decodeSegment(
                this.#source,
                description,
                this.#limits,
                sample * description.segmentsPerPlane + logicalSegment,
                rowBytes * segmentRows,
                rowBytes,
                segmentRows,
                1,
              ),
            )
          }
        }
        decodedSegments.push(planes)
      }
      if (request.counter) request.counter.tiles += segmentColumns

      for (let imageY = intersectionStart; imageY < intersectionEnd; imageY += blockRows) {
        const rows = Math.min(blockRows, intersectionEnd - imageY)
        const outputBytes = region.width * rows * outputBytesPerPixel
        const buffer =
          recycledOutput !== undefined && recycledOutput.byteLength >= outputBytes
            ? recycledOutput
            : new Uint8Array(outputBytes)
        recycledOutput = undefined
        const output = buffer.byteLength === outputBytes ? buffer : buffer.subarray(0, outputBytes)
        for (
          let segmentColumn = firstSegmentColumn;
          segmentColumn <= lastSegmentColumn;
          segmentColumn += 1
        ) {
          const planes = decodedSegments[segmentColumn - firstSegmentColumn]
          if (!planes) throw truncatedInput('TIFF decoded segment is missing')
          const segmentX = segmentColumn * description.segmentWidth
          const copyStart = Math.max(region.x, segmentX)
          const copyEnd = Math.min(
            region.x + region.width,
            segmentX + description.segmentWidth,
            this.width,
          )
          const copyWidth = copyEnd - copyStart
          const localStartX = copyStart - segmentX
          const outputStartX = copyStart - region.x
          if (directBytes > 0) {
            const plane = planes[0]
            if (!plane) throw truncatedInput('TIFF chunky segment is missing')
            const sourceRowBytes = description.segmentWidth * directBytes
            const copyBytes = copyWidth * directBytes
            for (let localY = 0; localY < rows; localY += 1) {
              const rowWithinSegment = imageY + localY - segmentY
              const sourceStart = rowWithinSegment * sourceRowBytes + localStartX * directBytes
              const targetStart =
                localY * region.width * outputBytesPerPixel + outputStartX * outputBytesPerPixel
              if (directRgb16 && description.littleEndian) {
                for (let i = 0; i < copyBytes; i += 2) {
                  output[targetStart + i] = plane[sourceStart + i + 1] ?? 0
                  output[targetStart + i + 1] = plane[sourceStart + i] ?? 0
                }
              } else output.set(plane.subarray(sourceStart, sourceStart + copyBytes), targetStart)
            }
            continue
          }
          if (directPackedRgb16Bits > 0) {
            const plane = planes[0]
            const sourceRowBytes = description.rowBytes[0]
            if (!plane || sourceRowBytes === undefined) {
              throw truncatedInput('TIFF packed RGB segment is missing')
            }
            const sourceMaximum = (1 << directPackedRgb16Bits) - 1
            for (let localY = 0; localY < rows; localY += 1) {
              const rowWithinSegment = imageY + localY - segmentY
              let sourceBit =
                rowWithinSegment * sourceRowBytes * 8 + localStartX * directPackedRgb16Bits * 3
              let target =
                localY * region.width * outputBytesPerPixel + outputStartX * outputBytesPerPixel
              for (let localX = 0; localX < copyWidth; localX += 1) {
                const red = readPackedUnsigned(plane, sourceBit, directPackedRgb16Bits)
                sourceBit += directPackedRgb16Bits
                const green = readPackedUnsigned(plane, sourceBit, directPackedRgb16Bits)
                sourceBit += directPackedRgb16Bits
                const blue = readPackedUnsigned(plane, sourceBit, directPackedRgb16Bits)
                sourceBit += directPackedRgb16Bits
                writeUint16BigEndian(output, target, Math.round((red * 65_535) / sourceMaximum))
                writeUint16BigEndian(
                  output,
                  target + 2,
                  Math.round((green * 65_535) / sourceMaximum),
                )
                writeUint16BigEndian(
                  output,
                  target + 4,
                  Math.round((blue * 65_535) / sourceMaximum),
                )
                target += 6
              }
            }
            continue
          }
          if (directPalette8) {
            const plane = planes[0]
            const sourceRowBytes = description.rowBytes[0]
            const palette = description.palette
            if (!plane || sourceRowBytes === undefined || !palette) {
              throw truncatedInput('TIFF palette segment is missing')
            }
            for (let localY = 0; localY < rows; localY += 1) {
              const rowWithinSegment = imageY + localY - segmentY
              let source = rowWithinSegment * sourceRowBytes + localStartX
              let target =
                localY * region.width * outputBytesPerPixel + outputStartX * outputBytesPerPixel
              for (let localX = 0; localX < copyWidth; localX += 1) {
                const paletteOffset = (plane[source] ?? 0) * 3
                output[target] = palette[paletteOffset] ?? 0
                output[target + 1] = palette[paletteOffset + 1] ?? 0
                output[target + 2] = palette[paletteOffset + 2] ?? 0
                source += 1
                target += 3
              }
            }
            continue
          }
          const numericCmykViews = numericCmyk
            ? planes.map((plane) => new DataView(plane.buffer, plane.byteOffset, plane.byteLength))
            : undefined
          for (let localY = 0; localY < rows; localY += 1) {
            const rowWithinSegment = imageY + localY - segmentY
            if (rawNumeric) {
              writeRawRow(
                output,
                (localY * region.width + outputStartX) * outputBytesPerPixel,
                planes,
                description,
                rowWithinSegment,
                localStartX,
                copyWidth,
                outputChannels,
                outputBytesPerSample,
                0,
              )
              continue
            }
            for (let localX = 0; localX < copyWidth; localX += 1) {
              const sourceX = localStartX + localX
              const outputX = outputStartX + localX
              const target = (localY * region.width + outputX) * outputBytesPerPixel
              const alpha =
                description.alphaSample === undefined
                  ? outputMaximum
                  : scaleSample(
                      sampleAt(
                        planes,
                        description,
                        rowWithinSegment,
                        sourceX,
                        description.alphaSample,
                      ),
                      description.bitsPerSample[description.alphaSample] ?? 8,
                      outputMaximum,
                    )
              let red: number
              let green: number
              let blue: number
              if (description.photometric === photometricYCbCr) {
                const rgb = ycbcrRgb(planes, description, rowWithinSegment, sourceX)
                red = rgb >>> 16
                green = (rgb >>> 8) & 0xff
                blue = rgb & 0xff
              } else if (description.photometric === photometricSeparated) {
                const cyan = inkAt(
                  0,
                  planes,
                  numericCmykViews,
                  description,
                  rowWithinSegment,
                  sourceX,
                )
                const magenta = inkAt(
                  1,
                  planes,
                  numericCmykViews,
                  description,
                  rowWithinSegment,
                  sourceX,
                )
                const yellow = inkAt(
                  2,
                  planes,
                  numericCmykViews,
                  description,
                  rowWithinSegment,
                  sourceX,
                )
                const black = inkAt(
                  3,
                  planes,
                  numericCmykViews,
                  description,
                  rowWithinSegment,
                  sourceX,
                )
                if (description.cmykColorTransform) {
                  writeCmykIcc(
                    description.cmykColorTransform,
                    cyan,
                    magenta,
                    yellow,
                    black,
                    output,
                    target,
                  )
                  red = output[target] ?? 0
                  green = output[target + 1] ?? 0
                  blue = output[target + 2] ?? 0
                } else {
                  red = Math.round(((255 - cyan) * (255 - black)) / 255)
                  green = Math.round(((255 - magenta) * (255 - black)) / 255)
                  blue = Math.round(((255 - yellow) * (255 - black)) / 255)
                }
              } else if (description.labMatrix) {
                const lightness =
                  (sampleAt(planes, description, rowWithinSegment, sourceX, 0) * 100) / 255
                let a = 0
                let b = 0
                if (description.cieLabSamples === 3) {
                  const encodedA = sampleAt(planes, description, rowWithinSegment, sourceX, 1)
                  const encodedB = sampleAt(planes, description, rowWithinSegment, sourceX, 2)
                  a = encodedA < 128 ? encodedA : encodedA - 256
                  b = encodedB < 128 ? encodedB : encodedB - 256
                }
                const rgb = labToSrgb(lightness, a, b, description.labMatrix)
                red = rgb >>> 16
                green = (rgb >>> 8) & 0xff
                blue = rgb & 0xff
              } else if (description.photometric === photometricRgb) {
                red = scaleSample(
                  sampleAt(planes, description, rowWithinSegment, sourceX, 0),
                  description.bitsPerSample[0] ?? 8,
                  outputMaximum,
                )
                green = scaleSample(
                  sampleAt(planes, description, rowWithinSegment, sourceX, 1),
                  description.bitsPerSample[1] ?? 8,
                  outputMaximum,
                )
                blue = scaleSample(
                  sampleAt(planes, description, rowWithinSegment, sourceX, 2),
                  description.bitsPerSample[2] ?? 8,
                  outputMaximum,
                )
              } else if (description.photometric === photometricPalette) {
                const index = sampleAt(planes, description, rowWithinSegment, sourceX, 0)
                const paletteOffset = index * 3
                red = description.palette?.[paletteOffset] ?? 0
                green = description.palette?.[paletteOffset + 1] ?? 0
                blue = description.palette?.[paletteOffset + 2] ?? 0
              } else {
                const bits = description.bitsPerSample[0] ?? 8
                let gray = scaleSample(
                  sampleAt(planes, description, rowWithinSegment, sourceX, 0),
                  bits,
                  outputMaximum,
                )
                if (description.photometric === photometricWhiteIsZero) {
                  gray = outputMaximum - gray
                }
                red = gray
                green = gray
                blue = gray
              }
              if (description.associatedAlpha) {
                red = unassociate(red, alpha, outputMaximum)
                green = unassociate(green, alpha, outputMaximum)
                blue = unassociate(blue, alpha, outputMaximum)
              }
              if (this.pixelFormat === 'gray8') {
                output[target] = red
              } else if (this.pixelFormat === 'gray16') {
                writeUint16BigEndian(output, target, red)
              } else if (output16) {
                writeUint16BigEndian(output, target, red)
                writeUint16BigEndian(output, target + 2, green)
                writeUint16BigEndian(output, target + 4, blue)
                if (this.pixelFormat === 'rgba16') {
                  writeUint16BigEndian(output, target + 6, alpha)
                }
              } else {
                output[target] = red
                output[target + 1] = green
                output[target + 2] = blue
                if (this.pixelFormat === 'rgba8') output[target + 3] = alpha
              }
            }
          }
        }
        throwIfAborted(request.signal)
        if (this.#grays) applyGrays(output, outputChannels, output16, this.#grays)
        let released = false
        yield {
          x: 0,
          y: imageY - region.y,
          width: region.width,
          height: rows,
          stride: region.width * outputBytesPerPixel,
          format: this.pixelFormat,
          data: output,
          ...(description.displayRanges ? { displayRanges: description.displayRanges } : {}),
          release: () => {
            if (released) return
            released = true
            recycledOutput = buffer
          },
        }
      }
    }
  }
}

const photometricColorSpaces = /* @__PURE__ */ new Map([
  [photometricPalette, 'indexed'],
  [photometricSeparated, 'cmyk'],
  [photometricYCbCr, 'ycbcr'],
  [photometricCieLab, 'cie-lab'],
  [photometricLogLuv, 'cie-xyz'],
])

const metadata = (description: TiffDescription): ImageMetadata => ({
  width: description.width,
  height: description.height,
  format: 'tiff',
  mimeType: 'image/tiff',
  hasAlpha: description.alphaSample !== undefined,
  orientation: description.orientation,
  colorSpace:
    description.photometric === photometricRgb
      ? description.sampleFormats[0] === sampleFormatUnsigned
        ? 'srgb'
        : 'rgb'
      : (photometricColorSpaces.get(description.photometric) ?? 'gray'),
  bitDepth: description.logLuvEncoding ? 32 : Math.max(...description.bitsPerSample),
  sampleFormat: description.logLuvEncoding
    ? 'floating-point'
    : description.sampleFormats[0] === sampleFormatSigned
      ? 'signed-integer'
      : description.sampleFormats[0] === sampleFormatFloat
        ? 'floating-point'
        : 'unsigned-integer',
  frames: description.frames,
  resolutionLevels: description.resolutionLevels,
})

interface PublicTagReadRequest {
  readonly entry: IfdEntry
  readonly maximumBytes: number
}

const publicTagReadRequest = (
  ifd: TiffIfd,
  tag: number,
  options: Readonly<TiffTagReadOptions>,
): PublicTagReadRequest | undefined => {
  if (!Number.isSafeInteger(tag) || tag < 0 || tag > 65_535) {
    throw invalidInput('TIFF tag number must be an unsigned 16-bit integer')
  }
  const entry = ifd.entries.get(tag)
  if (!entry) return undefined
  const maximumBytes = options.maxBytes ?? 1_048_576
  if (!Number.isSafeInteger(maximumBytes) || maximumBytes < 1) {
    throw invalidInput('TIFF tag maxBytes must be a positive safe integer')
  }
  const byteLength = entry.count * tagFieldBytes(entry.fieldType, tag)
  if (!Number.isSafeInteger(byteLength) || byteLength < 0) {
    throw invalidInput(`TIFF tag ${tag} byte length is invalid`)
  }
  if (byteLength > maximumBytes) {
    throw limitExceeded(`TIFF tag ${tag} needs ${byteLength} bytes; maxBytes is ${maximumBytes}`)
  }
  return { entry, maximumBytes }
}

const tagPayload = async (
  source: ImageSource,
  entry: IfdEntry,
  littleEndian: boolean,
  tag: number,
  maximumBytes: number,
): Promise<Uint8Array> => {
  const bytesPerValue = tagFieldBytes(entry.fieldType, tag)
  const byteLength = entry.count * bytesPerValue
  if (!Number.isSafeInteger(byteLength) || byteLength < 0) {
    throw invalidInput(`TIFF tag ${tag} byte length is invalid`)
  }
  if (byteLength > maximumBytes) {
    throw limitExceeded(`TIFF tag ${tag} needs ${byteLength} bytes; maxBytes is ${maximumBytes}`)
  }
  if (byteLength <= entry.inline.byteLength) return entry.inline.slice(0, byteLength)
  const offset = externalValueOffset(entry, littleEndian, tag)
  checkedEnd(offset, byteLength, source.size, `tag ${tag}`)
  return Uint8Array.from(await readExactly(source, offset, byteLength))
}

const readPublicTag = async (
  source: ImageSource,
  ifd: TiffIfd,
  littleEndian: boolean,
  tag: number,
  options: Readonly<TiffTagReadOptions>,
): Promise<TiffTagValue | undefined> => {
  const request = publicTagReadRequest(ifd, tag, options)
  if (!request) return undefined
  const bytes = await tagPayload(source, request.entry, littleEndian, tag, request.maximumBytes)
  const { entry } = request
  if (entry.fieldType === 2) {
    let end = bytes.byteLength
    while (end > 0 && bytes[end - 1] === 0) end -= 1
    if (bytes.subarray(0, end).includes(0)) {
      throw invalidInput(`TIFF ASCII tag ${tag} contains NUL`)
    }
    const text = bytes.subarray(0, end)
    try {
      return { kind: 'ascii', value: new TextDecoder('utf-8', { fatal: true }).decode(text) }
    } catch {
      // Older programs write one byte for each character, such as B5 for the micro sign.
      return { kind: 'ascii', value: new TextDecoder('latin1').decode(text) }
    }
  }
  if (entry.fieldType === 7) return { kind: 'bytes', value: bytes }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (entry.fieldType === 16 || entry.fieldType === 17 || entry.fieldType === 18) {
    const values: bigint[] = []
    for (let index = 0; index < entry.count; index += 1) {
      const offset = index * 8
      values.push(
        entry.fieldType === 17
          ? view.getBigInt64(offset, littleEndian)
          : view.getBigUint64(offset, littleEndian),
      )
    }
    return { kind: 'bigints', values: Object.freeze(values) }
  }
  const values: number[] = []
  for (let index = 0; index < entry.count; index += 1) {
    const offset = index * tagFieldBytes(entry.fieldType, tag)
    let value = fieldNumber(view, offset, entry.fieldType, littleEndian)
    if (value === undefined) {
      // The two rational types are pairs of unsigned (5) or signed (10) integers.
      const part = entry.fieldType === 5 ? 4 : 9
      const denominator = fieldNumber(view, offset + 4, part, littleEndian)
      if (!denominator) throw invalidInput(`TIFF tag ${tag} has a zero denominator`)
      value = (fieldNumber(view, offset, part, littleEndian) ?? 0) / denominator
    }
    values.push(value)
  }
  return { kind: 'numbers', values: Object.freeze(values) }
}

const cachedPublicTag = (value: TiffTagValue | undefined): TiffTagValue | undefined =>
  value === undefined ? undefined : Object.freeze(value)

const publicTagResult = (value: TiffTagValue | undefined): TiffTagValue | undefined =>
  value?.kind === 'bytes' ? Object.freeze({ kind: 'bytes', value: value.value.slice() }) : value

interface DirectoryFields {
  readonly index: number
  readonly source: ImageSource
  readonly limits: TiffLimits
  readonly graph: TiffIfdGraph
  readonly ifd: TiffIfd
  readonly width: number
  readonly height: number
  readonly compression: number
  readonly photometric: number
  readonly samplesPerPixel: number
  readonly bitsPerSample: readonly number[]
  readonly sampleFormats: readonly number[]
  readonly planar: boolean
  readonly tiled: boolean
  readonly tileWidth?: number
  readonly tileHeight?: number
}

async function createDirectory<Directory>(
  DirectoryType: new (fields: DirectoryFields) => Directory,
  options: {
    readonly index: number
    readonly source: ImageSource
    readonly limits: TiffLimits
    readonly graph: TiffIfdGraph
    readonly ifd: TiffIfd
  },
): Promise<Directory> {
  const { source, graph, ifd, limits } = options
  const width = await singleValue(source, ifd, graph.littleEndian, 256)
  const height = await singleValue(source, ifd, graph.littleEndian, 257)
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1) {
    throw invalidInput(`Invalid TIFF directory dimensions: ${width}x${height}`)
  }
  if (width > limits.maxWidth || height > limits.maxHeight) {
    throw limitExceeded(`TIFF directory ${width}x${height} exceeds configured dimensions`)
  }
  const samplesPerPixel = await singleValue(source, ifd, graph.littleEndian, 277, 1)
  if (!Number.isSafeInteger(samplesPerPixel) || samplesPerPixel < 1 || samplesPerPixel > 65_535) {
    throw invalidInput(`TIFF SamplesPerPixel ${samplesPerPixel} is invalid`)
  }
  const rawBits =
    (await optionalValues(source, ifd, graph.littleEndian, 258, samplesPerPixel)) ??
    Float64Array.of(1)
  const bitsPerSample =
    rawBits.length === 1 && samplesPerPixel > 1
      ? new Array<number>(samplesPerPixel).fill(rawBits[0] ?? 1)
      : Array.from(rawBits)
  if (bitsPerSample.length !== samplesPerPixel) {
    throw invalidInput('TIFF BitsPerSample is invalid')
  }
  const rawFormats =
    (await optionalValues(source, ifd, graph.littleEndian, 339, samplesPerPixel)) ??
    Float64Array.of(sampleFormatUnsigned)
  validateSampleDepths(rawBits, rawFormats)
  const sampleFormats =
    rawFormats.length === 1 && samplesPerPixel > 1
      ? new Array<number>(samplesPerPixel).fill(rawFormats[0] ?? sampleFormatUnsigned)
      : Array.from(rawFormats)
  if (sampleFormats.length !== samplesPerPixel) {
    throw invalidInput('TIFF SampleFormat count does not match SamplesPerPixel')
  }
  const tiled = ifd.entries.has(322) || ifd.entries.has(323)
  const tileWidth = tiled ? await singleValue(source, ifd, graph.littleEndian, 322) : undefined
  const tileHeight = tiled ? await singleValue(source, ifd, graph.littleEndian, 323) : undefined
  return new DirectoryType({
    ...options,
    width,
    height,
    compression: await singleValue(source, ifd, graph.littleEndian, 259, compressionNone),
    photometric: await singleValue(source, ifd, graph.littleEndian, 262),
    samplesPerPixel,
    bitsPerSample: Object.freeze(bitsPerSample),
    sampleFormats: Object.freeze(sampleFormats),
    planar: (await singleValue(source, ifd, graph.littleEndian, 284, 1)) === 2,
    tiled,
    ...(tileWidth === undefined ? {} : { tileWidth }),
    ...(tileHeight === undefined ? {} : { tileHeight }),
  })
}

function tagInfo(ifd: TiffIfd, tag: number): TiffTagInfo | undefined {
  if (!Number.isSafeInteger(tag) || tag < 0 || tag > 65_535) {
    throw invalidInput('TIFF tag number must be an unsigned 16-bit integer')
  }
  const entry = ifd.entries.get(tag)
  if (entry === undefined) return undefined
  const byteLength = entry.count * tagFieldBytes(entry.fieldType, tag)
  if (!Number.isSafeInteger(byteLength) || byteLength < 0) {
    throw invalidInput(`TIFF tag ${tag} byte length is invalid`)
  }
  return Object.freeze({ tag, fieldType: entry.fieldType, count: entry.count, byteLength })
}

async function directoryTag(
  input: ImageSource,
  ifd: TiffIfd,
  littleEndian: boolean,
  cache: Map<number, Promise<TiffTagValue | undefined>>,
  tag: number,
  options: Readonly<TiffTagReadOptions> = {},
): Promise<TiffTagValue | undefined> {
  const request = publicTagReadRequest(ifd, tag, options)
  if (!request) return undefined
  const source = bindImageSourceSignal(input, options.signal)
  if (options.signal !== undefined) {
    return publicTagResult(
      await readPublicTag(source, ifd, littleEndian, tag, {
        maxBytes: request.maximumBytes,
      }),
    )
  }
  let pending = cache.get(tag)
  if (!pending) {
    pending = readPublicTag(source, ifd, littleEndian, tag, {
      maxBytes: request.maximumBytes,
    }).then(cachedPublicTag)
    cache.set(tag, pending)
    pending.catch(() => {
      if (cache.get(tag) === pending) cache.delete(tag)
    })
  }
  return publicTagResult(await pending)
}

export type TiffTags = Omit<
  TiffDirectory,
  'createImageDecoder' | 'createRasterDecoder' | 'subIfds'
> & { readonly subIfds: readonly TiffTags[] }

class DirectoryInfo {
  readonly index: number
  readonly offset: number
  readonly width: number
  readonly height: number
  readonly compression: number
  readonly photometric: number
  readonly samplesPerPixel: number
  readonly bitsPerSample: readonly number[]
  readonly sampleFormats: readonly number[]
  readonly planar: boolean
  readonly tiled: boolean
  readonly tileWidth?: number
  readonly tileHeight?: number
  #subIfds: readonly this[] = Object.freeze([])
  constructor(options: DirectoryFields) {
    this.index = options.index
    this.offset = options.ifd.offset
    this.width = options.width
    this.height = options.height
    this.compression = options.compression
    this.photometric = options.photometric
    this.samplesPerPixel = options.samplesPerPixel
    this.bitsPerSample = options.bitsPerSample
    this.sampleFormats = options.sampleFormats
    this.planar = options.planar
    this.tiled = options.tiled
    if (options.tileWidth !== undefined) this.tileWidth = options.tileWidth
    if (options.tileHeight !== undefined) this.tileHeight = options.tileHeight
  }

  get subIfds(): readonly this[] {
    return this.#subIfds
  }

  setSubIfds(subIfds: readonly this[]): void {
    this.#subIfds = Object.freeze([...subIfds])
  }
}

class TagDirectory extends DirectoryInfo implements TiffTags {
  readonly #source: ImageSource
  readonly #ifd: TiffIfd
  readonly #littleEndian: boolean
  readonly #tagCache = new Map<number, Promise<TiffTagValue | undefined>>()
  constructor(options: DirectoryFields) {
    super(options)
    this.#source = options.source
    this.#littleEndian = options.graph.littleEndian
    this.#ifd = options.ifd
  }

  getTagInfo(tag: number) {
    return tagInfo(this.#ifd, tag)
  }

  getTag(tag: number, options?: Readonly<TiffTagReadOptions>) {
    return directoryTag(this.#source, this.#ifd, this.#littleEndian, this.#tagCache, tag, options)
  }
}

/** Decode a page and apply its embedded profile, unless the caller asked for the stored samples. */
const displayDecoder = (
  source: ImageSource,
  description: TiffDescription,
  limits: TiffLimits,
  options: Readonly<DecoderOptions> = {},
): ImageDecoder => {
  const keep = options.preserveIcc === true
  const rgb = keep ? undefined : description.colorTransform
  const deep = rgb && description.pixelFormat === 'rgb16'
  const decoder = new TiffDecoder(
    source,
    deep ? { ...description, pixelFormat: 'rgb8' } : description,
    limits,
    // A display window maps the stored gray samples itself, also when they are expanded to RGB.
    keep || options.displayWindow,
  )
  return rgb ? new ColorManagedDecoder(decoder, rgb) : decoder
}

class PublicTiffDirectory extends DirectoryInfo implements TiffDirectory {
  readonly #source: ImageSource
  readonly #limits: TiffLimits
  readonly #graph: TiffIfdGraph
  readonly #ifd: TiffIfd
  readonly #tagCache = new Map<number, Promise<TiffTagValue | undefined>>()
  #rasterDescription: Promise<TiffDescription> | undefined
  #pixelDescription: Promise<TiffDescription> | undefined

  constructor(options: DirectoryFields) {
    super(options)
    this.#source = options.source
    this.#limits = options.limits
    this.#graph = options.graph
    this.#ifd = options.ifd
  }

  getTagInfo(tag: number) {
    return tagInfo(this.#ifd, tag)
  }

  getTag(tag: number, options?: Readonly<TiffTagReadOptions>) {
    return directoryTag(
      this.#source,
      this.#ifd,
      this.#graph.littleEndian,
      this.#tagCache,
      tag,
      options,
    )
  }

  #describe(mode: 'pixels' | 'raster', signal: AbortSignal | undefined): Promise<TiffDescription> {
    const selected = { ifd: this.#ifd, frames: 1, resolutionLevels: this.subIfds.length + 1 }
    const source = bindImageSourceSignal(this.#source, signal)
    return describeTiffIfd(source, this.#limits, this.#graph, selected, {}, mode, true)
  }

  async #cachedDescription(
    mode: 'pixels' | 'raster',
    signal: AbortSignal | undefined,
  ): Promise<TiffDescription> {
    const existing = mode === 'raster' ? this.#rasterDescription : this.#pixelDescription
    if (existing !== undefined) return existing
    const pending = this.#describe(mode, signal)
    if (mode === 'raster') this.#rasterDescription = pending
    else this.#pixelDescription = pending
    pending.catch(() => {
      if (mode === 'raster' && this.#rasterDescription === pending) {
        this.#rasterDescription = undefined
      }
      if (mode === 'pixels' && this.#pixelDescription === pending) {
        this.#pixelDescription = undefined
      }
    })
    return pending
  }

  async createImageDecoder(options: Readonly<AbortOptions> = {}): Promise<ImageDecoder> {
    const source = bindImageSourceSignal(this.#source, options.signal)
    const description = await this.#cachedDescription('pixels', options.signal)
    return displayDecoder(source, description, this.#limits)
  }

  async createRasterDecoder(options: Readonly<AbortOptions> = {}): Promise<RasterDecoder> {
    const source = bindImageSourceSignal(this.#source, options.signal)
    return new TiffRasterDecoder(
      source,
      await this.#cachedDescription('raster', options.signal),
      this.#limits,
    )
  }
}

class PublicTiffDocument<Directory extends DirectoryInfo> {
  readonly littleEndian: boolean
  readonly bigTiff: boolean
  readonly directories: readonly Directory[]
  readonly topLevelDirectories: readonly Directory[]
  readonly #source: ImageSource
  readonly #byOffset: ReadonlyMap<number, Directory>
  readonly #frameStarts: readonly number[]

  get frameStarts() {
    return this.#frameStarts
  }

  constructor(
    source: ImageSource,
    graph: TiffIfdGraph,
    directories: readonly Directory[],
    topLevelDirectories: readonly Directory[],
    byOffset: ReadonlyMap<number, Directory>,
  ) {
    this.#source = source
    this.#byOffset = byOffset
    this.#frameStarts = graph.frameStarts
    this.littleEndian = graph.littleEndian
    this.bigTiff = graph.layout.bigTiff
    this.directories = Object.freeze([...directories])
    this.topLevelDirectories = Object.freeze([...topLevelDirectories])
  }

  getDirectory(index: number): Directory | undefined {
    return Number.isSafeInteger(index) && index >= 0 ? this.directories[index] : undefined
  }

  getDirectoryByOffset(offset: number): Directory | undefined {
    return Number.isSafeInteger(offset) && offset >= 0 ? this.#byOffset.get(offset) : undefined
  }

  async readBytes(
    offset: number,
    length: number,
    options: Readonly<TiffByteReadOptions>,
  ): Promise<Uint8Array> {
    const maximumBytes = options?.maxBytes
    if (!Number.isSafeInteger(maximumBytes) || maximumBytes < 1) {
      throw invalidInput('TIFF byte read maxBytes must be a positive safe integer')
    }
    if (!Number.isSafeInteger(length) || length < 0) {
      throw invalidInput('TIFF byte read length must be a non-negative safe integer')
    }
    if (length > maximumBytes) {
      throw limitExceeded(`TIFF byte read needs ${length} bytes; maxBytes is ${maximumBytes}`)
    }
    checkedEnd(offset, length, this.#source.size, 'profile byte read')
    return Uint8Array.from(await readExactly(this.#source, offset, length, options))
  }
}

async function directoriesOf<Directory extends DirectoryInfo>(
  DirectoryType: new (fields: DirectoryFields) => Directory,
  source: ImageSource,
  options: Readonly<TiffDocumentOptions> = {},
) {
  throwIfAborted(options.signal)
  const documentSource = bindImageSourceSignal(source, options.signal)
  const limits = resolveTiffLimits(options)
  validateInputSize(documentSource.size, limits)
  const graph = await tiffGraph(documentSource, limits)
  const ifds = [...graph.directories.values()]
  const directories: Directory[] = await Promise.all(
    ifds.map((ifd, index) =>
      createDirectory(DirectoryType, {
        index,
        source: documentSource,
        limits,
        graph,
        ifd,
      }),
    ),
  )
  const byOffset = new Map<number, Directory>()
  for (let index = 0; index < ifds.length; index += 1) {
    throwIfAborted(options.signal)
    const ifd = ifds[index]
    const directory = directories[index]
    if (ifd && directory) byOffset.set(ifd.offset, directory)
  }
  for (let index = 0; index < ifds.length; index += 1) {
    throwIfAborted(options.signal)
    const ifd = ifds[index]
    const directory = directories[index]
    if (!ifd || !directory) continue
    const offsets = await subIfdOffsets(documentSource, ifd, graph.littleEndian, limits.maxFrames)
    const children = Array.from(offsets, (offset) => byOffset.get(offset)).filter(
      (child): child is Directory => child !== undefined,
    )
    directory.setSubIfds(children)
  }
  const topLevelDirectories = graph.topLevel
    .map((ifd) => byOffset.get(ifd.offset))
    .filter((directory): directory is Directory => directory !== undefined)
  throwIfAborted(options.signal)
  return new PublicTiffDocument(documentSource, graph, directories, topLevelDirectories, byOffset)
}

export interface TiffTagDocument
  extends Pick<TiffDocument, 'littleEndian' | 'bigTiff' | 'readBytes'> {
  readonly directories: readonly TiffTags[]
  readonly topLevelDirectories: readonly TiffTags[]
  getDirectory(index: number): TiffTags | undefined
}

/** Read the directory graph for formats that decode their own strips. */
export const readTiffTags = (
  source: ImageSource,
  options?: Readonly<TiffDocumentOptions>,
): Promise<TiffTagDocument> => directoriesOf(TagDirectory, source, options)

export const readTiffDocument = (
  source: ImageSource,
  options?: Readonly<TiffDocumentOptions>,
): Promise<TiffDocument & Pick<TiffIfdGraph, 'frameStarts'>> =>
  directoriesOf(PublicTiffDirectory, source, options)

export const readTiffMetadata = async (
  source: ImageSource,
  limits: ImageLimits,
  decoderOptions: Readonly<DecoderOptions> = {},
  openJpegXlSequence?: TiffDocumentOptions['openJpegXlSequence'],
  display = false,
): Promise<ImageMetadata> => {
  const boundSource = bindImageSourceSignal(source, decoderOptions.signal)
  const description = await describeTiff(
    boundSource,
    withDefaultTiffLimits(limits, openJpegXlSequence),
    decoderOptions,
    display,
  )
  const facts = metadata(description)
  if (!description.omitExtra) return facts
  const sample = description.samplesPerPixel - 1
  const message = `This picture uses ${sample === 3 ? 'RGB' : 'CMYK'} and leaves out one extra sample per pixel. Set "component" to ${sample} to read it.`
  const picture = {
    ...facts,
    displayNote: message,
    note: message,
    displayChange: { code: 'PARTS_NOT_DRAWN', message },
  }
  return picture
}

export const preserveTiffMetadata = async (
  source: ImageSource,
  limits: ImageLimits,
  preserveOptions?: Readonly<MetadataPreservationOptions>,
  openJpegXlSequence?: TiffDocumentOptions['openJpegXlSequence'],
): Promise<PreservedMetadata> => {
  if (preserveOptions?.exif)
    throw unsupportedOperation('Preserving EXIF from TIFF input is not implemented')
  const boundSource = bindImageSourceSignal(source, preserveOptions?.signal)
  const description = await describeTiff(
    boundSource,
    withDefaultTiffLimits(limits, openJpegXlSequence),
    preserveOptions,
  )
  return description.iccProfile ? { icc: Uint8Array.from(description.iccProfile) } : {}
}

export const createTiffDecoder = async (
  source: ImageSource,
  limits: ImageLimits,
  decoderOptions: Readonly<DecoderOptions> = {},
  webpCodec?: ImageCodec,
  openJpegXlSequence?: TiffDocumentOptions['openJpegXlSequence'],
  display = false,
): Promise<ImageDecoder> => {
  const boundSource = bindImageSourceSignal(source, decoderOptions.signal)
  const tiffLimits = withDefaultTiffLimits(limits, openJpegXlSequence, webpCodec)
  const description = await describeTiff(boundSource, tiffLimits, decoderOptions, display)
  return displayDecoder(boundSource, description, tiffLimits, decoderOptions)
}
