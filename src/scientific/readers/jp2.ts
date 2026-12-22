import { jpeg2000Codec } from '../../codecs/jpeg2000.ts'
import { jp2Map } from '../formats/jp2-map.ts'
import { imageCodecReader } from '../image-codec-reader.ts'
import type { ScientificReaderDescriptor } from '../reader.ts'

export const jp2ReaderDescriptor: ScientificReaderDescriptor = Object.freeze({
  id: 'purejsimage/jp2',
  version: '1.1.0',
  format: 'JPEG 2000 / JP2',
  extensions: Object.freeze(['jp2']),
  mediaTypes: Object.freeze(['image/jp2']),
  capabilities: Object.freeze({
    resources: 'single',
    datasets: 'single',
    axes: 'xy',
    sampleType: '8-bit-or-16-bit',
    fallback: 'image-codec',
  }),
})

export const jp2Reader = imageCodecReader(
  {
    descriptor: jp2ReaderDescriptor,
    codec: {
      ...jpeg2000Codec,
      async createDecoder(source, limits) {
        const { createJpeg2000Decoder } = await import('../../codecs/jpeg2000-file.ts')
        return createJpeg2000Decoder(source, limits, 'native')
      },
    },
  },
  jp2Map,
)
