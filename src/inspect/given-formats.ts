import type { ImageCodec } from '../codec.ts'
import { unsupportedFormat } from '../errors.ts'
import type { GeoRasterReader } from '../geo/readers/index.ts'
import { recognizeInputFormat } from '../input-format.ts'
import { forImages, type ScientificReader } from '../scientific/reader.ts'
import type { Discover, Formats } from './formats.ts'
import { bestReader, image, openedArrays, openGeo, tiffArray, tiffPicture } from './open-with.ts'

/** A reader for scientific files, or a reader for maps. */
export type FileReader = ScientificReader | GeoRasterReader

const isGeo = (reader: FileReader): reader is GeoRasterReader =>
  reader.descriptor.id.startsWith('purejsimage/geo/')

/** Only these codecs and readers. A file goes to the readers first, and then to the codecs. */
export function givenFormats(codecs: readonly ImageCodec[], given: readonly FileReader[]): Formats {
  const readers = given.map((reader) => (isGeo(reader) ? reader : forImages(reader)))
  const codecOf = (format: string) => codecs.find((codec) => codec.format === format)

  const discover: Discover = async (context, header, _companions, state) => {
    const { readerId } = context
    const recognized = recognizeInputFormat(header)
    if (recognized) state.recognized = recognized
    const named = readerId?.startsWith('purejsimage/codecs/')
      ? codecOf(readerId.slice('purejsimage/codecs/'.length))
      : undefined
    if (named) return image(context, header, state, named)
    const candidates = readers.map((reader) => ({
      id: reader.descriptor.id,
      load: async () => reader,
    }))
    const reader = readerId
      ? readers.find(({ descriptor }) => descriptor.id === readerId)
      : await bestReader(candidates, context, state)
    if (reader && isGeo(reader)) return openGeo(reader, context, state)
    if (reader) {
      state.selected = reader.descriptor
      const tiff = !readerId && reader.descriptor.id === 'purejsimage/tiff' && codecOf('tiff')
      if (tiff) return tiffPicture(context, header, state, () => reader.open(context), tiff)
      const document = await reader.open(context)
      return reader.descriptor.id === 'purejsimage/tiff'
        ? tiffArray(document, state)
        : openedArrays(document, state)
    }
    const codec = readerId
      ? undefined
      : codecs.find((item) => header.length >= item.minimumBytes && item.detect(header))
    if (codec) return image(context, header, state, codec)
    state.missing = readerId
      ? `createTools has no reader "${readerId}". Pass it in "readers", or its codec in "codecs".`
      : `createTools has no codec or reader that opens this ${recognized ? `${recognized.name} ` : ''}file. Pass one in "codecs" or "readers".`
    throw unsupportedFormat(state.missing)
  }

  return { codec: async (format) => codecOf(format), discover: async () => discover }
}
