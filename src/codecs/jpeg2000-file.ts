import type { ImageDecoder } from '../codec.ts'
import { type ImageLimits, validateImageDimensions } from '../limits.ts'
import { pixelBytesPerPixel } from '../pixel.ts'
import { type ImageSource, readExactly } from '../source.ts'
import {
  ColorManagedDecoder,
  ColorManagedDecoder16,
  parseRgbIccTransform,
  parseRgbIccTransform16,
} from './icc.ts'
import { Jpeg2000Decoder } from './jpeg2000-codestream.ts'
import { HtDecoder } from './jpeg2000-ht.ts'
import {
  describeContainer,
  displayLayout,
  type Jp2Samples,
  validateContainerSize,
} from './jpeg2000-metadata.ts'
import { parseCodestream } from './jpeg2000-packets.ts'

export const createJpeg2000Decoder = async (
  source: ImageSource,
  limits: ImageLimits,
  samples?: Jp2Samples,
): Promise<ImageDecoder> => {
  const container = await describeContainer(source, limits)
  const codestream = await readExactly(
    source,
    container.codestreamOffset,
    container.codestreamLength,
  )
  const parsed = parseCodestream(codestream, limits, { Ht: HtDecoder })
  validateContainerSize(container, parsed.size)
  const decoder = new Jpeg2000Decoder(
    { container, codestream, parsed },
    displayLayout(container, samples),
  )
  validateImageDimensions(
    decoder.width,
    decoder.height,
    1,
    limits,
    pixelBytesPerPixel(decoder.pixelFormat),
  )
  const { icc, colorSpace } = container
  if (!icc || colorSpace === 'gray') return decoder
  if (!decoder.pixelFormat.endsWith('16'))
    return new ColorManagedDecoder(decoder, parseRgbIccTransform(icc))
  return new ColorManagedDecoder16(decoder, {
    kind: 'rgb',
    transform: parseRgbIccTransform16(icc),
  })
}
