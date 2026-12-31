import { type ImageCodec, type ImageMetadata, sourceFacts } from '../codec.ts'
import type { ImageLimits } from '../limits.ts'
import type { ImageSource } from '../source.ts'
import { gifFacts, pngFacts, webpFacts } from './chunk-metadata.ts'
import { containerFacts } from './container-metadata.ts'
import { icoFacts, jxlFacts, psdFacts, tiffFacts } from './document-metadata.ts'
import { jpegFacts } from './photo-upload-metadata.ts'
import type { Inventory } from './upload-metadata.ts'

/** Extensions and MIME subtypes that people use for a format, besides its own name. */
const aliases: Readonly<Record<string, readonly string[]>> = {
  jpeg: ['jpg', 'jpe', 'jfif', 'pjpeg'],
  png: ['x-png', 'apng'],
  tiff: ['tif', 'x-tiff'],
  heif: ['heic', 'heic-sequence', 'heif-sequence'],
  jpegxl: ['jxl'],
  avif: ['avifs', 'avif-sequence'],
  psd: ['psb', 'vnd.adobe.photoshop', 'x-photoshop'],
  ico: ['x-icon', 'vnd.microsoft.icon'],
  jp2: ['j2k', 'jpx'],
  dng: ['x-adobe-dng'],
  bmp: ['x-ms-bmp'],
  tga: ['x-tga'],
}

export const formatNames = (format: string): readonly string[] => [
  format,
  ...(aliases[format] ?? []),
]

export const knownTypes = new Set([
  'application/pdf',
  'text/plain',
  'image/svg+xml',
  ...Object.entries(aliases).flatMap(([format, names]) =>
    [format, ...names].map((name) => `image/${name}`),
  ),
  'image/webp',
  'image/gif',
  'image/qoi',
])

/** The MIME type of a file that a reader of documents opened. */
export const readerType = (format: string): string | undefined =>
  ({ pdf: 'application/pdf', tiff: 'image/tiff' })[format]

/** The file holds readings of a camera sensor and no finished colors. */
export const isSensorData = (format: string | undefined): boolean => format === 'dng'

/** Reads what a file holds besides its main picture. `several` means that no picture is chosen. */
export async function formatFacts(
  format: string,
  facts: Inventory,
  source: ImageSource,
  reader: ImageSource,
  several: boolean,
  picture?: {
    readonly codec: ImageCodec
    readonly limits: Readonly<ImageLimits>
    readonly metadata: ImageMetadata
  },
): Promise<void> {
  if (format === 'tiff') return tiffFacts(facts, reader, several)
  if (!picture) {
    facts.unchecked.add('Metadata')
    return
  }
  const { codec, limits, metadata } = picture
  switch (format) {
    case 'raw':
      return
    case 'jpeg':
      await jpegFacts(facts, source)
      break
    case 'png':
      await pngFacts(facts, reader)
      break
    case 'webp':
      await webpFacts(facts, reader)
      break
    case 'gif':
      await gifFacts(facts, reader)
      break
    case 'avif':
    case 'heif':
      await containerFacts(facts, reader)
      break
    case 'psd':
      await psdFacts(facts, reader, limits, metadata)
      break
    case 'ico':
      await icoFacts(facts, reader, limits)
      break
    case 'jpegxl':
      await jxlFacts(facts, reader, limits)
      break
    default:
      facts.unchecked.add('Metadata')
      if (codec[sourceFacts]?.iccOnly && codec.preservedMetadata) {
        const { icc } = await codec.preservedMetadata(reader, limits, {
          exif: false,
          icc: true,
        })
        // The JPEG 2000 reader shows gray samples without their profile.
        if (icc) facts.icc(icc, facts.model !== 'gray')
      }
  }
}
