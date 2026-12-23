import type { SampleWriter, WrittenImage } from '../programs/writer.ts'
import type { ImageSink } from '../sink.ts'
import { geoFields } from './geotiff.ts'
import { type Field, pagesWriter, textField, valueFields } from './tiff-file.ts'
import { missingMarkers, type WriterOptions } from './tiles.ts'

const escapes = { '&': '&amp;', '<': '&lt;', '>': '&gt;' } as const
const xml = (text: string) =>
  text.replace(/[&<>]/gu, (letter) => escapes[letter as keyof typeof escapes])

/** Scale, offset and unit of the samples in the XML that GDAL and rasterio read. */
export function meaningFields({ conversions = [] }: WrittenImage): Field[] {
  const item = (channel: number, name: string, text: string) =>
    `  <Item name="${name}" sample="${channel}" role="${name.toLowerCase()}">${xml(text)}</Item>`
  const items = conversions.flatMap(({ scale, offset, unit }, channel) => [
    ...(scale === 1 && offset === 0
      ? []
      : [item(channel, 'OFFSET', String(offset)), item(channel, 'SCALE', String(scale))]),
    ...(unit ? [item(channel, 'UNITTYPE', unit)] : []),
  ])
  return items.length
    ? [textField(42112, ['<GDALMetadata>', ...items, '</GDALMetadata>', ''].join('\n'))]
    : []
}

/** Tags that TIFF and COG share. Smaller copies in a file repeat only the missing marker. */
export function tiffFields(image: WrittenImage) {
  const values = valueFields(image, missingMarkers(image))
  const map = geoFields(image)
  const fields: Field[] = [...values.fields, ...map.fields, ...meaningFields(image)]
  if (image.description) fields.push(textField(270, image.description))
  return { fields, changes: [...values.changes, ...map.changes] }
}

/** TIFF in tiles, with GeoTIFF tags for a map. The planes of a stack become pages. */
export function createTiffWriter(
  sink: ImageSink,
  image: WrittenImage,
  options: WriterOptions,
): SampleWriter {
  const { fields, changes } = tiffFields(image)
  const { axes = [] } = image
  if (axes.length > 0)
    changes.push({
      code: 'METADATA_DROPPED',
      message: `The planes of ${axes.map(({ name }) => name).join(', ')} are pages without names or positions.`,
    })
  return pagesWriter(sink, image, () => fields, changes, options)
}
