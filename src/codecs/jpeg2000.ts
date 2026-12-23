import type { ImageCodec } from '../codec.ts'
import { withFacts } from '../codec.ts'
import { isJpeg2000 } from './jpeg2000-signature.ts'

export const jpeg2000Codec: ImageCodec = /* @__PURE__ */ withFacts(
  { name: 'JPEG 2000', deepColor: true, measuredReader: true, iccOnly: true },
  {
    format: 'jp2',
    mimeTypes: ['image/jp2', 'image/jph', 'image/jphc'],
    minimumBytes: 12,
    detect: isJpeg2000,
    async metadata(source, limits) {
      const { readJpeg2000Metadata } = await import('./jpeg2000-metadata.ts')
      return readJpeg2000Metadata(source, limits)
    },
    async preservedMetadata(source, limits) {
      const { preservedJpeg2000Metadata } = await import('./jpeg2000-metadata.ts')
      return preservedJpeg2000Metadata(source, limits)
    },
    async createDecoder(source, limits, options) {
      const { createJpeg2000Decoder } = await import('./jpeg2000-file.ts')
      const { displayWindow, colorOutput } = options ?? {}
      const samples = displayWindow ? 'window' : colorOutput === 'preserve' ? 'deep' : 'display'
      return createJpeg2000Decoder(source, limits, samples)
    },
  },
)
