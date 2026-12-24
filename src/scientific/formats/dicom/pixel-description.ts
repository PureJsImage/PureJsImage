import type { AbortOptions } from '../../../abort.ts'
import { invalidInput, limitExceeded, unsupportedOperation } from '../../../errors.ts'
import type { RasterSampleType } from '../../../raster.ts'
import { rasterSampleBytes } from '../../../raster.ts'
import { type ImageSource, readExactly } from '../../../source.ts'
import { dicomTag } from './constants.ts'
import {
  collectDicomElements,
  type DicomDataset,
  type DicomElement,
  type DicomFragmentLocator,
  decodeDicomIntegerString,
  decodeDicomText,
  decodeDicomUInt16Values,
  requireUniqueDicomElement,
} from './elements.ts'
import {
  dicomEncapsulatedFragmentPolicy,
  indexDicomEncapsulatedFrames,
} from './encapsulated-pixel.ts'
import type { DicomLimits } from './limits.ts'
import type { DicomPixelDataLocator } from './parser.ts'
import type { DicomTransferSyntax } from './transfer-syntax.ts'

const grayInterpretations = ['MONOCHROME1', 'MONOCHROME2', 'PALETTE COLOR'] as const
const colorInterpretations = ['RGB', 'YBR_FULL', 'YBR_FULL_422', 'YBR_RCT', 'YBR_ICT'] as const
export type DicomColorInterpretation = (typeof colorInterpretations)[number]
export type DicomPhotometricInterpretation =
  | (typeof grayInterpretations)[number]
  | DicomColorInterpretation
export type DicomPixelRepresentation = 'unsigned' | 'signed'
export type DicomPixelEncoding =
  | 'native'
  | 'encapsulated-uncompressed'
  | 'rle'
  | 'jpeg-baseline'
  | 'jpeg-lossless-sv1'
  | 'jpeg2000-lossless'
  | 'jpeg2000'
  | 'htj2k-lossless'
  | 'htj2k-lossless-rpcl'
  | 'htj2k'

export interface DicomEncapsulatedFrame {
  readonly fragments: readonly DicomFragmentLocator[]
  readonly encodedBytes: number
  readonly physicalEncodedBytes: number
}

export interface DicomPixelDescription {
  readonly rows: number
  readonly columns: number
  readonly numberOfFrames: number
  readonly samplesPerPixel: 1 | 3
  readonly photometricInterpretation: DicomPhotometricInterpretation
  readonly bitsAllocated: 8 | 16
  readonly bitsStored: number
  readonly highBit: number
  readonly pixelRepresentation: DicomPixelRepresentation
  readonly sampleType: RasterSampleType
  readonly bytesPerSample: 1 | 2
  /**
   * How a native frame holds its samples: one pixel after another, one color plane after another,
   * or pairs of pixels that share their chroma (YBR_FULL_422).
   */
  readonly layout: 'pixels' | 'planes' | 'pairs'
  /** The samples are YBR_FULL and become RGB when rows are read. */
  readonly ybr: boolean
  readonly frameBytes: number
  readonly totalPixelBytes: number
  readonly pixelDataOffset: number
  readonly pixelDataLength: number
  readonly encoding: DicomPixelEncoding
  readonly encapsulatedFrames?: readonly DicomEncapsulatedFrame[]
}

const requiredElement = (
  elements: readonly DicomElement[],
  tag: number,
  label: string,
): DicomElement => requireUniqueDicomElement(elements, tag, label)

const requiredValue = (
  elements: readonly DicomElement[],
  tag: number,
  label: string,
): Uint8Array => {
  const value = requiredElement(elements, tag, label).value
  if (value === undefined) throw invalidInput(`DICOM ${label} value was not materialized`)
  return value
}

const optionalValue = (
  elements: readonly DicomElement[],
  tag: number,
  label: string,
): Uint8Array | undefined => {
  const matches = elements.filter((element) => element.tag === tag)
  if (matches.length > 1) throw invalidInput(`DICOM ${label} is duplicated`)
  return matches[0]?.value
}

const requiredUInt16 = (elements: readonly DicomElement[], tag: number, label: string): number => {
  const values = decodeDicomUInt16Values(requiredValue(elements, tag, label))
  if (values.length !== 1) throw invalidInput(`DICOM ${label} must contain one value`)
  const value = values[0]
  if (value === undefined) throw invalidInput(`DICOM ${label} is missing`)
  return value
}

