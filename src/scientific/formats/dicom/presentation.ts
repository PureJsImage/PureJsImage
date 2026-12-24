import { ImageError, invalidInput } from '../../../errors.ts'
import type { DisplayWindow } from '../../sample-display.ts'
import { dicomTag } from './constants.ts'
import {
  type DicomElement,
  decodeDicomDecimalStrings,
  decodeDicomText,
  findDicomElement,
} from './elements.ts'
import { type DicomLookupTable, dicomLookupTable } from './lookup-table.ts'

export type DicomVoiLutFunction = 'LINEAR' | 'LINEAR_EXACT' | 'SIGMOID'

export interface DicomStoredValueTransform {
  readonly kind: 'linear'
  readonly slope: number
  readonly intercept: number
  readonly type?: string
}

export interface DicomVoiPreset {
  readonly center: number
  readonly width: number
  readonly explanation?: string
  readonly function: DicomVoiLutFunction
}

/** What a file says about the grays of its values. */
export interface DicomVoi {
  readonly presets?: readonly DicomVoiPreset[]
  readonly table?: DicomLookupTable
  /** A window or a table that nobody can use. */
  readonly damaged?: true
}

const lutTags = { descriptor: dicomTag.lutDescriptor, data: dicomTag.lutData }

const singleDecimal = (bytes: Uint8Array, label: string): number => {
  const values = decodeDicomDecimalStrings(bytes, label)
  if (values.length !== 1 || values[0] === undefined) {
    throw invalidInput(`DICOM ${label} must contain one value`)
  }
  return values[0]
}

const splitDicomStringValues = (bytes: Uint8Array): readonly string[] => {
  const text = decodeDicomText(bytes)
  if (text.length === 0) return Object.freeze([])
  return Object.freeze(text.split('\\'))
}

const parseVoiLutFunction = (bytes: Uint8Array | undefined): DicomVoiLutFunction => {
  if (bytes === undefined) return 'LINEAR'
  const values = splitDicomStringValues(bytes)
  if (values.length !== 1 || values[0] === undefined || values[0].length === 0) {
    throw invalidInput('DICOM VOI LUT Function must contain one value')
  }
  const value = values[0]
  if (value !== 'LINEAR' && value !== 'LINEAR_EXACT' && value !== 'SIGMOID') {
    throw invalidInput(`DICOM VOI LUT Function ${value} is unsupported`)
  }
  return value
}

const requireWindowWidth = (width: number, voiFunction: DicomVoiLutFunction): void => {
  if (voiFunction === 'LINEAR') {
    if (!(width >= 1)) {
      throw invalidInput('DICOM Window Width must be at least 1 for LINEAR')
    }
    return
  }
  if (!(width > 0)) {
    throw invalidInput(`DICOM Window Width must be greater than 0 for ${voiFunction}`)
  }
}

export const parseDicomStoredValueTransform = (
  elements: readonly DicomElement[],
): DicomStoredValueTransform | undefined => {
  const slopeBytes = findDicomElement(elements, dicomTag.rescaleSlope)?.value
  const interceptBytes = findDicomElement(elements, dicomTag.rescaleIntercept)?.value
  const typeBytes = findDicomElement(elements, dicomTag.rescaleType)?.value
  if (slopeBytes === undefined && interceptBytes === undefined) {
    if (typeBytes !== undefined) {
      throw invalidInput('DICOM Rescale Type is present without Rescale Slope and Intercept')
    }
    return undefined
  }
  if (slopeBytes === undefined || interceptBytes === undefined) {
    throw invalidInput('DICOM Rescale Slope and Rescale Intercept must be paired')
  }
  const type = typeBytes === undefined ? undefined : decodeDicomText(typeBytes)
  return Object.freeze({
    kind: 'linear',
    slope: singleDecimal(slopeBytes, 'Rescale Slope'),
    intercept: singleDecimal(interceptBytes, 'Rescale Intercept'),
    ...(type === undefined || type.length === 0 ? {} : { type }),
  })
}

