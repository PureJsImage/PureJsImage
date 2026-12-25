import { invalidInput } from '../../../errors.ts'
import { dicomTag } from './constants.ts'
import {
  collectDicomElements,
  type DicomDataset,
  type DicomElement,
  decodeDicomText,
  requireUniqueDicomElement,
} from './elements.ts'
import type { DicomFileMetaInformation } from './file-meta.ts'
import {
  type DicomFunctionalGroupValues,
  type DicomImageOrientationPatient,
  type DicomImagePositionPatient,
  type DicomPixelSpacingMm,
  dicomNumberTupleEqual,
  dicomPixelSpacingEqual,
  parseDicomImageOrientationPatient,
  parseDicomImagePositionPatient,
  parseDicomPerFrameFunctionalGroups,
  parseDicomPixelSpacing,
  parseDicomSharedFunctionalGroup,
  resolveDicomHomogeneousValue,
  validateDicomPixelSpacing,
} from './functional-groups.ts'
import { dicomPixelPadding } from './meaning.ts'
import type { DicomPixelDescription } from './pixel-description.ts'
import {
  commonDicomVoi,
  type DicomStoredValueTransform,
  type DicomVoiPreset,
  dicomStoredValueTransformsEqual,
  parseDicomModalityTable,
  parseDicomStoredValueTransform,
  parseDicomVoi,
} from './presentation.ts'
import { decodeDicomUid } from './transfer-syntax.ts'

export interface DicomTechnicalMetadata {
  readonly sopClassUid: string
  readonly sopInstanceUid?: string
  readonly transferSyntaxUid: string
  readonly modality?: string
  readonly rows: number
  readonly columns: number
  readonly numberOfFrames: number
  readonly samplesPerPixel: number
  readonly photometricInterpretation: string
  readonly bitsAllocated: number
  readonly bitsStored: number
  readonly highBit: number
  readonly pixelRepresentation: 'unsigned' | 'signed'
  readonly pixelSpacingMm?: DicomPixelSpacingMm
  readonly storedValueTransform?: DicomStoredValueTransform
  /** Frames, or the file and its functional groups, state different transforms. */
  readonly storedValueTransformConflict?: 'inhomogeneous'
  readonly voiPresets?: readonly DicomVoiPreset[]
  readonly voiPresetConflict?: 'inhomogeneous'
  /** The windows of every frame, when they differ. */
  readonly voiPresetsByFrame?: readonly (readonly DicomVoiPreset[])[]
  /**
   * What pictures take their colors or grays from. `window` is a window or a lookup table of the
   * file, and `values` a range that is measured. Version 0.30.0 has no such field, because it used
   * neither windows nor color tables.
   */
  readonly shownWith?: 'colors' | 'color-table' | 'window' | 'values'
  readonly monochromeInverted: boolean
  readonly imagePositionPatient?: DicomImagePositionPatient
  readonly imageOrientationPatient?: DicomImageOrientationPatient
  readonly frameOfReferenceUid?: string
}

export type {
  DicomImageOrientationPatient,
  DicomImagePositionPatient,
  DicomPixelSpacingMm,
} from './functional-groups.ts'
export type {
  DicomStoredValueTransform,
  DicomVoiLutFunction,
  DicomVoiPreset,
} from './presentation.ts'

const optionalText = (dataset: DicomDataset, tag: number, label: string): string | undefined => {
  const matches = collectDicomElements(dataset.elements, tag)
  if (matches.length > 1) throw invalidInput(`DICOM ${label} is duplicated`)
  const value = matches[0]?.value
  return value === undefined ? undefined : decodeDicomText(value)
}

const optionalUid = (dataset: DicomDataset, tag: number, label: string): string | undefined => {
  const matches = collectDicomElements(dataset.elements, tag)
  if (matches.length > 1) throw invalidInput(`DICOM ${label} is duplicated`)
  const value = matches[0]?.value
  return value === undefined ? undefined : decodeDicomUid(value, label)
}

const requiredDatasetUid = (dataset: DicomDataset, tag: number, label: string): string => {
  const element = requireUniqueDicomElement(dataset.elements, tag, label)
  if (element.value === undefined) throw invalidInput(`DICOM ${label} value was not materialized`)
  return decodeDicomUid(element.value, label)
}