const checkedProduct = (values: readonly number[], label: string): number => {
  let result = 1
  for (const value of values) {
    if (!Number.isSafeInteger(value) || value < 1) throw invalidInput(`${label} must be positive`)
    result *= value
    if (!Number.isSafeInteger(result)) throw limitExceeded(`${label} exceeds safe integers`)
  }
  return result
}

const pixelEncoding = (transferSyntax: DicomTransferSyntax): DicomPixelEncoding => {
  if (transferSyntax.kind === 'rle-lossless') return 'rle'
  if (transferSyntax.kind === 'encapsulated-uncompressed-explicit-vr-little-endian') {
    return 'encapsulated-uncompressed'
  }
  if (transferSyntax.kind === 'jpeg-baseline-8bit') return 'jpeg-baseline'
  if (transferSyntax.kind === 'jpeg-lossless-sv1') return 'jpeg-lossless-sv1'
  if (
    transferSyntax.kind === 'implicit-vr-little-endian' ||
    transferSyntax.kind === 'explicit-vr-little-endian'
  )
    return 'native'
  return transferSyntax.kind
}

/** Color that a transfer syntax can hold, from PS3.5 section 8.2. */
const colorsOf: Readonly<Record<DicomPixelEncoding, readonly DicomColorInterpretation[]>> = {
  native: ['RGB', 'YBR_FULL', 'YBR_FULL_422'],
  'encapsulated-uncompressed': ['RGB', 'YBR_FULL', 'YBR_FULL_422'],
  rle: ['RGB', 'YBR_FULL'],
  'jpeg-baseline': ['RGB', 'YBR_FULL', 'YBR_FULL_422'],
  'jpeg-lossless-sv1': ['RGB', 'YBR_FULL'],
  'jpeg2000-lossless': ['RGB', 'YBR_FULL', 'YBR_RCT'],
  jpeg2000: ['RGB', 'YBR_FULL', 'YBR_RCT', 'YBR_ICT'],
  'htj2k-lossless': ['RGB', 'YBR_FULL', 'YBR_RCT'],
  'htj2k-lossless-rpcl': ['RGB', 'YBR_FULL', 'YBR_RCT'],
  htj2k: ['RGB', 'YBR_FULL', 'YBR_RCT', 'YBR_ICT'],
}

/** Where the three samples of a pixel are in an uncompressed frame. */
const layoutOf = (
  { elements }: DicomDataset,
  photometric: DicomPhotometricInterpretation,
  columns: number,
): DicomPixelDescription['layout'] => {
  const planar = requiredUInt16(elements, dicomTag.planarConfiguration, 'Planar Configuration')
  if (planar > 1) throw invalidInput(`DICOM Planar Configuration ${planar} is invalid`)
  if (photometric !== 'YBR_FULL_422') return planar ? 'planes' : 'pixels'
  if (planar || columns % 2)
    throw invalidInput('DICOM YBR_FULL_422 requires Planar Configuration 0 and even Columns')
  return 'pairs'
}

const oneOf = <T extends string>(names: readonly T[], value: string): T | undefined =>
  names.find((name) => name === value)

/** What the photometric interpretation says about the samples of a pixel. */
const interpretationOf = (
  text: string,
  samplesPerPixel: number,
  encoding: DicomPixelEncoding,
): DicomPhotometricInterpretation => {
  if (samplesPerPixel !== 1 && samplesPerPixel !== 3)
    throw unsupportedOperation(`DICOM Samples per Pixel ${samplesPerPixel} is unsupported`)
  const gray = oneOf(grayInterpretations, text)
  const color = oneOf(colorInterpretations, text)
  if (!gray && !color)
    throw unsupportedOperation(`DICOM Photometric Interpretation ${text} is unsupported`)
  const found = samplesPerPixel === 1 ? gray : color
  if (!found)
    throw invalidInput(
      `DICOM Photometric Interpretation ${text} does not fit Samples per Pixel ${samplesPerPixel}`,
    )
  if (color && !colorsOf[encoding].includes(color))
    throw unsupportedOperation(
      `DICOM Photometric Interpretation ${text} is unsupported in this transfer syntax`,
    )
  return found
}

