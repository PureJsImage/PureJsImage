import { type ImageCodec, sourceFacts } from '../codec.ts'
import type { PhotoMetadata } from '../inspect/discover.ts'

/** One value for each pixel, and maybe an opacity. */
export const isGray = ({
  colorSpace = '',
  channels,
  components,
  chromaSubsampling,
}: PhotoMetadata) =>
  colorSpace !== 'indexed' &&
  (chromaSubsampling === '400' || /gray/iu.test(colorSpace) || (channels ?? components ?? 3) < 3)

export const headerBytes = 2048

/** Gray with more than 8 bits is measured data. As a picture it would come out almost black. */
export const holdsValues = (metadata: PhotoMetadata, codec: ImageCodec) =>
  isGray(metadata) && (metadata.bitDepth ?? 8) > 8 && !codec[sourceFacts]?.grayIsPicture
