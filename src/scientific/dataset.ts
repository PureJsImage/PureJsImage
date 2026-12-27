import type { AbortOptions } from '../abort.ts'
import { invalidInput } from '../errors.ts'
import type { RasterBlock, RasterFormat, RasterSampleType } from '../raster.ts'
import { plainUnit } from '../units.ts'
import {
  arrayValue,
  finiteNumber,
  isUnknownArray,
  onlyKeys,
  positiveInteger,
  recordValue,
  requiredString,
  type UnknownRecord,
} from './input-values.ts'
import { derivedSpatialReference } from './spatial-reference.ts'

export {
  arrayValue,
  finiteNumber,
  onlyKeys,
  positiveInteger,
  recordValue,
  requiredString,
} from './input-values.ts'

export type ScientificAxisKind =
  | 'space'
  | 'time'
  | 'channel'
  | 'spectral'
  | 'reciprocal-space'
  | 'angle'
  | 'index'
  | 'other'

export type ScientificAxisCoordinates =
  | { readonly type: 'index' }
  | { readonly type: 'linear'; readonly origin: number; readonly step: number }
  | { readonly type: 'lookup'; readonly values: readonly number[] }
  | { readonly type: 'labels'; readonly values: readonly string[] }

export type ScientificCalibrationEvidenceKind =
  | 'embedded'
  | 'sidecar'
  | 'derived'
  | 'format-default'

/** Machine-readable provenance for one axis's normalized coordinates and unit. */
export interface ScientificCalibrationEvidence {
  readonly kind: ScientificCalibrationEvidenceKind
  readonly resourceId: string
  readonly locator: string
  readonly formula?: string
  readonly note?: string
}

/** One or more contributors to an axis's normalized calibration interpretation. */
export type ScientificCalibrationEvidenceSet =
  | ScientificCalibrationEvidence
  | readonly ScientificCalibrationEvidence[]

/** Optional metadata for one independently selectable coordinate on an axis. */
export interface ScientificAxisEntryDescriptor {
  readonly id?: string
  readonly name?: string
  readonly unit?: string
  /** The rule of the samples at this index. It replaces the rule of the component. */
  readonly conversion?: ScientificConversion
  readonly color?: number
  readonly spectral?: {
    readonly center: number
    readonly unit?: string
    readonly fwhm?: number
  }
}

export interface ScientificAxisDescriptor {
  readonly id: string
  readonly name?: string
  readonly kind: ScientificAxisKind
  readonly length: number
  readonly unit?: string
  readonly coordinates: ScientificAxisCoordinates
  /**
   * Where larger coordinates lie. Latitude and northing axes of a map state `north`. The y axis of
   * a microscope scan states `up`, towards the top of the picture.
   */
  readonly direction?: 'north' | 'east' | 'up'
  readonly calibration?: ScientificCalibrationEvidenceSet
  readonly entries?: readonly ScientificAxisEntryDescriptor[]
}

export type ScientificComponentKind =
  | 'scalar'
  | 'intensity'
  | 'red'
  | 'green'
  | 'blue'
  | 'alpha'
  | 'vector'
  | 'other'

/** Samples can be stored counts. The value is `sample * scale + offset`, in this unit. */
export interface ScientificConversion {
  readonly scale: number
  readonly offset: number
  readonly unit?: string
}

/** One sample component stored at every selected dataset coordinate. */
export interface ScientificComponentDescriptor {
  readonly id: string
  readonly name?: string
  readonly kind: ScientificComponentKind
  /** Unit of the samples as they are read. */
  readonly unit?: string
  /** Set when the samples are not yet the values that the file describes. */
  readonly conversion?: ScientificConversion
  /** The file has a table for the values of its samples. The reader does not apply it. */
  readonly valueTable?: 'not-applied'
  readonly color?: number
  /** The file says that 0 is white, so a picture shows larger samples darker. */
  readonly whiteIsZero?: true
  /** The file multiplied each color by this opacity. */
  readonly associatedAlpha?: true
}

export interface ScientificResolutionAxisLength {
  readonly axisId: string
  readonly length: number
}

/** Level coordinates inherit the base axis calibration unless replaced or reset to indices. */
export interface ScientificResolutionAxisCoordinates {
  readonly axisId: string
  readonly coordinates: ScientificAxisCoordinates
  readonly unit?: string
  readonly calibration?: ScientificCalibrationEvidenceSet
}

/** Six-parameter two-dimensional affine: x' = a*x + b*y + c, y' = d*x + e*y + f. */
export type ScientificAffineTransform = readonly [
  a: number,
  b: number,
  c: number,
  d: number,
  e: number,
  f: number,
]

export interface ScientificCoordinateReferenceSystem {
  readonly kind: 'projected' | 'geographic' | 'unknown'
  readonly authority?: string
  readonly code?: number | string
  readonly name?: string
}

export interface ScientificSpatialBounds {
  readonly minX: number
  readonly minY: number
  readonly maxX: number
  readonly maxY: number
}

export type ScientificNoData =
  | { readonly kind: 'scalar'; readonly value: number | string }
  | { readonly kind: 'components'; readonly values: readonly (number | string)[] }

/** Portable georeferencing for one raster geometry; reads continue to use raster pixel indices. */
export interface ScientificSpatialReference {
  readonly crs: ScientificCoordinateReferenceSystem
  readonly pixelInterpretation: 'pixel-is-area' | 'pixel-is-point' | 'unspecified'
  readonly pixelToModel?: ScientificAffineTransform
  readonly modelToPixel?: ScientificAffineTransform
  readonly bounds?: ScientificSpatialBounds
  readonly noData?: ScientificNoData
  readonly metadata?: ScientificMetadataObject
}

/** Explicit axis lengths and optional calibrated coordinates at one resolution level. */
export interface ScientificResolutionLevel {
  readonly level: number
  readonly axisLengths: readonly ScientificResolutionAxisLength[]
  readonly axisCoordinates?: readonly ScientificResolutionAxisCoordinates[]
  readonly spatialReference?: ScientificSpatialReference
}

export type ScientificMetadataValue =
  | null
  | boolean
  | number
  | string
  | readonly ScientificMetadataValue[]
  | ScientificMetadataObject

export interface ScientificMetadataObject {
  readonly [key: string]: ScientificMetadataValue
}

export type ScientificPlaneReadCapability =
  | { readonly kind: 'none' }
  | { readonly kind: 'any-axis-pair' }
  | {
      readonly kind: 'ordered-axis-pairs'
      readonly pairs: readonly (readonly [horizontal: string, vertical: string])[]
    }

export type ScientificSeriesReadCapability =
  | { readonly kind: 'any-axis' }
  | { readonly kind: 'axes'; readonly axes: readonly string[] }

export interface ScientificDatasetCapabilities {
  readonly regionReads: boolean
  readonly resolutionLevels: boolean
  readonly planeReads: ScientificPlaneReadCapability
  readonly seriesReads?: ScientificSeriesReadCapability
}

// Decimal strings keep unsigned 64-bit limits exact in JSON.
export type ScientificValidRange =
  | readonly [minimum: number, maximum: number]
  | readonly [minimum: string, maximum: string]

/** Portable, JSON-safe description of labeled-axis scientific data. */
export interface ScientificDatasetDescriptor {
  readonly schemaVersion: 1
  readonly axes: readonly ScientificAxisDescriptor[]
  readonly sampleType: RasterSampleType
  readonly components: readonly ScientificComponentDescriptor[]
  readonly levels?: readonly ScientificResolutionLevel[]
  /** A stored sample equal to this value is missing. */
  readonly noDataValue?: number
  /** A stored sample inside this range, including either end, is missing. */
  readonly noDataRange?: readonly [low: number, high: number]
  /** Further missing samples. Decimal strings keep 64-bit integer markers exact. */
  readonly otherNoDataValues?: readonly (number | string)[]
  /** A stored sample below the minimum or above the maximum is missing. */
  readonly validRange?: ScientificValidRange
  readonly spatialReference?: ScientificSpatialReference
  readonly metadata?: ScientificMetadataObject
  readonly capabilities: ScientificDatasetCapabilities
}

