import type { ImageCodec } from '../codec.ts'
import { unsupportedOperation } from '../errors.ts'

const webpCodec = async () => (await import('../codec-entries/webp.ts')).webpCodec

/** The decoder of WebP tiles loads with the first tile. */
export const embeddedCodecs: readonly ImageCodec[] = [
  {
    format: 'webp',
    mimeTypes: [],
    minimumBytes: 0,
    detect: () => false,
    metadata: async (...input) => (await webpCodec()).metadata(...input),
    async createDecoder(...input) {
      const { createDecoder } = await webpCodec()
      if (!createDecoder) throw unsupportedOperation('WebP tiles need a decoder')
      return createDecoder(...input)
    },
  },
]
