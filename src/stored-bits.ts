import type { ImageMetadata } from './codec.ts'

/** Bits of the stored samples. BMP, ICO and TGA give the bits of a whole pixel instead. */
export const storedBits = ({
  format,
  bitDepth = 8,
  channelBitDepths = [],
}: Pick<ImageMetadata, 'format' | 'bitDepth' | 'channelBitDepths'>) =>
  ['bmp', 'ico', 'tga'].includes(format) ? 8 : Math.max(bitDepth, ...channelBitDepths)