export const parseDicomVoiPresets = (
  elements: readonly DicomElement[],
): readonly DicomVoiPreset[] | undefined => {
  // A file can hold these attributes without a value.
  const bytesOf = (tag: number) => {
    const value = findDicomElement(elements, tag)?.value
    return value?.length ? value : undefined
  }
  const centerBytes = bytesOf(dicomTag.windowCenter)
  const widthBytes = bytesOf(dicomTag.windowWidth)
  const explanationBytes = bytesOf(dicomTag.windowCenterWidthExplanation)
  const functionBytes = bytesOf(dicomTag.voiLutFunction)
  if (centerBytes === undefined && widthBytes === undefined) return undefined
  if (centerBytes === undefined || widthBytes === undefined) {
    throw invalidInput('DICOM Window Center and Window Width must be paired')
  }
  const centers = decodeDicomDecimalStrings(centerBytes, 'Window Center')
  const widths = decodeDicomDecimalStrings(widthBytes, 'Window Width')
  if (centers.length !== widths.length) {
    throw invalidInput('DICOM Window Center and Window Width counts do not match')
  }
  const voiFunction = parseVoiLutFunction(functionBytes)
  const words = explanationBytes && splitDicomStringValues(explanationBytes)
  // Nobody can tell which window a missing explanation belongs to.
  const explanations = words?.length === centers.length ? words : undefined
  const presets: DicomVoiPreset[] = []
  for (let index = 0; index < centers.length; index += 1) {
    const center = centers[index]
    const width = widths[index]
    if (center === undefined || width === undefined) {
      throw invalidInput('DICOM Window Center and Window Width must be paired')
    }
    requireWindowWidth(width, voiFunction)
    const explanation = explanations?.[index]
    presets.push(
      Object.freeze({
        center,
        width,
        ...(explanation === undefined || explanation.length === 0 ? {} : { explanation }),
        function: voiFunction,
      }),
    )
  }
  return Object.freeze(presets)
}

/** The windows and the VOI LUT of a file or of one frame. A damaged one never refuses the file. */
export const parseDicomVoi = (
  elements: readonly DicomElement[],
  signed: boolean,
): DicomVoi | undefined => {
  let presets: readonly DicomVoiPreset[] | undefined
  let damaged = false
  try {
    presets = parseDicomVoiPresets(elements)
  } catch (error) {
    if (!(error instanceof ImageError)) throw error
    damaged = true
  }
  const [item] = findDicomElement(elements, dicomTag.voiLutSequence)?.sequence?.items ?? []
  const table = item && dicomLookupTable(item.elements, lutTags, signed)
  if (item && !table) damaged = true
  if (!presets && !table && !damaged) return
  return {
    ...(presets ? { presets } : {}),
    ...(table ? { table } : {}),
    ...(damaged ? { damaged } : {}),
  }
}

/** The Modality LUT, which gives a value to each stored number. */
export const parseDicomModalityTable = (
  elements: readonly DicomElement[],
  signed: boolean,
): DicomLookupTable | undefined => {
  const [item] = findDicomElement(elements, dicomTag.modalityLutSequence)?.sequence?.items ?? []
  return item && dicomLookupTable(item.elements, lutTags, signed)
}

export const applyDicomModalityTransform = (
  storedValue: number,
  transform: DicomStoredValueTransform,
): number => transform.slope * storedValue + transform.intercept

export const applyDicomVoiWindow = (
  modalityValue: number,
  preset: DicomVoiPreset,
  outputMin = 0,
  outputMax = 255,
): number => {
  const center = preset.center
  const width = preset.width
  if (preset.function === 'LINEAR') {
    requireWindowWidth(width, 'LINEAR')
    const lower = center - 0.5 - (width - 1) / 2
    const upper = center - 0.5 + (width - 1) / 2
    if (modalityValue <= lower) return outputMin
    if (modalityValue > upper) return outputMax
    return (
      ((modalityValue - (center - 0.5)) / (width - 1) + 0.5) * (outputMax - outputMin) + outputMin
    )
  }
  requireWindowWidth(width, preset.function)
  if (preset.function === 'LINEAR_EXACT') {
    const lower = center - width / 2
    const upper = center + width / 2
    if (modalityValue <= lower) return outputMin
    if (modalityValue > upper) return outputMax
    return ((modalityValue - center) / width + 0.5) * (outputMax - outputMin) + outputMin
  }
  return (
    outputMin + (outputMax - outputMin) / (1 + Math.exp((-4 * (modalityValue - center)) / width))
  )
}

export const dicomStoredValueTransformsEqual = (
  left: DicomStoredValueTransform,
  right: DicomStoredValueTransform,
): boolean =>
  left.kind === right.kind &&
  left.slope === right.slope &&
  left.intercept === right.intercept &&
  left.type === right.type

