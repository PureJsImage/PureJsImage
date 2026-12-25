import type { dicomReader } from 'purejsimage/scientific/readers/dicom'

type Metadata = Awaited<ReturnType<typeof dicomReader.open>>['metadata']

export interface DicomWindow {
  readonly center: number
  readonly width: number
  /** Such as `BONE`, when the file gives a name. */
  readonly explanation?: string
  /** Default `LINEAR`. */
  readonly function?: 'LINEAR' | 'LINEAR_EXACT' | 'SIGMOID'
}

/** Technical tags of the file. A tag that the file does not have is missing. */
export interface DicomTags {
  /** Such as `CT`, `MR`, `US` or `DX`. */
  readonly Modality?: string
  readonly SOPClassUID?: string
  readonly TransferSyntaxUID?: string
  readonly Rows?: number
  readonly Columns?: number
  readonly NumberOfFrames?: number
  readonly PhotometricInterpretation?: string
  readonly SamplesPerPixel?: number
  readonly BitsAllocated?: number
  readonly BitsStored?: number
  readonly RescaleSlope?: number
  readonly RescaleIntercept?: number
  readonly RescaleType?: string
  /** Millimeters between rows, then between columns. */
  readonly PixelSpacing?: readonly number[]
  readonly ImagePositionPatient?: readonly number[]
  readonly ImageOrientationPatient?: readonly number[]
}

const isObject = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
const text = (value: unknown) => (typeof value === 'string' ? value : undefined)
const number = (value: unknown) => (typeof value === 'number' ? value : undefined)
const numbers = (value: unknown) =>
  Array.isArray(value) && value.every((item) => typeof item === 'number') ? value : undefined

/** Only the named tags pass, so that a new field of the library cannot show who the patient is. */
export function tagsOf(metadata: Metadata): DicomTags {
  const { storedValueTransform, pixelSpacingMm } = metadata
  const rescale = isObject(storedValueTransform) ? storedValueTransform : {}
  const row = isObject(pixelSpacingMm) ? number(pixelSpacingMm.row) : undefined
  const column = isObject(pixelSpacingMm) ? number(pixelSpacingMm.column) : undefined
  const tags = {
    Modality: text(metadata.modality),
    SOPClassUID: text(metadata.sopClassUid),
    TransferSyntaxUID: text(metadata.transferSyntaxUid),
    Rows: number(metadata.rows),
    Columns: number(metadata.columns),
    NumberOfFrames: number(metadata.numberOfFrames),
    PhotometricInterpretation: text(metadata.photometricInterpretation),
    SamplesPerPixel: number(metadata.samplesPerPixel),
    BitsAllocated: number(metadata.bitsAllocated),
    BitsStored: number(metadata.bitsStored),
    RescaleSlope: number(rescale.slope),
    RescaleIntercept: number(rescale.intercept),
    RescaleType: text(rescale.type),
    PixelSpacing: row === undefined || column === undefined ? undefined : [row, column],
    ImagePositionPatient: numbers(metadata.imagePositionPatient),
    ImageOrientationPatient: numbers(metadata.imageOrientationPatient),
  }
  return Object.fromEntries(Object.entries(tags).filter(([, value]) => value !== undefined))
}

/** The windows for all frames, and the first one of a single frame. */
export function windowsOf({ voiPresets, voiPresetsByFrame }: Metadata) {
  const windows = windowsIn(voiPresets)
  const firstOf = (frame: number) =>
    (Array.isArray(voiPresetsByFrame) ? windowsIn(voiPresetsByFrame[frame]) : windows)[0]
  return { windows, firstOf }
}

function windowsIn(presets: unknown): readonly DicomWindow[] {
  if (!Array.isArray(presets)) return []
  return presets.flatMap((preset: unknown) => {
    if (!isObject(preset)) return []
    const center = number(preset.center)
    const width = number(preset.width)
    if (center === undefined || width === undefined) return []
    const explanation = text(preset.explanation)
    const shape = (['LINEAR', 'LINEAR_EXACT', 'SIGMOID'] as const).find(
      (name) => name === preset.function,
    )
    return [
      {
        center,
        width,
        ...(explanation ? { explanation } : {}),
        ...(shape ? { function: shape } : {}),
      },
    ]
  })
}
