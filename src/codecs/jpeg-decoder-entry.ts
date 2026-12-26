import type { DecoderOptions, ImageDecoder } from '../codec.ts'
import type { ImageLimits } from '../limits.ts'
import type { ImageSource } from '../source.ts'
import type { JpegAcceleration } from './jpeg.ts'
import type { ThumbnailDecoder } from './jpeg-baseline.ts'

export const decodeJpeg = async (
  source: ImageSource,
  limits: ImageLimits,
  options: Readonly<DecoderOptions> & { readonly pdfColorTransform?: 0 | 1 } = {},
  accelerations: readonly JpegAcceleration[] = [],
  thumbnail?: ThumbnailDecoder,
): Promise<ImageDecoder> => {
  const { createJpegDecoder } = await import('./jpeg-decode.ts')
  return createJpegDecoder(source, limits, options, accelerations, thumbnail)
}
