import type { DecoderOptions, ImageCodec, ImageDecoder } from '../codec.ts'
import { withFacts } from '../codec.ts'
import type { ImageLimits } from '../limits.ts'
import type { ImageSource } from '../source.ts'
import type { PngAcceleration, PngInflater } from './png.ts'
import { isPng, signature } from './png-common.ts'

export interface PngDecoding {
  readonly accelerations: readonly PngAcceleration[]
  readonly native16?: boolean
  readonly recoverPalette: boolean
  readonly maxExtraInflatedBytes: number
}

export const defaultDecoding: PngDecoding = {
  accelerations: [],
  recoverPalette: false,
  maxExtraInflatedBytes: 0,
}

export const decodePng = async (
  source: ImageSource,
  limits: ImageLimits,
  options?: Readonly<DecoderOptions>,
  decoding?: PngDecoding,
  inflate?: PngInflater,
): Promise<ImageDecoder> => {
  const { createPngDecoder } = await import('./png-decode.ts')
  return createPngDecoder(source, limits, options, decoding, inflate)
}

// The scientific reader exposes the default PNG raster as a single dataset.
export const pngRasterInput: ImageCodec = /* @__PURE__ */ withFacts(
  {
    decodedBytes(metadata, header) {
      // The validated IHDR distinguishes stored alpha from tRNS. Allow a filter byte per
      // scanline, including up to four passes through a single row in Adam7.
      const type = header[25]
      const channels = type === 6 ? 4 : type === 2 ? 3 : type === 4 ? 2 : 1
      const stride = Math.ceil((metadata.width * channels * (metadata.bitDepth ?? 8)) / 8)
      const filters = header[28] === 1 ? Math.min(metadata.width, 4) : 1
      return (stride + filters) * metadata.height
    },
  },
  {
    format: 'png',
    mimeTypes: ['image/png'],
    minimumBytes: signature.length,
    detect: isPng,
    async metadata(source, limits, options) {
      const { readPngMetadata } = await import('./png-metadata.ts')
      return readPngMetadata(source, limits, options?.frame)
    },
    createDecoder: (source, limits, options) =>
      decodePng(source, limits, options, { ...defaultDecoding, native16: true }),
  },
)