const datasetContainsTag = (elements: readonly DicomElement[], tag: number): boolean => {
  for (const element of elements) {
    if (element.tag === tag) return true
    if (element.sequence !== undefined) {
      for (const item of element.sequence.items) {
        if (datasetContainsTag(item.elements, tag)) return true
      }
    }
  }
  return false
}

const resolvedValue = <T>(
  resolution: ReturnType<typeof resolveDicomHomogeneousValue<T>>,
): T | undefined => (resolution.status === 'value' ? resolution.value : undefined)

export const dicomIdentity = (fileMeta: DicomFileMetaInformation, dataset: DicomDataset) => {
  const sopClassUid = requiredDatasetUid(dataset, dicomTag.sopClassUid, 'SOP Class UID')
  const sopInstanceUid = requiredDatasetUid(dataset, dicomTag.sopInstanceUid, 'SOP Instance UID')
  if (
    fileMeta.mediaStorageSopClassUid !== undefined &&
    fileMeta.mediaStorageSopClassUid !== sopClassUid
  ) {
    throw invalidInput('DICOM Media Storage SOP Class UID does not match SOP Class UID')
  }
  if (
    fileMeta.mediaStorageSopInstanceUid !== undefined &&
    fileMeta.mediaStorageSopInstanceUid !== sopInstanceUid
  ) {
    throw invalidInput('DICOM Media Storage SOP Instance UID does not match SOP Instance UID')
  }
  return { sopClassUid, sopInstanceUid }
}

/**
 * Whether a value can be below 0 after the rescale. The first value of a VOI LUT has a sign then,
 * whatever the stored numbers have (PS3.3 C.11.2.1.1).
 */
const valuesBelowZero = (
  { bitsStored, pixelRepresentation }: DicomPixelDescription,
  { slope, intercept }: Pick<DicomStoredValueTransform, 'slope' | 'intercept'> = {
    slope: 1,
    intercept: 0,
  },
): boolean => {
  const smallest = pixelRepresentation === 'signed' ? -(2 ** (bitsStored - 1)) : 0
  const largest = smallest + 2 ** bitsStored - 1
  return Math.min(slope * smallest, slope * largest) + intercept < 0
}

