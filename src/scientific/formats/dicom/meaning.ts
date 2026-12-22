import { invalidInput } from '../../../errors.ts'
import type {
  ScientificComponentDescriptor,
  ScientificConversion,
  ScientificDatasetDescriptor,
} from '../../dataset.ts'
import { dicomTag } from './constants.ts'
import {
  collectDicomElements,
  type DicomDataset,
  decodeDicomText,
  decodeDicomUInt16Values,
} from './elements.ts'
import { normalizeStoredSample } from './native-pixel.ts'
import type { DicomPixelDescription } from './pixel-description.ts'
import type { DicomStoredValueTransform } from './presentation.ts'

export interface DicomPixelPadding {
  /** A stored number, before the rescale rule. */
  readonly value: number
  /** Samples from `value` through this number are padding too. */
  readonly limit?: number
}

const values = (dataset: DicomDataset, tag: number, label: string): Uint8Array | undefined => {
  const matches = collectDicomElements(dataset.elements, tag)
  if (matches.length > 1) throw invalidInput(`DICOM ${label} is duplicated`)
  const value = matches[0]?.value
  return value?.length ? value : undefined
}

export const dicomPixelPadding = (
  dataset: DicomDataset,
  pixels: Pick<
    DicomPixelDescription,
    'bitsStored' | 'photometricInterpretation' | 'pixelRepresentation'
  >,
): DicomPixelPadding | undefined => {
  // PS3.3 C.7.5.1.1.2 defines padding for grayscale images only.
  if (pixels.photometricInterpretation === 'PALETTE COLOR') return
  const { bitsStored } = pixels
  const signed = pixels.pixelRepresentation === 'signed'
  const sample = (tag: number, label: string) => {
    const bytes = values(dataset, tag, label)
    if (!bytes) return
    const [bits, ...rest] = decodeDicomUInt16Values(bytes)
    if (bits === undefined || rest.length) throw invalidInput(`DICOM ${label} must hold one value`)
    // Files write -2000 as SS and as US 63536, and 12-bit numbers with or without the sign in the
    // upper bits. The bits are those of a stored sample in all of them.
    const value = normalizeStoredSample(bits, bitsStored, signed)
    return bits < 2 ** bitsStored || (value & 0xffff) === bits ? value : undefined
  }
  const value = sample(dicomTag.pixelPaddingValue, 'Pixel Padding Value')
  const limit = sample(dicomTag.pixelPaddingRangeLimit, 'Pixel Padding Range Limit')
  if (value === undefined) return
  return { value, ...(limit === undefined || limit === value ? {} : { limit }) }
}

export const dicomNoData = (
  padding: DicomPixelPadding | undefined,
): Pick<ScientificDatasetDescriptor, 'noDataValue' | 'noDataRange'> => {
  if (!padding) return {}
  const { value, limit } = padding
  return {
    noDataValue: value,
    ...(limit === undefined
      ? {}
      : { noDataRange: [Math.min(value, limit), Math.max(value, limit)] }),
  }
}

/** Defined terms of Rescale Type (0028,1054) and of Units (0054,1001) in PET that name a unit. */
const unitTerms: ReadonlyMap<string, string> = new Map([
  ['HU', 'HU'],
  // The number is 1000 times the optical density.
  ['OD', 'mOD'],
  ['PCT', '%'],
  ['MGML', 'mg/ml'],
  ['ED', '10^23/ml'],
  ['BQML', 'Bq/ml'],
  ['CNTS', 'counts'],
  ['CPS', 'counts/s'],
  ['PCNT', '%'],
  ['CM2', 'cm²'],
  ['CM2ML', 'cm²/ml'],
  ['MGMINML', 'mg/min/ml'],
  ['UMOLMINML', 'µmol/min/ml'],
  ['MLMING', 'ml/min/g'],
  ['MLG', 'ml/g'],
  ['1CM', '1/cm'],
  ['UMOLML', 'µmol/ml'],
  ['MLMINML', 'ml/min/ml'],
  ['MLML', 'ml/ml'],
  ['GML', 'g/ml'],
])

/** The rule of a transform, with the unit that the file gives to its results. */
export const dicomConversion = (dataset: DicomDataset, sopClassUid: string) => {
  const text = (tag: number, label: string) => {
    const bytes = values(dataset, tag, label)
    return bytes && decodeDicomText(bytes)
  }
  const petUnit = unitTerms.get(text(dicomTag.units, 'Units') ?? '')
  // PS3.3 C.8.2.1 lets a CT image leave out Rescale Type only when the results are HU. It does not
  // promise that for a localizer.
  const hounsfield =
    sopClassUid === '1.2.840.10008.5.1.4.1.1.2' &&
    text(dicomTag.imageType, 'Image Type')?.split('\\')[2]?.trim() !== 'LOCALIZER' &&
    text(dicomTag.multiEnergyCtAcquisition, 'Multi-energy CT Acquisition') !== 'YES'
  return ({ slope, intercept, type }: DicomStoredValueTransform): ScientificConversion => {
    const unit =
      petUnit ?? (type === undefined ? (hounsfield ? 'HU' : undefined) : unitTerms.get(type))
    return { scale: slope, offset: intercept, ...(unit ? { unit } : {}) }
  }
}

type Rule = ScientificConversion | undefined

/** One rule for all frames or slices. When they differ, each one has its own axis entry. */
export const dicomRules = (rules: readonly Rule[]) => {
  const [first] = rules
  const same = (rule: Rule) =>
    rule?.scale === first?.scale && rule?.offset === first?.offset && rule?.unit === first?.unit
  return rules.every(same)
    ? { conversion: first, entries: undefined }
    : {
        conversion: undefined,
        entries: rules.map((conversion) => (conversion ? { conversion } : {})),
      }
}

/** The unit belongs to the samples only when the rule does not change them. */
const ruleOf = (conversion: Rule): Pick<ScientificComponentDescriptor, 'unit' | 'conversion'> => {
  if (!conversion) return {}
  const { scale, offset, unit } = conversion
  return scale !== 1 || offset !== 0 ? { conversion } : unit ? { unit } : {}
}

interface DicomIntensityFacts {
  readonly monochromeInverted: boolean
  readonly modalityLut?: 'not-applied'
}

export const dicomIntensity = (
  conversion: Rule,
  { monochromeInverted, modalityLut }: DicomIntensityFacts,
): ScientificComponentDescriptor => ({
  id: 'intensity',
  name: 'Stored intensity',
  kind: 'intensity',
  // The results of a Modality LUT replace those of a linear rule.
  ...(modalityLut ? { valueTable: modalityLut } : ruleOf(conversion)),
  ...(monochromeInverted ? { whiteIsZero: true as const } : {}),
})
