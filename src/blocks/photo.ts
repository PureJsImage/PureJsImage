import type { DecoderOptions, ImageCodec, ImageDecoder } from '../codec.ts'
import { sourceFacts } from '../codec.ts'
import { unsupportedOperation } from '../errors.ts'
import { checkFrame, photoGeometry } from '../inspect/geometry.ts'
import type { Session } from '../inspect/inspect.ts'
import { imageConstraint, imageLimits } from '../inspect/limits.ts'
import type { ResizeOptions } from '../pipeline.ts'
import type { PixelFormat, PixelStorageDescriptor } from '../pixel.ts'
import type { RasterSampleType } from '../raster.ts'
import type { PlaneSelection, usesCodec } from './source.ts'
import type { Range } from './step.ts'

type Photo = NonNullable<ReturnType<typeof usesCodec>>

/** One value for each pixel, and no opacity. */
function isOneChannel({
  hasAlpha,
  channels,
  colorSemantics,
  colorSpace,
  chromaSubsampling,
}: Photo['metadata']) {
  if (hasAlpha) return false
  return (
    channels === 1 ||
    colorSpace === 'gray' ||
    colorSemantics?.family === 'gray' ||
    chromaSubsampling === '400'
  )
}

// HDR, gain maps and animation have their own display paths.
export function grayAvifProfile({
  format,
  frames = 1,
  auxiliaryImages,
  colorProfile,
}: Photo['metadata']) {
  return format === 'avif' &&
    frames === 1 &&
    !auxiliaryImages &&
    colorProfile?.kind === 'nclx' &&
    ![16, 18].includes(colorProfile.transferCharacteristics)
    ? colorProfile
    : undefined
}

export async function photoPlane(
  { inspection }: Session,
  { codec, source, metadata }: Photo,
  select: PlaneSelection,
) {
  const { limits } = inspection
  const { frame = 0, signal } = select
  const { frames = 1 } = metadata
  checkFrame(frame, frames)
  if (metadata.unsupportedPreview) throw unsupportedOperation(metadata.unsupportedPreview)
  const issue = imageConstraint(metadata, limits, codec)
  if (issue) throw issue
  const oneChannel = isOneChannel(metadata)
  const decoder: DecoderOptions = {
    colorOutput:
      codec.format === 'avif' || (codec[sourceFacts]?.normalizeDepth && oneChannel)
        ? 'preserve'
        : 'srgb',
    tolerantDecoding: select.tolerantDecoding ?? true,
    ...(oneChannel && grayAvifProfile(metadata) && { preserveIcc: true, displayWindow: true }),
    // Measurements use the numbers of a gray file, without its gamma or profile.
    ...(metadata.colorSpace === 'gray' &&
      codec[sourceFacts]?.grayNumbers && { displayWindow: true }),
    ...(codec[sourceFacts]?.normalizeDepth && metadata.hasAlpha && { alphaOutput: 'straight' }),
    ...(frames > 1 || metadata.animation ? { frame } : {}),
    ...(signal ? { signal } : {}),
  }
  const codecLimits = imageLimits(limits, codec)
  // TIFF pages may carry different sizes and orientation tags.
  const geometry = photoGeometry(
    frame > 0 && codec[sourceFacts]?.frameGeometry
      ? await codec.metadata(source, codecLimits, decoder)
      : metadata,
  )
  return { geometry, decoder, codecLimits, oneChannel }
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
export type SmallerFormat = `${'gray' | 'rgb' | 'rgba'}${8 | 16}`

/** The pixels that the pipeline gives for a stored format, or nothing when it is no plain photo. */
export function smallerFormat(
  codec: ImageCodec,
  stored: PixelFormat,
  { fit, background }: ResizeOptions,
  deep = false,
): SmallerFormat | undefined {
  // JPEG XL samples do not have to fill whole bytes. Normalize to the target depth.
  if (codec[sourceFacts]?.normalizeDepth) {
    if (!stored.startsWith('rgb')) return
    return `${stored.startsWith('rgba') || background === 'transparent' ? 'rgba' : 'rgb'}${deep ? 16 : 8}`
  }
  if (stored === 'gray8' || stored === 'rgb8' || stored === 'rgba8') {
    if (background === 'transparent') return 'rgba8'
    return stored === 'gray8' && fit === 'contain' ? 'rgb8' : stored
  }
  if (stored === 'gray16' || stored === 'rgb16' || stored === 'rgba16') {
    if (background === 'transparent') return 'rgba16'
    return stored === 'gray16' && fit === 'contain' ? 'rgb16' : stored
  }
}
