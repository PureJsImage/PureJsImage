import type { SampleWriter, WrittenImage } from '../programs/writer.ts'
import type { ImageSink } from '../sink.ts'
import { geoFields } from './geotiff.ts'
import { type Field, pagesWriter, textField, valueFields } from './tiff-file.ts'
import { missingMarkers, type WriterOptions } from './tiles.ts'

/** Tags that TIFF and COG share. Smaller copies in a file repeat only the missing marker. */
export function tiffFields(image: WrittenImage) {
  const values = valueFields(image, missingMarkers(image))
  const map = geoFields(image)
  const fields: Field[] = [...values.fields, ...map.fields]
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
