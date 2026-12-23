import type { ImageDecoder } from '../codec.ts'
import { codestreamDecoder, type Jpeg2000CodestreamOptions } from '../codecs/jpeg2000-codestream.ts'
import { HtDecoder } from '../codecs/jpeg2000-ht.ts'

export { jpeg2000Codec } from '../codecs/jpeg2000.ts'
export type {
  Jpeg2000CodestreamColorSpace,
  Jpeg2000CodestreamOptions,
} from '../codecs/jpeg2000-codestream.ts'

export const createJpeg2000CodestreamDecoder = (
  codestream: Uint8Array,
  options: Readonly<Jpeg2000CodestreamOptions> = {},
): ImageDecoder => codestreamDecoder(codestream, options, HtDecoder)
