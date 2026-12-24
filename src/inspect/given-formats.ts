import { type ImageCodec, sourceFacts } from '../codec.ts'
import { unsupportedFormat } from '../errors.ts'
import type { GeoRasterReader } from '../geo/readers/index.ts'
import { recognizeInputFormat } from '../input-format.ts'
import { forImages, type ScientificReader } from '../scientific/reader.ts'
import type { Discover, FileOpener, Formats } from './formats.ts'
import { bestReader, image, openFile, openGeo, openSamples } from './open-with.ts'

/** A reader for scientific files, for maps, or for documents such as PDF. */
export type FileReader = ScientificReader | GeoRasterReader | FileOpener

const isOpener = (reader: FileReader): reader is FileOpener => 'openFile' in reader
const isGeo = (reader: FileReader): reader is GeoRasterReader =>
  reader.descriptor.id.startsWith('purejsimage/geo/')

/** Only these codecs and readers. A file goes to the readers first, and then to the codecs. */
export function givenFormats(codecs: readonly ImageCodec[], given: readonly FileReader[]): Formats {
  const openers = given.filter(isOpener)
  const readers = given.flatMap((reader) =>
    isOpener(reader) ? [] : isGeo(reader) ? reader : forImages(reader),
  )
  const codecOf = (format: string) => codecs.find((codec) => codec.format === format)

  const discover: Discover = async (context, header, _companions, state) => {
    const { readerId } = context
    const recognized = recognizeInputFormat(header)
    if (recognized) state.recognized = recognized
    if (readerId?.startsWith('purejsimage/codecs/')) {
      const name = readerId.slice('purejsimage/codecs/'.length)
      const named = codecOf(name)
      if (named) return image(context, header, state, named)
      for (const reader of openers) {
        const display = await reader.display?.(name, state)
        if (display) return image(context, header, state, display)
      }
    }
    for (const reader of openers)
      if (readerId ? reader.descriptor.id === readerId : await reader.recognizes(header, context)) {
        state.candidates.push(reader.descriptor.id)
        return openFile(reader, context, state)
      }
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
      const codec = readerId
        ? undefined
        : codecOf(reader.descriptor.id.slice('purejsimage/'.length))
      return openSamples(reader, context, header, state, () => reader.open(context), codec)
    }
    // `inspect` names a measured reader for some pictures, such as purejsimage/png. The codec shows the
    // same picture. For TIFF and JPEG 2000 the two differ, so there the reader itself is needed.
    const same = codecOf(/^purejsimage\/(\w+)$/u.exec(readerId ?? '')?.[1] ?? '')
    const measured = same?.[sourceFacts]?.measuredReader
    const codec = readerId
      ? measured
        ? undefined
        : same
      : codecs.find((item) => header.length >= item.minimumBytes && item.detect(header))
    if (codec) return image(context, header, state, codec)
    state.missing = readerId
      ? `This app has no reader "${readerId}". Pass it in "readers"${measured ? `, or set "reader" to "purejsimage/codecs/${same?.format}" for the picture` : ', or its codec in "codecs"'}.`
      : `This app has no codec or reader that opens this ${recognized ? `${recognized.name} ` : ''}file. Pass one in "codecs" or "readers".`
    throw unsupportedFormat(state.missing)
  }

  return {
    codec: async (format, route) => {
      const codec = codecOf(format)
      if (!route || !!codec?.[sourceFacts]?.measuredReader === (route === 'samples')) return codec
    },
    discover: async () => discover,
  }
}