export const createDicomTechnicalMetadata = (
  fileMeta: DicomFileMetaInformation,
  dataset: DicomDataset,
  pixels: DicomPixelDescription,
) => {
  const { sopClassUid, sopInstanceUid } = dicomIdentity(fileMeta, dataset)
  const modality = optionalText(dataset, dicomTag.modality, 'Modality')
  const frameOfReferenceUid = optionalUid(
    dataset,
    dicomTag.frameOfReferenceUid,
    'Frame of Reference UID',
  )
  const pixelPadding = dicomPixelPadding(dataset, pixels)
  const shared = parseDicomSharedFunctionalGroup(dataset)
  const perFrame = parseDicomPerFrameFunctionalGroups(dataset, pixels.numberOfFrames)
  const top = parseDicomStoredValueTransform(dataset.elements)
  const storedValueTransform = resolveDicomHomogeneousValue(
    top,
    shared?.storedValueTransform,
    perFrame.map((group) => group.storedValueTransform),
    dicomStoredValueTransformsEqual,
  )
  const modalityLut =
    collectDicomElements(dataset.elements, dicomTag.modalityLutSequence).length > 0
  // PS3.3 C.7.6.16: a frame overrides the shared group, which overrides the top level.
  const common = shared?.storedValueTransform ?? top
  const read = (elements: readonly DicomElement[] | undefined, signed: boolean) =>
    elements && parseDicomVoi(elements, signed)
  /** What all frames share, for values that are never below 0 and for others. */
  const voiOfAll = [false, true].map(
    (signed) => read(shared?.voiElements, signed) ?? read(dataset.elements, signed),
  )
  const voiOf = (group: DicomFunctionalGroupValues) => {
    // A Modality LUT gives no value below 0.
    const signed = !modalityLut && valuesBelowZero(pixels, group.storedValueTransform ?? common)
    return read(group.voiElements, signed) ?? voiOfAll[Number(signed)]
  }
  const voi = perFrame.length ? commonDicomVoi(perFrame.map(voiOf)) : [voiOf({})]
  const pixelSpacingTopLevel = parseDicomPixelSpacing(dataset.elements)
  const pixelSpacingShared = shared?.pixelSpacingMm
  const pixelSpacingPerFrame = perFrame.map((group) => group.pixelSpacingMm)
  if (pixelSpacingTopLevel !== undefined) {
    validateDicomPixelSpacing(pixelSpacingTopLevel, pixels.rows, pixels.columns)
  }
  if (pixelSpacingShared !== undefined) {
    validateDicomPixelSpacing(pixelSpacingShared, pixels.rows, pixels.columns)
  }
  for (const spacing of pixelSpacingPerFrame) {
    if (spacing !== undefined) validateDicomPixelSpacing(spacing, pixels.rows, pixels.columns)
  }
  const pixelSpacingMm = resolveDicomHomogeneousValue(
    pixelSpacingTopLevel,
    pixelSpacingShared,
    pixelSpacingPerFrame,
    dicomPixelSpacingEqual,
  )
  const imagePositionPatient = resolveDicomHomogeneousValue(
    parseDicomImagePositionPatient(dataset.elements),
    shared?.imagePositionPatient,
    perFrame.map((group) => group.imagePositionPatient),
    dicomNumberTupleEqual,
  )
  const imageOrientationPatient = resolveDicomHomogeneousValue(
    parseDicomImageOrientationPatient(dataset.elements),
    shared?.imageOrientationPatient,
    perFrame.map((group) => group.imageOrientationPatient),
    dicomNumberTupleEqual,
  )
  const spacing = resolvedValue(pixelSpacingMm)
  const position = resolvedValue(imagePositionPatient)
  const orientation = resolvedValue(imageOrientationPatient)
  const transform = resolvedValue(storedValueTransform)
  const presets = voi.length === 1 ? voi[0]?.presets : undefined
  const technical: DicomTechnicalMetadata = Object.freeze({
    sopClassUid,
    ...(sopInstanceUid === undefined ? {} : { sopInstanceUid }),
    transferSyntaxUid: fileMeta.transferSyntaxUid,
    ...(modality === undefined ? {} : { modality }),
    rows: pixels.rows,
    columns: pixels.columns,
    numberOfFrames: pixels.numberOfFrames,
    samplesPerPixel: pixels.samplesPerPixel,
    photometricInterpretation: pixels.photometricInterpretation,
    bitsAllocated: pixels.bitsAllocated,
    bitsStored: pixels.bitsStored,
    highBit: pixels.highBit,
    pixelRepresentation: pixels.pixelRepresentation,
    ...(spacing === undefined ? {} : { pixelSpacingMm: spacing }),
    ...(transform === undefined ? {} : { storedValueTransform: transform }),
    ...(storedValueTransform.status === 'conflict'
      ? { storedValueTransformConflict: 'inhomogeneous' as const }
      : {}),
    ...(presets === undefined ? {} : { voiPresets: presets }),
    ...(voi.length > 1 && voi.some((one) => one?.presets)
      ? {
          voiPresetConflict: 'inhomogeneous' as const,
          voiPresetsByFrame: voi.map((one) => one?.presets ?? []),
        }
      : {}),
    monochromeInverted: pixels.photometricInterpretation === 'MONOCHROME1',
    ...(position === undefined ? {} : { imagePositionPatient: position }),
    ...(orientation === undefined ? {} : { imageOrientationPatient: orientation }),
    ...(frameOfReferenceUid === undefined ? {} : { frameOfReferenceUid }),
  })
  const valueTable =
    modalityLut || datasetContainsTag(dataset.elements, dicomTag.realWorldValueMappingSequence)
  const transforms =
    storedValueTransform.status === 'conflict' && perFrame.length
      ? perFrame.map((group) => group.storedValueTransform ?? common)
      : [common ?? transform]
  const modalityTable = parseDicomModalityTable(
    dataset.elements,
    pixels.pixelRepresentation === 'signed',
  )
  return { technical, pixelPadding, modalityLut, modalityTable, valueTable, transforms, voi }
}
