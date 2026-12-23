import type { SampleWriter, WrittenImage } from '../programs/writer.ts'
import type { ImageSink } from '../sink.ts'
import type { EntrySink } from './entries.ts'
import type { WriterOptions } from './tiles.ts'

export type { EntrySink } from './entries.ts'
export { type WriterOptions, writeTiles } from './tiles.ts'

export type SampleFormat = 'npy' | 'tiff' | 'cog' | 'ome-tiff'

/** Load the writer of one format, for an output that is one file. */
export async function createSampleWriter(
  format: SampleFormat,
  sink: ImageSink,
  image: WrittenImage,
  options: WriterOptions,
): Promise<SampleWriter> {
  switch (format) {
    case 'npy':
      return (await import('./npy.ts')).createNpyWriter(sink, image, options)
    case 'tiff':
      return (await import('./tiff.ts')).createTiffWriter(sink, image, options)
    case 'cog':
      return (await import('./cog.ts')).createCogWriter(sink, image, options)
    case 'ome-tiff':
      return (await import('./ome-tiff.ts')).createOmeTiffWriter(sink, image, options)
  }
}

/** Load the writer of OME-Zarr, whose output is many files. */
export async function createEntryWriter(
  format: 'ome-zarr',
  entries: EntrySink,
  image: WrittenImage,
  options: WriterOptions,
): Promise<SampleWriter> {
  switch (format) {
    case 'ome-zarr':
      return (await import('./ome-zarr.ts')).createOmeZarrWriter(entries, image, options)
  }
}
