import { invalidInput } from '../errors.ts'
import { defaultImageLimits } from '../limits.ts'
import type { JpegXlFrameStructure } from './jpegxl-decode.ts'

/** Storage known before reading a frame's compressed sections or retaining any references. */
export function jpegXlSequenceFrameStorage(
  header: JpegXlFrameStructure,
  applyOrientation: boolean,
) {
  const terminalFullReplacement =
    header.frameType === 'regular' &&
    header.isLast &&
    header.frameOriginX === 0 &&
    header.frameOriginY === 0 &&
    header.frameWidth === header.width &&
    header.frameHeight === header.height &&
    (header.blending?.mode ?? 0) === 0 &&
    (header.extraChannelBlending?.every((blend) => blend.mode === 0) ?? true) &&
    (!applyOrientation || header.orientation === 1)
  const output =
    header.frameType === 'reference' || terminalFullReplacement
      ? 0
      : header.width * header.height * header.channelCount * 16
  const pixels = header.frameWidth * header.frameHeight
  const samples = pixels * header.channelCount
  const modular = header.encoding === 'modular'
  const features = modular && (header.frameFlags & 17) !== 0 ? pixels * 32 : 0
  const filters =
    modular && (header.gaborish || header.epfIterations > 0)
      ? header.codedWidth * header.codedHeight * 128
      : 0
  const upsample =
    header.upsampling !== 1 ||
    header.extraChannels.some(
      (channel, i) => channel.dimShift !== 0 || (header.extraChannelUpsampling[i] ?? 1) !== 1,
    )
  return {
    terminalFullReplacement,
    retained: output + samples * 8 + features,
    filters,
    reconstruction: upsample ? samples * 24 : 0,
  }
}

export interface JpegXlLimits {
  readonly maxBoxes: number
  readonly maxCodestreamBytes: number
  readonly maxHeaderBytes: number
  readonly maxInternalFrames: number
  readonly maxMetadataBytes: number
  readonly maxIccCompressedBytes: number
  readonly maxIccBytes: number
  readonly maxSegments: number
  readonly maxJpegMarkers: number
  readonly maxJpegScans: number
  readonly maxJpegHuffmanTables: number
  readonly maxJpegPaddingBits: number
  readonly maxReconstructedJpegBytes: number
}

export type JpegXlLimitOptions = Partial<JpegXlLimits>

export const defaultJpegXlLimits: Readonly<JpegXlLimits> = Object.freeze({
  maxBoxes: 4_096,
  maxCodestreamBytes: defaultImageLimits.maxInputBytes,
  maxHeaderBytes: 4_194_304,
  maxInternalFrames: 4_096,
  maxMetadataBytes: 16_777_216,
  maxIccCompressedBytes: 4_194_304,
  maxIccBytes: 16_777_216,
  maxSegments: 65_536,
  maxJpegMarkers: 16_384,
  maxJpegScans: 4_096,
  maxJpegHuffmanTables: 512,
  maxJpegPaddingBits: 16_777_216,
  maxReconstructedJpegBytes: 268_435_456,
})

const positiveSafeInteger = (name: keyof JpegXlLimits, value: number): number => {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw invalidInput(`${name} must be a positive safe integer`)
  }
  return value
}

export const resolveJpegXlLimits = (
  options: Readonly<JpegXlLimitOptions> = {},
): Readonly<JpegXlLimits> =>
  Object.freeze({
    maxBoxes: positiveSafeInteger('maxBoxes', options.maxBoxes ?? defaultJpegXlLimits.maxBoxes),
    maxCodestreamBytes: positiveSafeInteger(
      'maxCodestreamBytes',
      options.maxCodestreamBytes ?? defaultJpegXlLimits.maxCodestreamBytes,
    ),
    maxHeaderBytes: positiveSafeInteger(
      'maxHeaderBytes',
      options.maxHeaderBytes ?? defaultJpegXlLimits.maxHeaderBytes,
    ),
    maxInternalFrames: positiveSafeInteger(
      'maxInternalFrames',
      options.maxInternalFrames ?? defaultJpegXlLimits.maxInternalFrames,
    ),
    maxMetadataBytes: positiveSafeInteger(
      'maxMetadataBytes',
      options.maxMetadataBytes ?? defaultJpegXlLimits.maxMetadataBytes,
    ),
    maxIccCompressedBytes: positiveSafeInteger(
      'maxIccCompressedBytes',
      options.maxIccCompressedBytes ?? defaultJpegXlLimits.maxIccCompressedBytes,
    ),
    maxIccBytes: positiveSafeInteger(
      'maxIccBytes',
      options.maxIccBytes ?? defaultJpegXlLimits.maxIccBytes,
    ),
    maxSegments: positiveSafeInteger(
      'maxSegments',
      options.maxSegments ?? defaultJpegXlLimits.maxSegments,
    ),
    maxJpegMarkers: positiveSafeInteger(
      'maxJpegMarkers',
      options.maxJpegMarkers ?? defaultJpegXlLimits.maxJpegMarkers,
    ),
    maxJpegScans: positiveSafeInteger(
      'maxJpegScans',
      options.maxJpegScans ?? defaultJpegXlLimits.maxJpegScans,
    ),
    maxJpegHuffmanTables: positiveSafeInteger(
      'maxJpegHuffmanTables',
      options.maxJpegHuffmanTables ?? defaultJpegXlLimits.maxJpegHuffmanTables,
    ),
    maxJpegPaddingBits: positiveSafeInteger(
      'maxJpegPaddingBits',
      options.maxJpegPaddingBits ?? defaultJpegXlLimits.maxJpegPaddingBits,
    ),
    maxReconstructedJpegBytes: positiveSafeInteger(
      'maxReconstructedJpegBytes',
      options.maxReconstructedJpegBytes ?? defaultJpegXlLimits.maxReconstructedJpegBytes,
    ),
  })