export const dicomVoiPresetsEqual = (
  left: readonly DicomVoiPreset[],
  right: readonly DicomVoiPreset[],
): boolean => {
  if (left.length !== right.length) return false
  for (let index = 0; index < left.length; index += 1) {
    const first = left[index]
    const second = right[index]
    if (
      first === undefined ||
      second === undefined ||
      first.center !== second.center ||
      first.width !== second.width ||
      first.function !== second.function ||
      first.explanation !== second.explanation
    ) {
      return false
    }
  }
  return true
}

const tablesEqual = (left?: DicomLookupTable, right?: DicomLookupTable): boolean =>
  left === right ||
  (left?.first === right?.first &&
    left?.highest === right?.highest &&
    left?.entries.length === right?.entries.length &&
    left?.entries.every((entry, i) => entry === right?.entries[i]) === true)

export const dicomVoiEqual = (left?: DicomVoi, right?: DicomVoi): boolean =>
  left === right ||
  (left?.damaged === right?.damaged &&
    dicomVoiPresetsEqual(left?.presets ?? [], right?.presets ?? []) &&
    tablesEqual(left?.table, right?.table))

/** One for all when they are equal, and all of them otherwise. */
export const commonDicomVoi = (
  all: readonly (DicomVoi | undefined)[],
): readonly (DicomVoi | undefined)[] =>
  all.every((one) => dicomVoiEqual(one, all[0])) ? all.slice(0, 1) : all

/** Steps of a sigmoid window. They lie closer together than 16 bits of gray need. */
const curveSteps = 4096

/** The first window of a file, or its VOI LUT, as the range and the grays of a picture. */
export const dicomDisplayWindow = (
  { presets = [], table }: DicomVoi,
  {
    modality,
    inverted,
    of,
  }: {
    /** The window is about what this table gives, and the picture is made from stored numbers. */
    readonly modality: DicomLookupTable | undefined
    /** MONOCHROME1 shows small values bright. */
    readonly inverted: boolean
    /** `the file` or `this frame`. */
    readonly of: string
  },
): DisplayWindow | undefined => {
  const [preset] = presets
  if (!preset && !table) return
  /** Equal steps from the first to the last value. */
  const curveOf = (steps: number, grayAt: (step: number) => number) => {
    const curve = Uint8Array.from({ length: steps }, (_, i) => Math.round(grayAt(i)))
    // The picture counts from white down when small values are bright.
    return inverted ? curve.reverse().map((gray) => 255 - gray) : curve
  }
  const last = (table?.entries.length ?? 1) - 1
  const grayOf = (value: number) => {
    if (preset) return applyDicomVoiWindow(value, preset)
    const { first = 0, entries, highest = 1 } = table ?? {}
    const entry = entries?.[Math.max(0, Math.min(last, Math.round(value) - first))] ?? 0
    return (Math.min(entry, highest) / highest) * 255
  }
  const text = preset
    ? `This is the ${presets.length > 1 ? `first of ${presets.length} windows` : 'window'} of ${of}, with center ${preset.center} and width ${preset.width}${preset.function === 'SIGMOID' ? ' and a sigmoid curve' : ''}.`
    : `The grays come from the lookup table of ${of}.`
  const whole = ({ first, entries: { length } }: DicomLookupTable) =>
    [first, first + Math.max(1, length - 1)] as const
  if (modality)
    return {
      range: whole(modality),
      curve: curveOf(modality.entries.length, (i) => grayOf(modality.entries[i] ?? 0)),
      text: `${text} This picture uses the values from the value table of the file.`,
    }
  if (!preset)
    return (
      table && {
        range: whole(table),
        curve: curveOf(last + 1, (i) => grayOf(table.first + i)),
        text,
      }
    )
  const { center, width } = preset
  if (preset.function === 'SIGMOID') {
    const reach = 1.6 * width
    const step = (2 * reach) / (curveSteps - 1)
    return {
      range: [center - reach, center + reach],
      curve: curveOf(curveSteps, (i) => grayOf(center - reach + i * step)),
      text,
    }
  }
  const exact = preset.function === 'LINEAR_EXACT'
  const middle = exact ? center : center - 0.5
  const half = (exact ? width : width - 1) / 2
  // A width of 1 puts black and white next to each other.
  return { range: half ? [middle - half, middle + half] : [middle, middle + 0.5], text }
}