/** A validated descriptor with an explicit level zero. */
export interface NormalizedScientificDatasetDescriptor
  extends Omit<ScientificDatasetDescriptor, 'levels'> {
  readonly levels: readonly ScientificResolutionLevel[]
}

export interface ScientificAxisIndex {
  readonly axisId: string
  readonly index: number
}

export interface ScientificPlaneReadRequest extends AbortOptions {
  /** Horizontal then vertical display axis. */
  readonly displayAxes: readonly [horizontal: string, vertical: string]
  readonly fixedIndices: readonly ScientificAxisIndex[]
  readonly resolutionLevel?: number
  readonly x?: number
  readonly y?: number
  readonly width?: number
  readonly height?: number
}

export interface NormalizedScientificPlaneReadRequest extends ScientificPlaneReadRequest {
  readonly fixedIndices: readonly ScientificAxisIndex[]
  readonly resolutionLevel: number
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

export interface ScientificSeriesReadRequest extends AbortOptions {
  /** The one varying axis returned in increasing index order. */
  readonly axisId: string
  readonly fixedIndices: readonly ScientificAxisIndex[]
  readonly resolutionLevel?: number
  readonly start?: number
  readonly length?: number
}

export interface NormalizedScientificSeriesReadRequest extends ScientificSeriesReadRequest {
  readonly fixedIndices: readonly ScientificAxisIndex[]
  readonly resolutionLevel: number
  readonly start: number
  readonly length: number
}

/** One tightly packed, canonical big-endian segment from a one-dimensional scientific series. */
export interface ScientificSeriesBlock {
  readonly start: number
  readonly length: number
  readonly format: RasterFormat
  readonly data: Uint8Array
  readonly release?: () => void
}

/** One displayed plane at one resolution level. A complete read request is also accepted. */
export type ScientificStoragePlane = Pick<
  ScientificPlaneReadRequest,
  'displayAxes' | 'fixedIndices' | 'resolutionLevel'
>

/** How a file stores the samples of one plane. Sizes are pixels of that plane at its own level. */
export interface ScientificPlaneStorage {
  /**
   * Smallest area that is decoded as one piece. Tiles start at pixel 0, 0, and the last column and
   * row can be smaller. Reading any part of a tile decodes the complete tile.
   *
   * A strip is as wide as the plane. Samples without compression are `[width, 1]`: a read can
   * start at any row. They are `[1, height]` when the file stores them column by column. `[width, height]` means that every read decodes the complete plane.
   */
  readonly tile: readonly [width: number, height: number]
  /**
   * False when tiles can be decoded alone, in any order.
   *
   * True when they can only be decoded from top to bottom. A read of full rows that starts at or
   * below the end of the read before it continues there. Every other read starts the decoder at the
   * first tile again, so the tiles above it are decoded again as well.
   */
  readonly forward: boolean
  /** Tiles that such a decoder also decodes below the last one it gives. Defaults to 0. */
  readonly ahead?: number
}

/** Work that really happened since the dataset was opened. The numbers only grow. */
export interface ScientificStorageCounts {
  /**
   * Stored tiles decoded, or rows or columns read when nothing is compressed. Twice decoded
   * counts twice. A tile that the file leaves out counts too, because a fill value takes its place.
   */
  readonly tiles: number
  /** Times that a decoder started at the first tile of a plane with `forward` storage. */
  readonly starts: number
}

export interface ScientificStorage {
  /**
   * How one plane is stored. It may read file headers and never decodes pixels. `undefined` means
   * not known.
   */
  plane(plane: Readonly<ScientificStoragePlane>): Promise<ScientificPlaneStorage | undefined>
  /** Compare the numbers before and after a job. All planes and callers of a dataset share them. */
  readonly counts: ScientificStorageCounts
}

/** A lazy labeled-axis dataset whose bounded reads remain at portable canonical-byte boundaries. */
export interface ScientificDataset {
  readonly descriptor: NormalizedScientificDatasetDescriptor
  /** How the file stores its samples. Absent when the reader does not know. Never guess it. */
  readonly storage?: ScientificStorage
  readPlane(request: Readonly<ScientificPlaneReadRequest>): AsyncIterable<RasterBlock>
  /** Optional one-axis reads, advertised exactly by descriptor.capabilities.seriesReads. */
  readSeries?(request: Readonly<ScientificSeriesReadRequest>): AsyncIterable<ScientificSeriesBlock>
}

type ParseMode = 'validate' | 'normalize'

const maximumMetadataDepth = 64
const maximumMetadataValues = 1_000_000
const maximumCalibrationEvidenceContributors = 16

const axisKinds: readonly ScientificAxisKind[] = [
  'space',
  'time',
  'channel',
  'spectral',
  'reciprocal-space',
  'angle',
  'index',
  'other',
]

const calibrationEvidenceKinds: readonly ScientificCalibrationEvidenceKind[] = [
  'embedded',
  'sidecar',
  'derived',
  'format-default',
]

const componentKinds: readonly ScientificComponentKind[] = [
  'scalar',
  'intensity',
  'red',
  'green',
  'blue',
  'alpha',
  'vector',
  'other',
]

const sampleTypes: readonly RasterSampleType[] = [
  'uint8',
  'uint16',
  'uint32',
  'uint64',
  'int8',
  'int16',
  'int32',
  'int64',
  'float16',
  'float32',
  'float64',
]

const optionalString = (value: unknown, label: string): string | undefined => {
  if (value === undefined) return undefined
  return requiredString(value, label)
}

const optionalUnit = (value: unknown, label: string): string | undefined => {
  const unit = optionalString(value, label)
  return unit && plainUnit(unit)
}

export const nonNegativeInteger = (value: unknown, label: string): number => {
  if (!Number.isSafeInteger(value) || typeof value !== 'number' || value < 0) {
    throw invalidInput(`${label} must be a non-negative safe integer`)
  }
  return value
}

const booleanValue = (value: unknown, label: string): boolean => {
  if (typeof value !== 'boolean') throw invalidInput(`${label} must be boolean`)
  return value
}

const enumValue = <Value extends string>(
  value: unknown,
  values: readonly Value[],
  label: string,
): Value => {
  const normalized = values.find((candidate) => candidate === value)
  if (normalized === undefined) throw invalidInput(`${label} is invalid`)
  return normalized
}

function checkedEntries<T>(
  value: unknown,
  length: number,
  mode: ParseMode,
  label: string,
  check: (entry: unknown, label: string, index: number) => T,
): readonly T[] {
  const input = arrayValue(value, label)
  if (input.length !== length) {
    throw invalidInput(`${label} must contain exactly ${length} entries`)
  }
  const values: T[] = []
  for (let index = 0; index < input.length; index += 1) {
    if (!(index in input)) throw invalidInput(`${label} must not contain holes`)
    const entry = check(input[index], label, index)
    if (mode === 'normalize') values.push(entry)
  }
  return Object.freeze(values)
}

function coordinateNumber(value: unknown, label: string, index: number): number {
  return finiteNumber(value, `${label}[${index}]`)
}

function coordinateLabel(value: unknown, label: string, index: number): string {
  if (typeof value !== 'string') throw invalidInput(`${label}[${index}] must be a string`)
  return value
}

const normalizeCoordinates = (
  value: unknown,
  length: number,
  mode: ParseMode,
  label: string,
): ScientificAxisCoordinates => {
  const input = recordValue(value, label)
  const type = requiredString(input.type, `${label}.type`)
  if (type === 'index') {
    onlyKeys(input, ['type'], label)
    return Object.freeze({ type: 'index' })
  }
  if (type === 'linear') {
    onlyKeys(input, ['type', 'origin', 'step'], label)
    const origin = finiteNumber(input.origin, `${label}.origin`)
    const step = finiteNumber(input.step, `${label}.step`)
    if (step === 0) throw invalidInput(`${label}.step must not be zero`)
    return Object.freeze({ type: 'linear', origin, step })
  }
  if (type === 'lookup') {
    onlyKeys(input, ['type', 'values'], label)
    const values = checkedEntries(input.values, length, mode, `${label}.values`, coordinateNumber)
    return Object.freeze({ type: 'lookup', values })
  }
  if (type === 'labels') {
    onlyKeys(input, ['type', 'values'], label)
    const values = checkedEntries(input.values, length, mode, `${label}.values`, coordinateLabel)
    return Object.freeze({ type: 'labels', values })
  }
  throw invalidInput(`${label}.type is invalid`)
}

const emptyAxisEntry: ScientificAxisEntryDescriptor = Object.freeze({})

const normalizeAxisEntry = (
  value: unknown,
  index: number,
  mode: ParseMode,
  label: string,
): ScientificAxisEntryDescriptor => {
  const entryLabel = `${label}[${index}]`
  const input = recordValue(value, entryLabel)
  onlyKeys(input, ['id', 'name', 'unit', 'conversion', 'color', 'spectral'], entryLabel)
  const id = optionalString(input.id, `${entryLabel}.id`)
  const name = optionalString(input.name, `${entryLabel}.name`)
  const unit = optionalUnit(input.unit, `${entryLabel}.unit`)
  const conversion = optionalConversion(input.conversion, `${entryLabel}.conversion`)
  const color =
    input.color === undefined ? undefined : finiteNumber(input.color, `${entryLabel}.color`)
  if (
    color !== undefined &&
    (!Number.isSafeInteger(color) || color < -2_147_483_648 || color > 4_294_967_295)
  ) {
    throw invalidInput(`${entryLabel}.color must be a signed or unsigned 32-bit integer`)
  }
  let spectral:
    | {
        readonly center: number
        readonly unit?: string
        readonly fwhm?: number
      }
    | undefined
  if (input.spectral !== undefined) {
    const spectralInput = recordValue(input.spectral, `${entryLabel}.spectral`)
    onlyKeys(spectralInput, ['center', 'unit', 'fwhm'], `${entryLabel}.spectral`)
    const center = finiteNumber(spectralInput.center, `${entryLabel}.spectral.center`)
    const spectralUnit = optionalUnit(spectralInput.unit, `${entryLabel}.spectral.unit`)
    const fwhm =
      spectralInput.fwhm === undefined
        ? undefined
        : finiteNumber(spectralInput.fwhm, `${entryLabel}.spectral.fwhm`)
    if (mode === 'normalize') {
      spectral = Object.freeze({
        center,
        ...(spectralUnit === undefined ? {} : { unit: spectralUnit }),
        ...(fwhm === undefined ? {} : { fwhm }),
      })
    }
  }
  if (mode === 'validate') return emptyAxisEntry
  return Object.freeze({
    ...(id === undefined ? {} : { id }),
    ...(name === undefined ? {} : { name }),
    ...(unit === undefined ? {} : { unit }),
    ...(conversion === undefined ? {} : { conversion }),
    ...(color === undefined ? {} : { color }),
    ...(spectral === undefined ? {} : { spectral }),
  })
}

const normalizeAxisEntries = (
  value: unknown,
  length: number,
  mode: ParseMode,
  label: string,
): readonly ScientificAxisEntryDescriptor[] =>
  checkedEntries(value, length, mode, label, (entry, _, index) =>
    normalizeAxisEntry(entry, index, mode, label),
  )

const normalizeCalibrationEvidence = (
  value: unknown,
  label: string,
): ScientificCalibrationEvidence => {
  const input = recordValue(value, label)
  onlyKeys(input, ['kind', 'resourceId', 'locator', 'formula', 'note'], label)
  const kind = enumValue(input.kind, calibrationEvidenceKinds, `${label}.kind`)
  const resourceId = requiredString(input.resourceId, `${label}.resourceId`)
  const locator = requiredString(input.locator, `${label}.locator`)
  const formula = optionalString(input.formula, `${label}.formula`)
  const note = optionalString(input.note, `${label}.note`)
  return Object.freeze({
    kind,
    resourceId,
    locator,
    ...(formula === undefined ? {} : { formula }),
    ...(note === undefined ? {} : { note }),
  })
}

const normalizeCalibrationEvidenceSet = (
  value: unknown,
  label: string,
): ScientificCalibrationEvidenceSet => {
  if (!isUnknownArray(value)) return normalizeCalibrationEvidence(value, label)
  if (value.length < 1 || value.length > maximumCalibrationEvidenceContributors) {
    throw invalidInput(
      `${label} must contain 1 through ${maximumCalibrationEvidenceContributors} contributors`,
    )
  }
  const contributors: ScientificCalibrationEvidence[] = []
  for (let index = 0; index < value.length; index += 1) {
    if (!(index in value)) throw invalidInput(`${label} must not contain holes`)
    contributors.push(normalizeCalibrationEvidence(value[index], `${label}[${index}]`))
  }
  return Object.freeze(contributors)
}

const normalizeAxisCoordinates = (
  input: UnknownRecord,
  length: number,
  mode: ParseMode,
  label: string,
) => {
  const unit = optionalUnit(input.unit, `${label}.unit`)
  const coordinates = normalizeCoordinates(input.coordinates, length, mode, `${label}.coordinates`)
  const calibration =
    input.calibration === undefined
      ? undefined
      : normalizeCalibrationEvidenceSet(input.calibration, `${label}.calibration`)
  return {
    coordinates,
    ...(unit === undefined ? {} : { unit }),
    ...(calibration === undefined ? {} : { calibration }),
  }
}

const normalizeAxis = (
  value: unknown,
  index: number,
  mode: ParseMode,
): ScientificAxisDescriptor => {
  const label = `Scientific dataset axis ${index}`
  const input = recordValue(value, label)
  onlyKeys(
    input,
    ['id', 'name', 'kind', 'length', 'unit', 'coordinates', 'direction', 'calibration', 'entries'],
    label,
  )
  const id = requiredString(input.id, `${label}.id`)
  const name = optionalString(input.name, `${label}.name`)
  const kind = enumValue(input.kind, axisKinds, `${label}.kind`)
  const length = positiveInteger(input.length, `${label}.length`)
  const { coordinates, ...calibration } = normalizeAxisCoordinates(input, length, mode, label)
  const direction =
    input.direction === undefined
      ? undefined
      : enumValue(input.direction, ['north', 'east', 'up'], `${label}.direction`)
  const entries =
    input.entries === undefined
      ? undefined
      : normalizeAxisEntries(input.entries, length, mode, `${label}.entries`)
  return Object.freeze({
    id,
    kind,
    length,
    coordinates,
    ...(name === undefined ? {} : { name }),
    ...(direction === undefined ? {} : { direction }),
    ...calibration,
    ...(entries === undefined ? {} : { entries }),
  })
}

const optionalConversion = (value: unknown, label: string): ScientificConversion | undefined => {
  if (value === undefined) return undefined
  const input = recordValue(value, label)
  onlyKeys(input, ['scale', 'offset', 'unit'], label)
  const unit = optionalUnit(input.unit, `${label}.unit`)
  return Object.freeze({
    scale: finiteNumber(input.scale, `${label}.scale`),
    offset: finiteNumber(input.offset, `${label}.offset`),
    ...(unit === undefined ? {} : { unit }),
  })
}

const normalizeComponent = (value: unknown, index: number): ScientificComponentDescriptor => {
  const label = `Scientific dataset component ${index}`
  const input = recordValue(value, label)
  onlyKeys(
    input,
    [
      'id',
      'name',
      'kind',
      'unit',
      'conversion',
      'valueTable',
      'color',
      'whiteIsZero',
      'associatedAlpha',
    ],
    label,
  )
  const id = requiredString(input.id, `${label}.id`)
  const name = optionalString(input.name, `${label}.name`)
  const kind = enumValue(input.kind, componentKinds, `${label}.kind`)
  const unit = optionalUnit(input.unit, `${label}.unit`)
  const conversion = optionalConversion(input.conversion, `${label}.conversion`)
  const { valueTable } = input
  if (valueTable !== undefined && valueTable !== 'not-applied')
    throw invalidInput(`${label}.valueTable must be not-applied`)
  const color =
    input.color === undefined ? undefined : nonNegativeInteger(input.color, `${label}.color`)
  if (color !== undefined && color > 0xffffff) {
    throw invalidInput(`${label}.color must be an RGB integer from 0x000000 through 0xffffff`)
  }
  const { whiteIsZero, associatedAlpha } = input
  if (associatedAlpha !== undefined && (associatedAlpha !== true || input.kind !== 'alpha'))
    throw invalidInput(`${label}.associatedAlpha must be true on an alpha channel or left out`)
  if (whiteIsZero !== undefined && whiteIsZero !== true)
    throw invalidInput(`${label}.whiteIsZero must be true or left out`)
  return Object.freeze({
    id,
    kind,
    ...(name === undefined ? {} : { name }),
    ...(unit === undefined ? {} : { unit }),
    ...(conversion === undefined ? {} : { conversion }),
    ...(valueTable === undefined ? {} : { valueTable }),
    ...(color === undefined ? {} : { color }),
    ...(whiteIsZero ? { whiteIsZero } : {}),
    ...(associatedAlpha ? { associatedAlpha } : {}),
  })
}

interface MetadataState {
  count: number
  readonly ancestors: Set<object>
  readonly mode: ParseMode
}

const normalizeMetadataValue = (
  value: unknown,
  state: MetadataState,
  path: string,
  depth: number,
): ScientificMetadataValue => {
  state.count += 1
  if (state.count > maximumMetadataValues) {
    throw invalidInput(`Scientific dataset metadata exceeds ${maximumMetadataValues} values`)
  }
  if (depth > maximumMetadataDepth) {
    throw invalidInput(`Scientific dataset metadata exceeds depth ${maximumMetadataDepth}`)
  }
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return value
  if (typeof value === 'number') return finiteNumber(value, path)
  if (isUnknownArray(value)) {
    if (state.ancestors.has(value)) throw invalidInput(`${path} contains a cycle`)
    state.ancestors.add(value)
    try {
      const output: ScientificMetadataValue[] = []
      for (let index = 0; index < value.length; index += 1) {
        if (!(index in value)) throw invalidInput(`${path} must not contain holes`)
        const normalized = normalizeMetadataValue(
          value[index],
          state,
          `${path}[${index}]`,
          depth + 1,
        )
        if (state.mode === 'normalize') output.push(normalized)
      }
      return Object.freeze(output)
    } finally {
      state.ancestors.delete(value)
    }
  }
  if (value !== null && typeof value === 'object') {
    const input = recordValue(value, path)
    if (state.ancestors.has(value)) throw invalidInput(`${path} contains a cycle`)
    state.ancestors.add(value)
    try {
      const output: { [key: string]: ScientificMetadataValue } = {}
      for (const key of Object.keys(input)) {
        const property = Object.getOwnPropertyDescriptor(input, key)
        if (!property || !('value' in property)) {
          throw invalidInput(`${path}.${key} must be a data property`)
        }
        const normalized = normalizeMetadataValue(
          property.value,
          state,
          `${path}.${key}`,
          depth + 1,
        )
        if (state.mode === 'normalize') {
          Object.defineProperty(output, key, {
            configurable: false,
            enumerable: true,
            value: normalized,
            writable: false,
          })
        }
      }
      return Object.freeze(output)
    } finally {
      state.ancestors.delete(value)
    }
  }
  throw invalidInput(`${path} is not JSON-safe`)
}

const normalizeMetadata = (value: unknown, mode: ParseMode): ScientificMetadataObject => {
  const normalized = normalizeMetadataValue(
    value,
    { count: 0, ancestors: new Set<object>(), mode },
    'Scientific dataset metadata',
    0,
  )
  if (normalized === null || isUnknownArray(normalized) || typeof normalized !== 'object') {
    throw invalidInput('Scientific dataset metadata must be an object')
  }
  return normalized
}

/** Validate and copy a JSON-safe scientific metadata object into immutable plain data. */
export const normalizeScientificMetadataObject = (value: unknown): ScientificMetadataObject =>
  normalizeMetadata(value, 'normalize')

const normalizeAffineTransform = (value: unknown, label: string): ScientificAffineTransform => {
  const input = arrayValue(value, label)
  if (input.length !== 6) throw invalidInput(`${label} must contain exactly six values`)
  return Object.freeze([
    finiteNumber(input[0], `${label}[0]`),
    finiteNumber(input[1], `${label}[1]`),
    finiteNumber(input[2], `${label}[2]`),
    finiteNumber(input[3], `${label}[3]`),
    finiteNumber(input[4], `${label}[4]`),
    finiteNumber(input[5], `${label}[5]`),
  ] as const)
}

const normalizeSpatialReference = (
  value: unknown,
  componentCount: number,
  mode: ParseMode,
  label: string,
): ScientificSpatialReference => {
  const input = recordValue(value, label)
  onlyKeys(
    input,
    ['crs', 'pixelInterpretation', 'pixelToModel', 'modelToPixel', 'bounds', 'noData', 'metadata'],
    label,
  )
  const crsInput = recordValue(input.crs, `${label}.crs`)
  onlyKeys(crsInput, ['kind', 'authority', 'code', 'name'], `${label}.crs`)
  const kind = enumValue(
    crsInput.kind,
    ['projected', 'geographic', 'unknown'] as const,
    `${label}.crs.kind`,
  )
  const authority = optionalString(crsInput.authority, `${label}.crs.authority`)
  const name = optionalString(crsInput.name, `${label}.crs.name`)
  let code: number | string | undefined
  if (crsInput.code !== undefined) {
    code =
      typeof crsInput.code === 'number'
        ? nonNegativeInteger(crsInput.code, `${label}.crs.code`)
        : requiredString(crsInput.code, `${label}.crs.code`)
  }
  if ((authority === undefined) !== (code === undefined)) {
    throw invalidInput(`${label}.crs authority and code must be provided together`)
  }
  const crs = Object.freeze({
    kind,
    ...(authority === undefined ? {} : { authority }),
    ...(code === undefined ? {} : { code }),
    ...(name === undefined ? {} : { name }),
  })
  const pixelInterpretation = enumValue(
    input.pixelInterpretation,
    ['pixel-is-area', 'pixel-is-point', 'unspecified'] as const,
    `${label}.pixelInterpretation`,
  )
  const pixelToModel =
    input.pixelToModel === undefined
      ? undefined
      : normalizeAffineTransform(input.pixelToModel, `${label}.pixelToModel`)
  const modelToPixel =
    input.modelToPixel === undefined
      ? undefined
      : normalizeAffineTransform(input.modelToPixel, `${label}.modelToPixel`)
  if (modelToPixel !== undefined && pixelToModel === undefined) {
    throw invalidInput(`${label}.modelToPixel requires pixelToModel`)
  }
  let bounds: ScientificSpatialBounds | undefined
  if (input.bounds !== undefined) {
    const boundsInput = recordValue(input.bounds, `${label}.bounds`)
    onlyKeys(boundsInput, ['minX', 'minY', 'maxX', 'maxY'], `${label}.bounds`)
    const minX = finiteNumber(boundsInput.minX, `${label}.bounds.minX`)
    const minY = finiteNumber(boundsInput.minY, `${label}.bounds.minY`)
    const maxX = finiteNumber(boundsInput.maxX, `${label}.bounds.maxX`)
    const maxY = finiteNumber(boundsInput.maxY, `${label}.bounds.maxY`)
    if (minX > maxX || minY > maxY) throw invalidInput(`${label}.bounds are inverted`)
    bounds = Object.freeze({ minX, minY, maxX, maxY })
  }
  let noData: ScientificNoData | undefined
  if (input.noData !== undefined) {
    const noDataInput = recordValue(input.noData, `${label}.noData`)
    const noDataKind = enumValue(
      noDataInput.kind,
      ['scalar', 'components'] as const,
      `${label}.noData.kind`,
    )
    const normalizeNoDataValue = (entry: unknown, entryLabel: string): number | string => {
      if (typeof entry === 'string') return entry
      return finiteNumber(entry, entryLabel)
    }
    if (noDataKind === 'scalar') {
      onlyKeys(noDataInput, ['kind', 'value'], `${label}.noData`)
      noData = Object.freeze({
        kind: noDataKind,
        value: normalizeNoDataValue(noDataInput.value, `${label}.noData.value`),
      })
    } else {
      onlyKeys(noDataInput, ['kind', 'values'], `${label}.noData`)
      const valuesInput = arrayValue(noDataInput.values, `${label}.noData.values`)
      if (valuesInput.length !== componentCount) {
        throw invalidInput(`${label}.noData.values must match the dataset component count`)
      }
      noData = Object.freeze({
        kind: noDataKind,
        values: Object.freeze(
          valuesInput.map((entry, index) =>
            normalizeNoDataValue(entry, `${label}.noData.values[${index}]`),
          ),
        ),
      })
    }
  }
  const metadata =
    input.metadata === undefined ? undefined : normalizeMetadata(input.metadata, mode)
  return Object.freeze({
    crs,
    pixelInterpretation,
    ...(pixelToModel === undefined ? {} : { pixelToModel }),
    ...(modelToPixel === undefined ? {} : { modelToPixel }),
    ...(bounds === undefined ? {} : { bounds }),
    ...(noData === undefined ? {} : { noData }),
    ...(metadata === undefined ? {} : { metadata }),
  })
}

const implicitLevelZero = (axes: readonly ScientificAxisDescriptor[]): ScientificResolutionLevel =>
  Object.freeze({
    level: 0,
    axisLengths: Object.freeze(
      axes.map((axis) => Object.freeze({ axisId: axis.id, length: axis.length })),
    ),
  })

const normalizeLevels = (
  value: unknown,
  axes: readonly ScientificAxisDescriptor[],
  componentCount: number,
  mode: ParseMode,
): readonly ScientificResolutionLevel[] => {
  if (value === undefined) return Object.freeze([implicitLevelZero(axes)])
  const input = arrayValue(value, 'Scientific dataset levels')
  if (input.length === 0) throw invalidInput('Scientific dataset levels must not be empty')
  const axisById = new Map(axes.map((axis) => [axis.id, axis]))
  const seenLevels = new Set<number>()
  const levels: ScientificResolutionLevel[] = []
  for (let index = 0; index < input.length; index += 1) {
    const label = `Scientific dataset level ${index}`
    const levelInput = recordValue(input[index], label)
    onlyKeys(levelInput, ['level', 'axisLengths', 'axisCoordinates', 'spatialReference'], label)
    const level = nonNegativeInteger(levelInput.level, `${label}.level`)
    if (seenLevels.has(level)) throw invalidInput(`Scientific dataset level ${level} is duplicated`)
    seenLevels.add(level)
    const lengthInputs = arrayValue(levelInput.axisLengths, `${label}.axisLengths`)
    if (lengthInputs.length !== axes.length) {
      throw invalidInput(`${label}.axisLengths must describe every dataset axis exactly once`)
    }
    const lengths = new Map<string, number>()
    for (let lengthIndex = 0; lengthIndex < lengthInputs.length; lengthIndex += 1) {
      const lengthLabel = `${label}.axisLengths[${lengthIndex}]`
      const lengthInput = recordValue(lengthInputs[lengthIndex], lengthLabel)
      onlyKeys(lengthInput, ['axisId', 'length'], lengthLabel)
      const axisId = requiredString(lengthInput.axisId, `${lengthLabel}.axisId`)
      if (!axisById.has(axisId)) throw invalidInput(`${lengthLabel} names unknown axis ${axisId}`)
      if (lengths.has(axisId)) throw invalidInput(`${label} repeats axis ${axisId}`)
      lengths.set(axisId, positiveInteger(lengthInput.length, `${lengthLabel}.length`))
    }
    const axisLengths = Object.freeze(
      axes.map((axis) => {
        const length = lengths.get(axis.id)
        if (length === undefined) throw invalidInput(`${label} is missing axis ${axis.id}`)
        if (level === 0 && length !== axis.length) {
          throw invalidInput(`${label} axis ${axis.id} must match its descriptor length`)
        }
        return Object.freeze({ axisId: axis.id, length })
      }),
    )
    let axisCoordinates: readonly ScientificResolutionAxisCoordinates[] | undefined
    if (levelInput.axisCoordinates !== undefined) {
      const coordinateInputs = arrayValue(levelInput.axisCoordinates, `${label}.axisCoordinates`)
      const coordinatesByAxis = new Map<string, ScientificResolutionAxisCoordinates>()
      for (
        let coordinateIndex = 0;
        coordinateIndex < coordinateInputs.length;
        coordinateIndex += 1
      ) {
        const coordinateLabel = `${label}.axisCoordinates[${coordinateIndex}]`
        const coordinateInput = recordValue(coordinateInputs[coordinateIndex], coordinateLabel)
        onlyKeys(coordinateInput, ['axisId', 'coordinates', 'unit', 'calibration'], coordinateLabel)
        const axisId = requiredString(coordinateInput.axisId, `${coordinateLabel}.axisId`)
        if (!axisById.has(axisId))
          throw invalidInput(`${coordinateLabel} names unknown axis ${axisId}`)
        if (coordinatesByAxis.has(axisId))
          throw invalidInput(`${label} repeats coordinates for axis ${axisId}`)
        const length = lengths.get(axisId)
        if (length === undefined) throw invalidInput(`${label} is missing axis ${axisId}`)
        coordinatesByAxis.set(
          axisId,
          Object.freeze({
            axisId,
            ...normalizeAxisCoordinates(coordinateInput, length, mode, coordinateLabel),
          }),
        )
      }
      axisCoordinates = Object.freeze(axes.flatMap((axis) => coordinatesByAxis.get(axis.id) ?? []))
    }
    for (const axis of axes) {
      const length = lengths.get(axis.id)
      if (length === undefined) throw invalidInput(`${label} is missing axis ${axis.id}`)
      const override = axisCoordinates?.find((entry) => entry.axisId === axis.id)
      if (
        override === undefined &&
        axis.coordinates.type !== 'index' &&
        axis.coordinates.type !== 'linear' &&
        axis.length !== length
      ) {
        throw invalidInput(`${label} must override coordinates for resized axis ${axis.id}`)
      }
    }
    levels.push(
      Object.freeze({
        level,
        axisLengths,
        ...(axisCoordinates === undefined ? {} : { axisCoordinates }),
        ...(levelInput.spatialReference === undefined
          ? {}
          : {
              spatialReference: normalizeSpatialReference(
                levelInput.spatialReference,
                componentCount,
                mode,
                `${label}.spatialReference`,
              ),
            }),
      }),
    )
  }
  if (!seenLevels.has(0)) throw invalidInput('Scientific dataset levels must include level 0')
  levels.sort((left, right) => left.level - right.level)
  return Object.freeze(levels)
}

const parseDescriptor = (
  value: unknown,
  mode: ParseMode,
): NormalizedScientificDatasetDescriptor => {
  const input = recordValue(value, 'Scientific dataset descriptor')
  onlyKeys(
    input,
    [
      'schemaVersion',
      'axes',
      'sampleType',
      'components',
      'levels',
      'noDataValue',
      'noDataRange',
      'otherNoDataValues',
      'validRange',
      'spatialReference',
      'metadata',
      'capabilities',
    ],
    'Scientific dataset descriptor',
  )
  if (input.schemaVersion !== 1) throw invalidInput('Scientific dataset schemaVersion must be 1')

  const axisInputs = arrayValue(input.axes, 'Scientific dataset axes')
  if (axisInputs.length < 1) throw invalidInput('Scientific dataset must contain at least one axis')
  const axes = Object.freeze(axisInputs.map((axis, index) => normalizeAxis(axis, index, mode)))
  const axisIds = new Set<string>()
  for (const axis of axes) {
    if (axisIds.has(axis.id)) throw invalidInput(`Scientific dataset axis ${axis.id} is duplicated`)
    axisIds.add(axis.id)
  }

  const sampleType = enumValue(input.sampleType, sampleTypes, 'Scientific dataset sampleType')
  const componentInputs = arrayValue(input.components, 'Scientific dataset components')
  if (componentInputs.length === 0) {
    throw invalidInput('Scientific dataset must contain at least one component')
  }
  const components = Object.freeze(
    componentInputs.map((component, index) => normalizeComponent(component, index)),
  )
  const componentIds = new Set<string>()
  for (const component of components) {
    if (componentIds.has(component.id)) {
      throw invalidInput(`Scientific dataset component ${component.id} is duplicated`)
    }
    componentIds.add(component.id)
  }

  const levels = normalizeLevels(input.levels, axes, components.length, mode)
  const capabilitiesPath = 'Scientific dataset capabilities'
  const seriesPath = 'Scientific dataset capabilities.seriesReads'
  const planePath = 'Scientific dataset capabilities.planeReads'
  const seriesAxesPath = 'Scientific dataset capabilities.seriesReads.axes'
  const pairsPath = 'Scientific dataset capabilities.planeReads.pairs'
  const capabilitiesInput = recordValue(input.capabilities, capabilitiesPath)
  onlyKeys(
    capabilitiesInput,
    ['regionReads', 'resolutionLevels', 'planeReads', 'seriesReads'],
    capabilitiesPath,
  )
  const planeReadsInput = recordValue(capabilitiesInput.planeReads, planePath)
  const planeReadKind = enumValue(
    planeReadsInput.kind,
    ['none', 'any-axis-pair', 'ordered-axis-pairs'] as const,
    'Scientific dataset capabilities.planeReads.kind',
  )
  let planeReads: ScientificPlaneReadCapability
  if (planeReadKind === 'none' || planeReadKind === 'any-axis-pair') {
    onlyKeys(planeReadsInput, ['kind'], planePath)
    planeReads = Object.freeze({ kind: planeReadKind })
  } else {
    onlyKeys(planeReadsInput, ['kind', 'pairs'], planePath)
    const pairInputs = arrayValue(planeReadsInput.pairs, pairsPath)
    if (pairInputs.length === 0) {
      throw invalidInput('Scientific dataset must support at least one ordered display-axis pair')
    }
    const seenPairs = new Set<string>()
    const pairs = pairInputs.map((value, index) => {
      const pair = arrayValue(value, `${pairsPath}[${index}]`)
      if (pair.length !== 2) {
        throw invalidInput('Scientific display-axis capability pairs must contain two axis ids')
      }
      const horizontal = requiredString(pair[0], 'Scientific display-axis capability horizontal id')
      const vertical = requiredString(pair[1], 'Scientific display-axis capability vertical id')
      if (horizontal === vertical) {
        throw invalidInput('Scientific display-axis capability pairs must name distinct axes')
      }
      if (!axisIds.has(horizontal) || !axisIds.has(vertical)) {
        throw invalidInput('Scientific display-axis capability pair names an unknown axis')
      }
      const key = `${horizontal}\u0000${vertical}`
      if (seenPairs.has(key)) {
        throw invalidInput('Scientific display-axis capability pairs must not be duplicated')
      }
      seenPairs.add(key)
      return Object.freeze([horizontal, vertical] as const)
    })
    planeReads = Object.freeze({ kind: planeReadKind, pairs: Object.freeze(pairs) })
  }
  let seriesReads: ScientificSeriesReadCapability | undefined
  if (capabilitiesInput.seriesReads !== undefined) {
    const seriesReadsInput = recordValue(capabilitiesInput.seriesReads, seriesPath)
    const seriesReadKind = enumValue(
      seriesReadsInput.kind,
      ['any-axis', 'axes'] as const,
      'Scientific dataset capabilities.seriesReads.kind',
    )
    if (seriesReadKind === 'any-axis') {
      onlyKeys(seriesReadsInput, ['kind'], seriesPath)
      seriesReads = Object.freeze({ kind: seriesReadKind })
    } else {
      onlyKeys(seriesReadsInput, ['kind', 'axes'], seriesPath)
      const seriesAxisInputs = arrayValue(seriesReadsInput.axes, seriesAxesPath)
      if (seriesAxisInputs.length === 0) {
        throw invalidInput('Scientific dataset seriesReads.axes must not be empty')
      }
      const seenSeriesAxes = new Set<string>()
      const seriesAxes: string[] = []
      for (let index = 0; index < seriesAxisInputs.length; index += 1) {
        const axisId = requiredString(seriesAxisInputs[index], `${seriesAxesPath}[${index}]`)
        if (!axisIds.has(axisId)) {
          throw invalidInput(`Scientific dataset seriesReads names unknown axis ${axisId}`)
        }
        if (seenSeriesAxes.has(axisId)) {
          throw invalidInput(`Scientific dataset seriesReads repeats axis ${axisId}`)
        }
        seenSeriesAxes.add(axisId)
        seriesAxes.push(axisId)
      }
      seriesReads = Object.freeze({ kind: seriesReadKind, axes: Object.freeze(seriesAxes) })
    }
  }
  if (planeReads.kind === 'any-axis-pair' && axes.length < 2) {
    throw invalidInput('Scientific dataset any-axis-pair capability requires at least two axes')
  }
  if (planeReads.kind === 'none' && seriesReads === undefined) {
    throw invalidInput('Scientific dataset must support plane reads or series reads')
  }
  if (axes.length === 1) {
    const onlyAxis = axes[0]
    if (planeReads.kind !== 'none') {
      throw invalidInput('One-dimensional scientific datasets cannot advertise plane reads')
    }
    if (
      onlyAxis === undefined ||
      seriesReads === undefined ||
      (seriesReads.kind === 'axes' && !seriesReads.axes.includes(onlyAxis.id))
    ) {
      throw invalidInput('One-dimensional scientific datasets must support their sole series axis')
    }
  }
  const capabilities = Object.freeze({
    regionReads: booleanValue(
      capabilitiesInput.regionReads,
      'Scientific dataset capabilities.regionReads',
    ),
    resolutionLevels: booleanValue(
      capabilitiesInput.resolutionLevels,
      'Scientific dataset capabilities.resolutionLevels',
    ),
    planeReads,
    ...(seriesReads === undefined ? {} : { seriesReads }),
  })
  if (capabilities.resolutionLevels !== levels.length > 1) {
    throw invalidInput(
      'Scientific dataset resolutionLevels capability must match its declared levels',
    )
  }

  let noDataValue: number | undefined
  if (input.noDataValue === 'NaN') noDataValue = Number.NaN
  else if (input.noDataValue !== undefined) {
    if (typeof input.noDataValue !== 'number' || Math.abs(input.noDataValue) === Infinity) {
      throw invalidInput('Scientific dataset noDataValue must be finite or NaN')
    }
    noDataValue = input.noDataValue
  }
  const limits = (value: unknown, name: string) => {
    if (value === undefined) return
    const label = `Scientific dataset ${name}`
    const pair = arrayValue(value, label)
    if (pair.length !== 2) throw invalidInput(`${label} must hold two numbers`)
    const low = finiteNumber(pair[0], label)
    const high = finiteNumber(pair[1], label)
    if (low > high) throw invalidInput(`${label} must be in ascending order`)
    return Object.freeze([low, high] as const)
  }
  const noDataRange = limits(input.noDataRange, 'noDataRange')
  const validRange = (() => {
    const range = input.validRange
    if (sampleType === 'uint64' && Array.isArray(range) && range.length === 2) {
      const [low, high]: unknown[] = range
      if (
        typeof low === 'string' &&
        typeof high === 'string' &&
        /^\d{1,20}$/u.test(low) &&
        /^\d{1,20}$/u.test(high) &&
        BigInt(low) <= BigInt(high) &&
        BigInt(high) < 2n ** 64n
      )
        return Object.freeze([low, high] as const)
    }
    return limits(range, 'validRange')
  })()
  const label = 'Scientific dataset'
  const others =
    input.otherNoDataValues === undefined
      ? undefined
      : arrayValue(input.otherNoDataValues, `${label} otherNoDataValues`)
  if (others && others.length > 256)
    throw invalidInput(`${label} otherNoDataValues exceed 256 values`)
  const otherNoDataValues = others?.map((marker) => {
    if (typeof marker === 'string' && /^-?\d{1,20}$/u.test(marker)) {
      const value = BigInt(marker)
      if (
        (sampleType === 'int64' && BigInt.asIntN(64, value) === value) ||
        (sampleType === 'uint64' && BigInt.asUintN(64, value) === value)
      )
        return String(value)
    }
    return finiteNumber(marker, `${label} otherNoDataValues`)
  })
  const spatialReference =
    input.spatialReference === undefined
      ? undefined
      : normalizeSpatialReference(
          input.spatialReference,
          components.length,
          mode,
          'Scientific dataset spatialReference',
        )
  const metadata =
    input.metadata === undefined ? undefined : normalizeMetadata(input.metadata, mode)

  return Object.freeze({
    schemaVersion: 1,
    axes,
    sampleType,
    components,
    levels,
    capabilities,
    ...(noDataValue === undefined ? {} : { noDataValue }),
    ...(noDataRange === undefined ? {} : { noDataRange }),
    ...(otherNoDataValues?.length ? { otherNoDataValues: Object.freeze(otherNoDataValues) } : {}),
    ...(validRange ? { validRange } : {}),
    ...(spatialReference === undefined ? {} : { spatialReference }),
    ...(metadata === undefined ? {} : { metadata }),
  })
}

/** Validate without copying large coordinate arrays. */
export const validateScientificDatasetDescriptor = (value: unknown): void => {
  parseDescriptor(value, 'validate')
}

/**
 * Validate and copy the descriptor once into frozen, normalized plain data. JSON has no NaN, so
 * a serialized descriptor may spell a NaN `noDataValue` as the string `NaN`.
 */
export const normalizeScientificDatasetDescriptor = (
  value: unknown,
): NormalizedScientificDatasetDescriptor => parseDescriptor(value, 'normalize')

/** Report whether the descriptor can read the requested ordered display-axis pair. */
export const supportsScientificPlaneRead = (
  descriptor: NormalizedScientificDatasetDescriptor,
  displayAxes: readonly [string, string],
): boolean => {
  const horizontal = displayAxes[0]
  const vertical = displayAxes[1]
  if (horizontal === vertical) return false
  let horizontalKnown = false
  let verticalKnown = false
  for (const axis of descriptor.axes) {
    if (axis.id === horizontal) horizontalKnown = true
    if (axis.id === vertical) verticalKnown = true
  }
  if (!horizontalKnown || !verticalKnown) return false
  const planeReads = descriptor.capabilities.planeReads
  if (planeReads.kind === 'any-axis-pair') return true
  if (planeReads.kind === 'none') return false
  for (const pair of planeReads.pairs) {
    if (pair[0] === horizontal && pair[1] === vertical) return true
  }
  return false
}

/** Report whether the descriptor can read a bounded series along one selected axis. */
export const getResolutionLevel = (
  descriptor: NormalizedScientificDatasetDescriptor,
  level: number,
): ScientificResolutionLevel => {
  const selected = descriptor.levels.find((candidate) => candidate.level === level)
  if (!selected) throw invalidInput(`Scientific dataset resolution level ${level} is unavailable`)
  return selected
}

/** The components of one plane. An index of a fixed axis can have a rule of its own. */
export const resolveScientificPlaneComponents = (
  { axes, components }: Pick<ScientificDatasetDescriptor, 'axes' | 'components'>,
  fixedIndices: readonly ScientificAxisIndex[],
): readonly ScientificComponentDescriptor[] => {
  let channelUnit: string | undefined
  for (const { axisId, index } of fixedIndices) {
    const axis = axes.find(({ id }) => id === axisId)
    const entry = axis?.entries?.[index]
    const conversion = entry?.conversion
    if (conversion) return components.map(({ unit: _unit, ...item }) => ({ ...item, conversion }))
    if (axis?.kind === 'channel') channelUnit = entry?.unit
  }
  const [component] = components
  if (
    components.length === 1 &&
    component &&
    !component.unit &&
    !component.conversion &&
    channelUnit
  )
    return [{ ...component, unit: channelUnit }]
  return components
}

/** Resolve one complete axis, including its length and coordinates, at a declared level. */
export const resolveScientificAxisAtResolutionLevel = (
  descriptor: NormalizedScientificDatasetDescriptor,
  axisId: string,
  level: number,
): ScientificAxisDescriptor => {
  const base = descriptor.axes.find((axis) => axis.id === axisId)
  if (base === undefined) throw invalidInput(`Unknown scientific axis ${axisId}`)
  const selected = getResolutionLevel(descriptor, level)
  const length = selected.axisLengths.find((axis) => axis.axisId === axisId)?.length
  if (length === undefined)
    throw invalidInput(`Scientific resolution level ${level} omits axis ${axisId}`)
  const override = selected.axisCoordinates?.find((axis) => axis.axisId === axisId)
  const coordinates = override?.coordinates ?? base.coordinates
  if (
    coordinates.type !== 'index' &&
    coordinates.type !== 'linear' &&
    coordinates.values.length !== length
  ) {
    throw invalidInput(
      `Scientific resolution level ${level} coordinates do not match axis ${axisId}`,
    )
  }
  const { entries, unit, calibration, ...identity } = base
  // A level with its own unit, or without the base calibration, must not inherit the base scale.
  const inherited =
    override?.unit === undefined &&
    (coordinates.type !== 'index' || base.coordinates.type === 'index')
      ? { unit, calibration }
      : undefined
  const levelUnit = override?.unit ?? inherited?.unit
  const levelCalibration = override?.calibration ?? inherited?.calibration
  return Object.freeze({
    ...identity,
    length,
    coordinates,
    ...(levelUnit === undefined ? {} : { unit: levelUnit }),
    ...(levelCalibration === undefined ? {} : { calibration: levelCalibration }),
    ...(entries === undefined || entries.length !== length ? {} : { entries }),
  })
}

/** Resolve a selected pyramid level into an ordinary single-level descriptor. */
export const resolveScientificDescriptorAtResolutionLevel = (
  descriptor: NormalizedScientificDatasetDescriptor,
  level: number,
): NormalizedScientificDatasetDescriptor => {
  const selected = getResolutionLevel(descriptor, level)
  const axes = descriptor.axes.map((axis) =>
    resolveScientificAxisAtResolutionLevel(descriptor, axis.id, level),
  )
  // A level that declares no position covers the same ground as the full-resolution grid.
  const spatialReference =
    selected.spatialReference ??
    (selected.level === 0
      ? descriptor.spatialReference
      : derivedSpatialReference(descriptor, axes, {
          keepNoData: true,
          regrid: new Map(
            descriptor.axes.map((axis, index) => [
              axis.id,
              { start: 0, scale: axis.length / (axes[index]?.length ?? axis.length) },
            ]),
          ),
        }))
  return normalizeScientificDatasetDescriptor({
    ...descriptor,
    axes,
    levels: [
      {
        level: 0,
        axisLengths: axes.map((axis) => ({ axisId: axis.id, length: axis.length })),
      },
    ],
    spatialReference,
    capabilities: { ...descriptor.capabilities, resolutionLevels: false },
  })
}

/** Resolve singleton selections, level dimensions, and the complete plane region once before I/O. */
export const normalizeScientificPlaneReadRequest = (
  descriptor: NormalizedScientificDatasetDescriptor,
  request: unknown,
): NormalizedScientificPlaneReadRequest => {
  const input = recordValue(request, 'readPlane')
  onlyKeys(
    input,
    ['displayAxes', 'fixedIndices', 'resolutionLevel', 'x', 'y', 'width', 'height', 'signal'],
    'readPlane',
  )
  const displayAxesInput = arrayValue(input.displayAxes, 'readPlane.displayAxes')
  if (displayAxesInput.length !== 2) {
    throw invalidInput('readPlane.displayAxes must contain exactly two axis ids')
  }
  const horizontal = requiredString(displayAxesInput[0], 'readPlane.displayAxes[0]')
  const vertical = requiredString(displayAxesInput[1], 'readPlane.displayAxes[1]')
  if (horizontal === vertical) throw invalidInput('Scientific display axes must be distinct')
  const displayAxes: readonly [horizontal: string, vertical: string] = Object.freeze([
    horizontal,
    vertical,
  ])
  const axisById = new Map(descriptor.axes.map((axis) => [axis.id, axis]))
  for (const id of displayAxes) {
    if (!axisById.has(id)) throw invalidInput(`Unknown scientific display axis ${id}`)
  }
  if (!supportsScientificPlaneRead(descriptor, displayAxes)) {
    throw invalidInput(`Scientific dataset does not support display axes ${horizontal}/${vertical}`)
  }

  const resolutionLevel = nonNegativeInteger(
    input.resolutionLevel ?? 0,
    'Scientific resolutionLevel',
  )
  const levelDescriptor = getResolutionLevel(descriptor, resolutionLevel)
  const lengths = new Map(levelDescriptor.axisLengths.map((axis) => [axis.axisId, axis.length]))
  const selections = new Map<string, number>()
  const fixedInputs = arrayValue(
    input.fixedIndices,
    'readPlane.fixedIndices (use fixedIndices: [] for 2D)',
  )
  for (let index = 0; index < fixedInputs.length; index += 1) {
    const label = `readPlane.fixedIndices[${index}]`
    const selection = recordValue(fixedInputs[index], label)
    onlyKeys(selection, ['axisId', 'index'], label)
    const axisId = requiredString(selection.axisId, `${label}.axisId`)
    const axis = axisById.get(axisId)
    if (!axis) throw invalidInput(`Scientific fixed index names unknown axis ${axisId}`)
    if (axisId === horizontal || axisId === vertical) {
      throw invalidInput(`Scientific display axis ${axisId} must not also be fixed`)
    }
    if (selections.has(axisId)) {
      throw invalidInput(`Scientific fixed index repeats axis ${axisId}`)
    }
    const axisLength = lengths.get(axisId)
    if (axisLength === undefined) throw invalidInput(`Resolution level is missing axis ${axisId}`)
    const selectedIndex = nonNegativeInteger(
      selection.index,
      `Scientific fixed index for ${axisId}`,
    )
    if (selectedIndex >= axisLength) {
      throw invalidInput(
        `Index ${selectedIndex} for ${axisId} is outside the selected level. Use 0 to ${axisLength - 1}.`,
      )
    }
    selections.set(axisId, selectedIndex)
  }

  const fixedIndices: ScientificAxisIndex[] = []
  for (const axis of descriptor.axes) {
    if (axis.id === horizontal || axis.id === vertical) continue
    const axisLength = lengths.get(axis.id)
    if (axisLength === undefined) throw invalidInput(`Resolution level is missing axis ${axis.id}`)
    const index = selections.get(axis.id)
    if (index === undefined && axisLength !== 1) {
      throw invalidInput(`readPlane must fix non-singleton axis ${axis.id}`)
    }
    fixedIndices.push(Object.freeze({ axisId: axis.id, index: index ?? 0 }))
  }

  const horizontalLength = lengths.get(horizontal)
  const verticalLength = lengths.get(vertical)
  if (horizontalLength === undefined || verticalLength === undefined) {
    throw invalidInput('Resolution level is missing a scientific display axis')
  }
  const x = nonNegativeInteger(input.x ?? 0, 'Scientific plane x')
  const y = nonNegativeInteger(input.y ?? 0, 'Scientific plane y')
  const width = positiveInteger(input.width ?? horizontalLength - x, 'Scientific plane width')
  const height = positiveInteger(input.height ?? verticalLength - y, 'Scientific plane height')
  if (
    x > horizontalLength ||
    width > horizontalLength - x ||
    y > verticalLength ||
    height > verticalLength - y
  ) {
    throw invalidInput(
      `Region ${x},${y},${width},${height} is outside the selected resolution level of ${horizontalLength} x ${verticalLength}`,
    )
  }
  if (
    !descriptor.capabilities.regionReads &&
    (x !== 0 || y !== 0 || width !== horizontalLength || height !== verticalLength)
  ) {
    throw invalidInput('Scientific dataset does not support region reads')
  }

  if (input.signal !== undefined && !(input.signal instanceof AbortSignal)) {
    throw invalidInput('readPlane.signal must be an AbortSignal')
  }

  return Object.freeze({
    displayAxes,
    fixedIndices: Object.freeze(fixedIndices),
    resolutionLevel,
    x,
    y,
    width,
    height,
    ...(input.signal === undefined ? {} : { signal: input.signal }),
  })
}
