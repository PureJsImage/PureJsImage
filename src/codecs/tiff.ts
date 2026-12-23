import type { ImageCodec } from '../codec.ts'
import type { ImageSink } from '../sink.ts'
import type { TiffDocumentEncodeRequest } from './tiff-encode.ts'
import { createTiffInput, type TiffCodecOptions } from './tiff-input.ts'

export type {
  TiffDocumentEncodeRequest,
  TiffEncodeOptions,
  TiffPageEncodeRequest,
} from './tiff-encode.ts'
export { openTiffDocument, type TiffCodecOptions } from './tiff-input.ts'

export const encodeTiffDocument = async (
  sink: ImageSink,
  request: Readonly<TiffDocumentEncodeRequest>,
): Promise<void> => {
  const writer = await import('./tiff-encode.ts')
  return writer.encodeTiffDocument(sink, request)
}

export const createTiffCodec = (options: Readonly<TiffCodecOptions> = {}): ImageCodec => ({
  ...createTiffInput(options),
  async createEncoder(sink, request) {
    const { TiffEncoder } = await import('./tiff-encode.ts')
    return TiffEncoder.create(sink, request)
  },
})

export const tiffCodec = /* @__PURE__ */ createTiffCodec()
