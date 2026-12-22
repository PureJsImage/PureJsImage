import type { DecoderOptions, ImageCodec, ImageDecoder } from '../codec.ts'
import { invalidInput, limitExceeded, unsupportedOperation } from '../errors.ts'
import { photoGeometry } from '../inspect/describe.ts'
import type { Session } from '../inspect/inspect.ts'
import { imageConstraint, imageLimits } from '../inspect/limits.ts'
import { checkedRegion, type SelectionOptions } from '../inspect/selection.ts'
import type { ResizeOptions } from '../pipeline.ts'
import type { PixelFormat, PixelStorageDescriptor } from '../pixel.ts'
import type { RasterSampleType } from '../raster.ts'
import type { Range } from './step.ts'

/** Ordinary pictures of a TIFF or JP2 also open as stored samples when a plane is requested. */
export function usesCodec({ opened }: Session, { at, axes, channel, level }: SelectionOptions) {
  if (opened.kind !== 'image') return
  const plane = at || axes || channel !== undefined || level !== undefined
  if (!plane) return opened
  if (opened.native) return
  throw invalidInput('Use a frame and an optional crop for an ordinary image')
}

type Photo = NonNullable<ReturnType<typeof usesCodec>>

export async function photoPlane(
  { inspection }: Session,
  { codec, source, metadata }: Photo,
  select: SelectionOptions,
) {
  const { limits } = inspection
  const { frame = 0, region, signal } = select
  const { frames = 1 } = metadata
  if (!Number.isSafeInteger(frame) || frame < 0 || frame >= frames)
    throw invalidInput('Choose a frame listed by inspect')
  if (metadata.unsupportedPreview) throw unsupportedOperation(metadata.unsupportedPreview)
  const issue = imageConstraint(metadata, limits)
  if (issue) throw limitExceeded(issue)
  const decoder: DecoderOptions = {
    colorOutput: 'srgb',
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
  return { geometry, crop, decoder, codecLimits }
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