export const describeDicomPixels = async (
  source: ImageSource,
  dataset: DicomDataset,
  pixelData: DicomPixelDataLocator | undefined,
  transferSyntax: DicomTransferSyntax,
  limits: Readonly<DicomLimits>,
  options: Readonly<AbortOptions> = {},
): Promise<DicomPixelDescription> => {
  if (pixelData === undefined) throw invalidInput('DICOM Pixel Data is missing')
  requireUniqueDicomElement(dataset.elements, dicomTag.pixelData, 'Pixel Data')
  const encoding = pixelEncoding(transferSyntax)
  if (encoding === 'native') {
    if (pixelData.encapsulated || pixelData.valueLength === undefined) {
      throw invalidInput('DICOM native transfer syntax cannot use encapsulated Pixel Data')
    }
  } else {
    if (!pixelData.encapsulated || pixelData.valueLength !== undefined) {
      throw invalidInput('DICOM encapsulated Pixel Data must have undefined length')
    }
    if (pixelData.fragments === undefined) {
      throw invalidInput('DICOM encapsulated transfer syntax requires encapsulated Pixel Data')
    }
  }
  const extendedOffsetTables = collectDicomElements(dataset.elements, dicomTag.extendedOffsetTable)
  const extendedOffsetTableLengths = collectDicomElements(
    dataset.elements,
    dicomTag.extendedOffsetTableLengths,
  )
  if (
    encoding === 'native' &&
    (extendedOffsetTables.length > 0 || extendedOffsetTableLengths.length > 0)
  ) {
    throw invalidInput('DICOM native transfer syntax cannot include an Extended Offset Table')
  }
  const samplesPerPixel = requiredUInt16(
    dataset.elements,
    dicomTag.samplesPerPixel,
    'Samples per Pixel',
  )
  const photometric = interpretationOf(
    decodeDicomText(
      requiredValue(
        dataset.elements,
        dicomTag.photometricInterpretation,
        'Photometric Interpretation',
      ),
    ),
    samplesPerPixel,
    encoding,
  )
  const color = samplesPerPixel === 3
  const rows = requiredUInt16(dataset.elements, dicomTag.rows, 'Rows')
  const columns = requiredUInt16(dataset.elements, dicomTag.columns, 'Columns')
  if (rows > limits.maxRows) {
    throw limitExceeded(`DICOM Rows ${rows} exceeds maxRows ${limits.maxRows}`)
  }
  if (columns > limits.maxColumns) {
    throw limitExceeded(`DICOM Columns ${columns} exceeds maxColumns ${limits.maxColumns}`)
  }
  const allocated = requiredUInt16(dataset.elements, dicomTag.bitsAllocated, 'Bits Allocated')
  if (allocated !== 8 && allocated !== 16) {
    throw unsupportedOperation(`DICOM Bits Allocated ${allocated} is unsupported`)
  }
  const bitsAllocated: 8 | 16 = allocated
  if (encoding === 'native') {
    const vr = pixelData.vr
    if (vr === undefined) {
      if (transferSyntax.explicitVr) {
        throw invalidInput('DICOM explicit VR Pixel Data is missing a VR')
      }
    } else if (bitsAllocated > 8) {
      if (vr !== 'OW') {
        throw invalidInput(
          'DICOM native Pixel Data with Bits Allocated greater than 8 must use VR OW',
        )
      }
    } else if (vr !== 'OB' && vr !== 'OW') {
      throw invalidInput('DICOM native 8-bit Pixel Data must use VR OB or OW')
    }
  } else if (pixelData.vr !== 'OB' && pixelData.vr !== 'OW') {
    // PS3.5 A.4 asks for OB. Some archives write OW for 16-bit samples, and the fragments are the same.
    throw invalidInput('DICOM encapsulated Pixel Data must use VR OB or OW')
  }
  const bitsStored = requiredUInt16(dataset.elements, dicomTag.bitsStored, 'Bits Stored')
  if (bitsStored < 1 || bitsStored > bitsAllocated) {
    throw invalidInput(
      `DICOM Bits Stored ${bitsStored} is invalid for Bits Allocated ${bitsAllocated}`,
    )
  }
  const highBit = requiredUInt16(dataset.elements, dicomTag.highBit, 'High Bit')
  if (highBit !== bitsStored - 1) {
    throw unsupportedOperation(
      `DICOM High Bit ${highBit} is unsupported; High Bit must equal Bits Stored - 1`,
    )
  }
  const representationCode = requiredUInt16(
    dataset.elements,
    dicomTag.pixelRepresentation,
    'Pixel Representation',
  )
  if (representationCode !== 0 && representationCode !== 1) {
    throw invalidInput(`DICOM Pixel Representation ${representationCode} is invalid`)
  }
  const ybr = photometric === 'YBR_FULL' || photometric === 'YBR_FULL_422'
  if (color && representationCode !== 0)
    throw unsupportedOperation('DICOM signed color samples are unsupported')
  if (ybr && (bitsAllocated !== 8 || bitsStored !== 8))
    throw unsupportedOperation(`DICOM ${photometric} requires 8-bit stored samples`)
  if (encoding === 'jpeg-baseline') {
    if (bitsAllocated !== 8 || bitsStored !== 8) {
      throw unsupportedOperation('DICOM JPEG Baseline requires 8-bit stored samples')
    }
    if (representationCode !== 0) {
      throw unsupportedOperation('DICOM JPEG Baseline signed samples are unsupported')
    }
  }
  const frameBytesField = optionalValue(
    dataset.elements,
    dicomTag.numberOfFrames,
    'Number of Frames',
  )
  const numberOfFrames =
    frameBytesField === undefined
      ? 1
      : decodeDicomIntegerString(frameBytesField, 'Number of Frames')
  if (!Number.isSafeInteger(numberOfFrames) || numberOfFrames < 1) {
    throw invalidInput('DICOM Number of Frames is invalid')
  }
  if (photometric === 'PALETTE COLOR') {
    if (representationCode !== 0)
      throw unsupportedOperation('DICOM palette indices must be unsigned')
    if (encoding === 'jpeg-baseline' || encoding === 'jpeg2000' || encoding === 'htj2k')
      throw unsupportedOperation('DICOM palette indices cannot use a lossy transfer syntax')
  }
  if (numberOfFrames > limits.maxFrames) {
    throw limitExceeded(
      `DICOM Number of Frames ${numberOfFrames} exceeds maxFrames ${limits.maxFrames}`,
    )
  }
  const uncompressed = encoding === 'native' || encoding === 'encapsulated-uncompressed'
  const layout = color && uncompressed ? layoutOf(dataset, photometric, columns) : 'pixels'
  const signed = representationCode === 1
  const sampleType: RasterSampleType =
    bitsAllocated === 8 ? (signed ? 'int8' : 'uint8') : signed ? 'int16' : 'uint16'
  const bytesPerSample: 1 | 2 = bitsAllocated === 8 ? 1 : 2
  if (rasterSampleBytes(sampleType) !== bytesPerSample) {
    throw invalidInput('DICOM sample type does not match Bits Allocated')
  }
  const decodedBytes = checkedProduct(
    [rows, columns, samplesPerPixel, bytesPerSample],
    'DICOM frame bytes',
  )
  if (decodedBytes > limits.maxDecodedFrameBytes) {
    throw limitExceeded(
      `DICOM frame is ${decodedBytes} bytes; maxDecodedFrameBytes is ${limits.maxDecodedFrameBytes}`,
    )
  }
  const frameBytes = layout === 'pairs' ? rows * columns * 2 : decodedBytes
  const totalPixelBytes = checkedProduct([frameBytes, numberOfFrames], 'DICOM pixel bytes')
  const described = {
    rows,
    columns,
    numberOfFrames,
    samplesPerPixel: color ? (3 as const) : (1 as const),
    photometricInterpretation: photometric,
    bitsAllocated,
    bitsStored,
    highBit,
    pixelRepresentation: signed ? ('signed' as const) : ('unsigned' as const),
    sampleType,
    bytesPerSample,
    layout,
    ybr,
    frameBytes,
    totalPixelBytes,
    pixelDataOffset: pixelData.valueOffset,
    encoding,
  }
  if (encoding === 'native') {
    const available = pixelData.valueLength
    if (available === undefined) throw invalidInput('DICOM native Pixel Data length is missing')
    if (available < totalPixelBytes) {
      throw invalidInput(
        `DICOM Pixel Data is ${available} bytes; ${totalPixelBytes} bytes are required`,
      )
    }
    if (available > totalPixelBytes) {
      if (!(available === totalPixelBytes + 1 && (totalPixelBytes & 1) === 1)) {
        throw invalidInput(
          `DICOM Pixel Data has ${available - totalPixelBytes} trailing bytes inside the native frame calculation`,
        )
      }
      const pad = await readExactly(
        source,
        pixelData.valueOffset + totalPixelBytes,
        1,
        options.signal === undefined ? {} : { signal: options.signal },
      )
      if (pad[0] !== 0) {
        throw invalidInput('DICOM native Pixel Data padding byte must be zero')
      }
    }
    return Object.freeze({ ...described, pixelDataLength: available })
  }
  const encapsulatedFrames = await indexDicomEncapsulatedFrames(
    source,
    dataset,
    pixelData,
    numberOfFrames,
    limits,
    dicomEncapsulatedFragmentPolicy(encoding),
    options.signal,
  )
  return Object.freeze({ ...described, pixelDataLength: 0, encapsulatedFrames })
}
