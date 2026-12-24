import type { TiffEncodedCacheSource } from '../../codecs/tiff-read.ts'
import type { GeoTiffProfile } from '../../geotiff.ts'
import type { ImageSource } from '../../source.ts'
import type { TiffDirectory, TiffDocument } from '../../tiff/types.ts'
import type { ScientificDocument } from '../reader.ts'

export interface TiffScientificLevelBridge {
  readonly level: number
  readonly directory: TiffDirectory
  readonly georeferencing: 'explicit' | 'derived' | 'none'
  readonly geoTiffProfile?: GeoTiffProfile
  readonly warning?: string
}

export interface TiffScientificPageBridge {
  readonly page: number
  readonly levels: readonly TiffScientificLevelBridge[]
}

export interface TiffScientificDatasetBridge {
  readonly datasetId: string
  readonly pages: readonly TiffScientificPageBridge[]
}

export interface TiffScientificDocumentBridge {
  readonly document: TiffDocument
  readonly source: ImageSource
  readonly encodedSource: TiffEncodedCacheSource
  readonly datasets: readonly TiffScientificDatasetBridge[]
}

const bridges = new WeakMap<ScientificDocument, TiffScientificDocumentBridge>()

export const setTiffScientificDocumentBridge = (
  document: ScientificDocument,
  bridge: TiffScientificDocumentBridge,
): void => {
  bridges.set(document, bridge)
}

export const getTiffScientificDocumentBridge = (
  document: ScientificDocument,
): TiffScientificDocumentBridge | undefined => bridges.get(document)

// For uncalibrated files that the raster reader cannot open, inspection checks every page.
export const pictureFailures = new WeakMap<Error, readonly TiffDirectory[]>()

export function picturePage(page: TiffDirectory, scan = false) {
  const { photometric, samplesPerPixel, bitsPerSample, sampleFormats } = page
  // Retain the scientific scale for byte gray and RGB(A). For indexed,
  // packed and other color models, plain scan DPI need not block display.
  const scaled =
    !scan &&
    bitsPerSample[0] === 8 &&
    ((photometric <= 1 && samplesPerPixel === 1) || photometric === 2) &&
    (page.getTagInfo?.(282) || page.getTagInfo?.(283))
  return (
    !scaled &&
    !page.subIfds.length &&
    bitsPerSample.every((bits) => bits < 16) &&
    sampleFormats.every((format) => format === 1) &&
    ((photometric <= 1 && samplesPerPixel <= 2) ||
      (photometric === 2 && (samplesPerPixel === 3 || samplesPerPixel === 4)) ||
      (photometric === 3 && samplesPerPixel === 1) ||
      (photometric === 5 && samplesPerPixel === 4) ||
      ((photometric === 6 || photometric === 8) && samplesPerPixel === 3)) &&
    ![286, 287, 33550, 33922, 34264, 34735, 34736, 34737, 42112, 42113, 50844].some((tag) =>
      page.getTagInfo?.(tag),
    )
  )
}
