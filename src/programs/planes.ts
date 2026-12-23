import type { OutputFormat, OutputOptions, PictureFormat } from './types.ts'

/** Formats that hold every plane of a stack. */
export const holdsPlanes = ({ format }: Pick<OutputOptions, 'format'>) =>
  format === 'ome-tiff' || format === 'ome-zarr'

type SampleFormat = Exclude<OutputFormat, PictureFormat>
const tagged = 'image/tiff'
export const sampleTypes: Readonly<Record<SampleFormat, string>> = {
  npy: 'application/octet-stream',
  tiff: tagged,
  cog: tagged,
  'ome-tiff': tagged,
  'ome-zarr': 'application/zip',
}

export const needsMissingTag = (format: SampleFormat) => sampleTypes[format] === tagged

/** Suggest a writer for a familiar file extension. Only the exact format key is accepted. */
export function sampleFormatHint(value: string) {
  return value
    .replace(/^tif$/u, 'tiff')
    .replace(/^ome[ ._-]?tiff?$/u, 'ome-tiff')
    .replace(/^(?:ome[ ._-]?)?zarr$/u, 'ome-zarr')
}
