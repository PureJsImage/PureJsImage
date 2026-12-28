import type { AbortOptions } from '../abort.ts'
import { type ImageCodec, sourceFacts } from '../codec.ts'
import type { ImageSource } from '../source.ts'
import type { TiffDocument, TiffDocumentOptions } from '../tiff/types.ts'
import { isTiff } from './tiff-signature.ts'

export const openTiffDocument = async (
  source: ImageSource,
  options?: Readonly<TiffDocumentOptions>,
): Promise<TiffDocument> => {
  const { readTiffDocument } = await import('./tiff-decode.ts')
  return readTiffDocument(source, options)
}

/** Which metadata blocks the tags of a page name. */
async function held(source: ImageSource, frame: number, options: Readonly<AbortOptions>) {
  const { heldTiffTags } = await import('./tiff-decode.ts')
  options.signal?.throwIfAborted()
  return heldTiffTags(source, frame, options.signal)
}

export interface TiffCodecOptions {
  readonly openJpegXlSequence?: TiffDocumentOptions['openJpegXlSequence']
  readonly embeddedCodecs?: readonly ImageCodec[]
}

export const createTiffInput = (
  options: Readonly<TiffCodecOptions> = {},
  display = false,
): ImageCodec => {
  const webpCodec = options.embeddedCodecs?.find((codec) => codec.format === 'webp')
  return {
    format: 'tiff',
    mimeTypes: ['image/tiff', 'image/x-tiff'],
    minimumBytes: 4,
    selection: { frames: true, resolutionLevels: true },
    detect: isTiff,
    async metadata(source, limits, decoderOptions) {
      const { readTiffMetadata } = await import('./tiff-decode.ts')
      return readTiffMetadata(source, limits, decoderOptions, options.openJpegXlSequence, display)
    },
    async preservedMetadata(source, limits, preserveOptions) {
      const { preserveTiffMetadata } = await import('./tiff-decode.ts')
      return preserveTiffMetadata(source, limits, preserveOptions, options.openJpegXlSequence)
    },
    [sourceFacts]: {
      version: '2',
      cameraMetadata: true,
      grayNumbers: true,
      frameGeometry: true,
      measuredReader: true,
      held,
      async pageSizes(source, count) {
        const { tiffPageSizes } = await import('./tiff-decode.ts')
        return tiffPageSizes(source, count)
      },
    },
    async createDecoder(source, limits, decoderOptions) {
      const { createTiffDecoder } = await import('./tiff-decode.ts')
      return createTiffDecoder(
        source,
        limits,
        decoderOptions,
        webpCodec,
        options.openJpegXlSequence,
        display,
      )
    },
  }
}
