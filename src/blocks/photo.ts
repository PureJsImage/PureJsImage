import type { DecoderOptions, ImageCodec, ImageDecoder } from '../codec.ts'
import { isSrgbGamma } from '../codecs/icc.ts'
import type { PixelColorSemantics } from '../color.ts'
import { invalidInput, limitExceeded, unsupportedOperation } from '../errors.ts'
import { checkedRegion, photoGeometry } from '../inspect/geometry.ts'
import type { Session } from '../inspect/inspect.ts'
import { imageConstraint, imageLimits } from '../inspect/limits.ts'
import type { ResizeOptions } from '../pipeline.ts'
import type { PixelFormat, PixelStorageDescriptor } from '../pixel.ts'
import type { RasterSampleType } from '../raster.ts'
import { short } from './shared/words.ts'
import type { PlaneSelection, usesCodec } from './source.ts'
import type { Range } from './step.ts'

type Photo = NonNullable<ReturnType<typeof usesCodec>>

/** One value for each pixel, and no opacity. */
function isOneChannel({
  hasAlpha,
  channels,
  colorSemantics,
  chromaSubsampling,
}: Photo['metadata']) {
  if (hasAlpha) return false
  return channels === 1 || colorSemantics?.family === 'gray' || chromaSubsampling === '400'
}

/**
 * Decoders make pictures. For blocks, a file with more than 8 bits keeps them. One channel keeps
 * the numbers of the file, without its gamma, unless `displayed` asks for the picture.
 */
function samplesOf(format: string, oneChannel: boolean, displayed: boolean): DecoderOptions {
  const preserve = format === 'avif' || (format === 'jpegxl' && oneChannel && !displayed)
  return {
    colorOutput: preserve ? 'preserve' : 'srgb',
    ...(format === 'png' && !displayed ? { displayWindow: true } : {}),
  }
}

/** What a careful reader must know about the numbers of one channel. */
export function grayNotes({ expandedGrayMax: white = 255, colorSemantics }: ImageDecoder) {
  const notes: string[] = []
  if (white < 255)
    notes.push(
      `The file stores numbers from 0 to ${white}. They were multiplied by ${short(255 / white)}, so white is 255.`,
    )
  const gamma = colorSemantics?.family === 'gray' ? gammaOf(colorSemantics) : undefined
  if (gamma)
    notes.push(`The file states ${gamma}. The numbers are as stored, and it was not applied.`)
  return notes
}

/** The curve of a gray file, when it is not the one that every screen expects. */
function gammaOf({ transfer }: PixelColorSemantics) {
  const { kind } = transfer
  if (kind === 'linear') return 'a gamma of 1'
  if (kind === 'gamma')
    return isSrgbGamma(1 / transfer.exponent) ? undefined : `a gamma of ${short(transfer.exponent)}`
  if (kind === 'source-profile') return 'a color profile'
  return kind === 'srgb' || kind === 'unspecified' ? undefined : `the curve ${kind}`
}

export async function photoPlane(
  { inspection }: Session,
  { codec, source, metadata }: Photo,
  { stored, ...select }: PlaneSelection,
) {
  const { limits } = inspection
  const { frame = 0, region, signal } = select
  const { frames = 1 } = metadata
  if (!Number.isSafeInteger(frame) || frame < 0 || frame >= frames)
    throw invalidInput('Choose a frame listed by inspect')
  if (metadata.unsupportedPreview) throw unsupportedOperation(metadata.unsupportedPreview)
  const issue = imageConstraint(metadata, limits)
  if (issue) throw limitExceeded(issue)
  const oneChannel = isOneChannel(metadata)
  const decoder: DecoderOptions = {
    ...samplesOf(codec.format, oneChannel, stored === false),
    ...(codec.format === 'jpegxl' && metadata.hasAlpha ? { alphaOutput: 'straight' } : {}),
    ...(frames > 1 || metadata.animation ? { frame } : {}),
    ...(signal ? { signal } : {}),
  }
  const codecLimits = imageLimits(limits, codec.format)
  // TIFF pages may carry different sizes and orientation tags.
  const geometry = photoGeometry(
    frame > 0 && codec.format === 'tiff'
      ? await codec.metadata(source, codecLimits, decoder)
      : metadata,
  )
  const crop = checkedRegion(region)
  if (crop && (crop.x + crop.width > geometry.width || crop.y + crop.height > geometry.height))
    throw invalidInput('Crop is outside the displayed image')
  return { geometry, crop, decoder, codecLimits, oneChannel }
}

export function sampleType({
  sampleType,
  bytesPerSample,
}: PixelStorageDescriptor): RasterSampleType {
  if (sampleType === 'floating-point')
    return bytesPerSample === 2 ? 'float16' : bytesPerSample === 4 ? 'float32' : 'float64'
  if (sampleType === 'signed-integer') return bytesPerSample === 1 ? 'int8' : 'int16'
  if (bytesPerSample === 1) return 'uint8'
  return bytesPerSample === 2 ? 'uint16' : bytesPerSample === 4 ? 'uint32' : 'uint64'
}

export function photoRanges(
  decoder: ImageDecoder,
  storage: PixelStorageDescriptor,
): readonly Range[] {
  const levels = 2 ** (8 * storage.bytesPerSample)
  return Array.from({ length: storage.channels }, (_, channel): Range => {
    if (storage.sampleType === 'floating-point') return [0, 1]
    if (storage.sampleType === 'signed-integer') return [-levels / 2, levels / 2 - 1]
    const bits = decoder.execution?.sampleBitDepths[channel] ?? 8 * storage.bytesPerSample
    return [0, 2 ** bits - 1]
  })
}

/** Pixels that the photo pipeline resizes in the same way as a file that it writes. */
const plain = /^(?:gray|rgb|rgba)(?:8|16)$/u

/** The pixels that the pipeline gives for a stored format, or nothing when it is no plain photo. */
export function smallerFormat(
  codec: ImageCodec,
  stored: PixelFormat,
  { fit }: ResizeOptions,
): PixelFormat | undefined {
  // JPEG XL samples do not have to fill whole bytes, so its colors become bytes first.
  const format =
    codec.format !== 'jpegxl'
      ? stored
      : stored.startsWith('rgba')
        ? 'rgba8'
        : stored.startsWith('rgb')
          ? 'rgb8'
          : undefined
  if (!format || !plain.test(format)) return
  // The border of `contain` has a color.
  if (fit !== 'contain') return format
  return format === 'gray8' ? 'rgb8' : format === 'gray16' ? 'rgb16' : format
}
