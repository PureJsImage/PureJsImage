import { throwIfAborted } from '../abort.ts'
import { invalidInput } from '../errors.ts'
import type {
  OperationDescriptor,
  OperationJsonObject,
  OperationJsonValue,
  OperationValidationLimits,
  OperationValidationResult,
  ParameterSchema,
} from '../operations/descriptor.ts'
import { normalizeOperationJsonObject } from '../operations/descriptor.ts'
import type {
  OperationCostEstimate,
  OperationExecutionRequest,
  OperationImplementation,
  OperationOwnedOutput,
  OperationPlanningRequest,
  OperationTileKernel,
  OperationTileKernelPlanningRequest,
  OperationTileKernelRequest,
  OperationTileRegion,
} from '../operations/provider.ts'
import type { OperationDefinition } from '../operations/registry.ts'
import { createOperationDefinition } from '../operations/registry.ts'
import { type RasterBlock, type RasterSampleType, rasterSampleBytes } from '../raster.ts'
import type {
  NormalizedScientificDatasetDescriptor,
  NormalizedScientificPlaneReadRequest,
  ScientificAxisCoordinates,
  ScientificAxisDescriptor,
  ScientificAxisIndex,
  ScientificDataset,
  ScientificPlaneReadRequest,
} from '../scientific/dataset.ts'
import {
  normalizeScientificDatasetDescriptor,
  normalizeScientificPlaneReadRequest,
  resolveScientificDescriptorAtResolutionLevel,
  resolveScientificPlaneComponents,
  supportsScientificPlaneRead,
} from '../scientific/dataset.ts'
import type {
  DirectNumericTileDataset,
  NumericArray,
  NumericSampleType,
  NumericTile,
  NumericTileReadRequest,
  NumericTileSource,
} from '../scientific/numeric-tile.ts'
import {
  allocateNumericArray,
  numericSampleBytes,
  numericTileSampleOffset,
  resolveNumericTileSource,
  validateNumericTile,
} from '../scientific/numeric-tile.ts'
import { writeRasterSample } from '../scientific/samples.ts'
import {
  jsonNoDataValue,
  noDataFields,
  type SampleNoData,
  sampleNoData,
  usableSample,
} from '../scientific/scalar-no-data.ts'
import { type AxisRegrid, derivedSpatialReference } from '../scientific/spatial-reference.ts'
import type {
  TileAddress,
  TileDatasetIdentity,
  TileRequest,
  TileRuntime,
  TileSource,
} from './tile-runtime.ts'
import {
  createDerivedTileDatasetIdentity,
  createTileDatasetIdentityForScientificDataset,
} from './tile-runtime.ts'
import { createDerivedTileSource, numericTileSourceToTileSource } from './tile-source.ts'

export const scientificDatasetValueTypeId = 'purejsimage.scientific.dataset'

export const analysisCropOperationId = 'purejsimage.analysis.crop'
export const analysisResampleOperationId = 'purejsimage.analysis.resample'
export const analysisSliceOperationId = 'purejsimage.analysis.slice'
export const analysisProjectionOperationId = 'purejsimage.analysis.projection'
export const analysisThresholdOperationId = 'purejsimage.analysis.threshold'
export const analysisGaussianBlurOperationId = 'purejsimage.analysis.gaussian-blur'
export const analysisSelectResolutionLevelOperationId =
  'purejsimage.analysis.select-resolution-level'

type ParameterRecord = Readonly<Record<string, OperationJsonValue>>

const isJsonObject = (value: OperationJsonValue): value is OperationJsonObject =>
  value !== null && typeof value === 'object' && !Array.isArray(value)

const parameterRecord = (value: OperationJsonValue): ParameterRecord => {
  if (!isJsonObject(value)) {
    throw invalidInput('Analysis operation parameters must be an object')
  }
  return value
}

const stringParameter = (value: ParameterRecord, name: string): string => {
  const entry = value[name]
  if (typeof entry !== 'string') throw invalidInput(`${name} must be a string`)
  return entry
}

const numberParameter = (value: ParameterRecord, name: string): number => {
  const entry = value[name]
  if (typeof entry !== 'number' || !Number.isFinite(entry)) {
    throw invalidInput(`${name} must be finite`)
  }
  return entry
}

const optionalNumberParameter = (value: ParameterRecord, name: string): number | undefined => {
  const entry = value[name]
  if (entry === undefined) return undefined
  if (typeof entry !== 'number' || !Number.isFinite(entry)) {
    throw invalidInput(`${name} must be finite`)
  }
  return entry
}

const stringArrayParameter = (
  value: ParameterRecord,
  name: string,
  expectedLength?: number,
): readonly string[] => {
  const entry = value[name]
  if (
    !Array.isArray(entry) ||
    (expectedLength !== undefined && entry.length !== expectedLength) ||
    entry.some((item) => typeof item !== 'string')
  ) {
    throw invalidInput(`${name} must be an array of strings`)
  }
  const result: string[] = []
  for (const item of entry) {
    if (typeof item !== 'string' || item.trim().length === 0) {
      throw invalidInput(`${name} contains an invalid axis id`)
    }
    result.push(item)
  }
  return Object.freeze(result)
}

const fixedIndicesParameter = (value: ParameterRecord): readonly ScientificAxisIndex[] => {
  const entry = value.fixedIndices
  if (!Array.isArray(entry)) throw invalidInput('fixedIndices must be an array')
  const result: ScientificAxisIndex[] = []
  const seen = new Set<string>()
  for (const item of entry) {
    if (item === null || typeof item !== 'object' || Array.isArray(item)) {
      throw invalidInput('fixedIndices entries must be objects')
    }
    const axisId = 'axisId' in item ? item.axisId : undefined
    const index = 'index' in item ? item.index : undefined
    if (
      typeof axisId !== 'string' ||
      axisId.trim().length === 0 ||
      typeof index !== 'number' ||
      !Number.isSafeInteger(index) ||
      index < 0 ||
      seen.has(axisId)
    ) {
      throw invalidInput('fixedIndices contains an invalid or duplicate entry')
    }
    seen.add(axisId)
    result.push(Object.freeze({ axisId, index }))
  }
  result.sort((left, right) => left.axisId.localeCompare(right.axisId))
  return Object.freeze(result)
}

const displayAxesParameter = (
  value: ParameterRecord,
): readonly [horizontal: string, vertical: string] => {
  const axes = stringArrayParameter(value, 'displayAxes', 2)
  const horizontal = axes[0]
  const vertical = axes[1]
  if (horizontal === undefined || vertical === undefined || horizontal === vertical) {
    throw invalidInput('displayAxes must contain two distinct axis ids')
  }
  return Object.freeze([horizontal, vertical])
}

const selectResolutionLevelParameter = (value: OperationJsonValue): number => {
  const level = parameterRecord(value).level
  if (typeof level !== 'number' || !Number.isSafeInteger(level) || level < 0) {
    throw invalidInput('level must be a non-negative safe integer')
  }
  return level
}

const objectSchema = (
  properties: Readonly<Record<string, ParameterSchema>>,
  required: readonly string[],
): ParameterSchema =>
  Object.freeze({
    type: 'object',
    properties: Object.freeze({ ...properties }),
    required: Object.freeze([...required]),
    closed: true,
  })

const axisIdSchema = Object.freeze({
  type: 'string',
  minLength: 1,
  maxLength: 4_096,
}) satisfies ParameterSchema
const positiveIntegerSchema = Object.freeze({
  type: 'integer',
  minimum: 1,
}) satisfies ParameterSchema
const nonNegativeIntegerSchema = Object.freeze({
  type: 'integer',
  minimum: 0,
}) satisfies ParameterSchema
const displayAxesSchema = Object.freeze({
  type: 'array',
  items: axisIdSchema,
  minItems: 2,
  maxItems: 2,
}) satisfies ParameterSchema
const fixedIndicesSchema = Object.freeze({
  type: 'array',
  items: Object.freeze({
    type: 'object',
    properties: Object.freeze({ axisId: axisIdSchema, index: nonNegativeIntegerSchema }),
    required: Object.freeze(['axisId', 'index']),
    closed: true,
  }),
  maxItems: 64,
}) satisfies ParameterSchema

const datasetInputPort = Object.freeze({
  name: 'dataset',
  valueType: Object.freeze({ id: scientificDatasetValueTypeId, version: 1 }),
})
const datasetOutputPort = Object.freeze({
  name: 'dataset',
  valueType: Object.freeze({ id: scientificDatasetValueTypeId, version: 1 }),
})

const semanticDefinition = (
  options: Readonly<{
    id: string
    title: string
    execution:
      | 'dataset-transform'
      | 'tile-local'
      | 'neighborhood'
      | 'reduction'
      | 'global-transform'
    reproducibility?: OperationDescriptor['reproducibility']
    parameters: ParameterSchema
    validate(parameters: OperationJsonValue): void
    infer(
      parameters: OperationJsonValue,
      input: NormalizedScientificDatasetDescriptor,
    ): NormalizedScientificDatasetDescriptor
  }>,
): OperationDefinition => {
  const base = createOperationDefinition({
    descriptor: {
      id: options.id,
      version: 1,
      title: options.title,
      category: 'scientific-analysis',
      tags: ['scientific', 'dataset'],
      inputs: [datasetInputPort],
      outputs: [datasetOutputPort],
      parameters: options.parameters,
      execution: options.execution,
      reproducibility: options.reproducibility ?? { class: 'bit-exact' },
      builtIn: true,
    },
    inferOutputShapes(request) {
      try {
        const input = datasetDescriptorFromCharacteristics(request.inputs[0])
        return Object.freeze({
          valid: true,
          issues: Object.freeze([]),
          value: Object.freeze([
            scientificDatasetCharacteristics(options.infer(request.parameters, input)),
          ]),
        })
      } catch (error) {
        return invalidOperationResult(error)
      }
    },
  })
  return Object.freeze({
    ...base,
    normalizeParameters(
      input: unknown,
      limits: Readonly<OperationValidationLimits> = {},
    ): OperationValidationResult<OperationJsonValue> {
      const result = base.normalizeParameters(input, limits)
      if (result.value === undefined) return result
      try {
        options.validate(result.value)
        return result
      } catch (error) {
        return invalidOperationResult(error)
      }
    },
  })
}

const invalidOperationResult = (error: unknown): OperationValidationResult<never> =>
  Object.freeze({
    valid: false,
    issues: Object.freeze([
      Object.freeze({
        code: 'invalid-value' as const,
        path: '',
        message: error instanceof Error ? error.message : 'Analysis operation is invalid',
      }),
    ]),
  })

const isScientificDataset = (value: unknown): value is ScientificDataset =>
  value !== null &&
  typeof value === 'object' &&
  'descriptor' in value &&
  value.descriptor !== null &&
  typeof value.descriptor === 'object' &&
  'readPlane' in value &&
  typeof value.readPlane === 'function'

const datasetInput = (request: Readonly<OperationExecutionRequest>): ScientificDataset => {
  const value = request.inputs.find(isScientificDataset)
  if (value === undefined) throw invalidInput('Analysis operation requires a ScientificDataset')
  return value
}

export const scientificDatasetCharacteristics = (
  descriptorOrDataset: NormalizedScientificDatasetDescriptor | ScientificDataset,
): OperationJsonObject => {
  const descriptor = isScientificDataset(descriptorOrDataset)
    ? descriptorOrDataset.descriptor
    : descriptorOrDataset
  return normalizeOperationJsonObject({
    kind: 'scientific-dataset',
    descriptor:
      descriptor.noDataValue === undefined
        ? descriptor
        : { ...descriptor, noDataValue: jsonNoDataValue(descriptor.noDataValue) },
  })
}

const datasetDescriptorFromCharacteristics = (
  value: OperationJsonValue | undefined,
): NormalizedScientificDatasetDescriptor => {
  if (value === undefined || !isJsonObject(value)) {
    throw invalidInput('Dataset characteristics are unavailable')
  }
  const kind = value.kind
  const descriptor = value.descriptor
  if (kind !== 'scientific-dataset' || descriptor === undefined) {
    throw invalidInput('Dataset characteristics must contain a scientific descriptor')
  }
  return normalizeScientificDatasetDescriptor(descriptor)
}

const axis = (
  descriptor: NormalizedScientificDatasetDescriptor,
  id: string,
): ScientificAxisDescriptor => {
  const result = descriptor.axes.find((entry) => entry.id === id)
  if (result === undefined) throw invalidInput(`Unknown scientific axis ${id}`)
  return result
}

const assertLevelZero = (descriptor: NormalizedScientificDatasetDescriptor): void => {
  if (descriptor.levels.length !== 1 || descriptor.levels[0]?.level !== 0) {
    throw invalidInput('Initial built-in analysis transforms require a level-zero dataset')
  }
}

const validateSelection = (
  descriptor: NormalizedScientificDatasetDescriptor,
  displayAxes: readonly [string, string],
  fixedIndices: readonly ScientificAxisIndex[],
  reductionAxis?: string,
): void => {
  axis(descriptor, displayAxes[0])
  axis(descriptor, displayAxes[1])
  if (!supportsScientificPlaneRead(descriptor, displayAxes)) {
    throw invalidInput(
      `Scientific dataset does not support display axes ${displayAxes[0]}/${displayAxes[1]}`,
    )
  }
  const selected = new Set(displayAxes)
  if (reductionAxis !== undefined) {
    if (axis(descriptor, reductionAxis).entries?.some(({ conversion }) => conversion))
      throw invalidInput(
        `Samples along axis ${reductionAxis} follow different rules, so they cannot be combined`,
      )
    if (selected.has(reductionAxis))
      throw invalidInput('Reduction axis must differ from display axes')
    selected.add(reductionAxis)
  }
  for (const entry of fixedIndices) {
    const selectedAxis = axis(descriptor, entry.axisId)
    if (selected.has(entry.axisId))
      throw invalidInput(`Axis ${entry.axisId} is on display already or is given twice`)
    if (entry.index >= selectedAxis.length)
      throw invalidInput(
        `Index ${entry.index} of axis ${entry.axisId} does not exist. Use 0 through ${selectedAxis.length - 1}.`,
      )
    selected.add(entry.axisId)
  }
  if (selected.size !== descriptor.axes.length) {
    throw invalidInput('Every non-display axis must have exactly one fixed index')
  }
}

const coordinateSubset = (
  coordinates: ScientificAxisCoordinates,
  start: number,
  length: number,
): ScientificAxisCoordinates => {
  if (coordinates.type === 'index')
    return start === 0 ? coordinates : Object.freeze({ type: 'linear', origin: start, step: 1 })
  if (coordinates.type === 'linear') {
    return Object.freeze({
      type: 'linear',
      origin: coordinates.origin + start * coordinates.step,
      step: coordinates.step,
    })
  }
  if (coordinates.type === 'labels') {
    return Object.freeze({
      type: 'labels',
      values: Object.freeze(coordinates.values.slice(start, start + length)),
    })
  }
  return Object.freeze({
    type: 'lookup',
    values: Object.freeze(coordinates.values.slice(start, start + length)),
  })
}

// An index axis numbers the source samples. Once samples move, those numbers become linear
// coordinates. They are positions, not distances, so a unit or calibration would be false.
const movedAxis = (
  source: ScientificAxisDescriptor,
  length: number,
  coordinates: ScientificAxisCoordinates,
  entries: ScientificAxisDescriptor['entries'],
): ScientificAxisDescriptor => {
  const { unit, calibration, entries: _entries, ...identity } = source
  const calibrated = source.coordinates.type !== 'index' || coordinates.type === 'index'
  return Object.freeze({
    ...identity,
    length,
    coordinates,
    ...(calibrated && unit !== undefined ? { unit } : {}),
    ...(calibrated && calibration !== undefined ? { calibration } : {}),
    ...(entries === undefined ? {} : { entries: Object.freeze(entries) }),
  })
}

const croppedAxis = (
  source: ScientificAxisDescriptor,
  start: number,
  length: number,
): ScientificAxisDescriptor =>
  movedAxis(
    source,
    length,
    coordinateSubset(source.coordinates, start, length),
    source.entries?.slice(start, start + length),
  )

const levelZero = (axes: readonly ScientificAxisDescriptor[]) => [
  { level: 0, axisLengths: axes.map(({ id, length }) => ({ axisId: id, length })) },
]

interface CropParameters {
  readonly displayAxes: readonly [string, string]
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

const cropParameters = (value: OperationJsonValue): CropParameters => {
  const parameters = parameterRecord(value)
  return Object.freeze({
    displayAxes: displayAxesParameter(parameters),
    x: numberParameter(parameters, 'x'),
    y: numberParameter(parameters, 'y'),
    width: numberParameter(parameters, 'width'),
    height: numberParameter(parameters, 'height'),
  })
}

const inferCropDescriptor = (
  source: NormalizedScientificDatasetDescriptor,
  parameters: CropParameters,
): NormalizedScientificDatasetDescriptor => {
  assertLevelZero(source)
  const horizontal = axis(source, parameters.displayAxes[0])
  const vertical = axis(source, parameters.displayAxes[1])
  if (
    !Number.isSafeInteger(parameters.x) ||
    !Number.isSafeInteger(parameters.y) ||
    !Number.isSafeInteger(parameters.width) ||
    !Number.isSafeInteger(parameters.height) ||
    parameters.x < 0 ||
    parameters.y < 0 ||
    parameters.width < 1 ||
    parameters.height < 1 ||
    parameters.x + parameters.width > horizontal.length ||
    parameters.y + parameters.height > vertical.length
  ) {
    throw invalidInput('Crop region is outside the selected axes')
  }
  const axes = source.axes.map((entry) => {
    if (entry.id === horizontal.id) return croppedAxis(entry, parameters.x, parameters.width)
    if (entry.id === vertical.id) return croppedAxis(entry, parameters.y, parameters.height)
    return entry
  })
  return normalizeScientificDatasetDescriptor({
    ...source,
    axes,
    levels: levelZero(axes),
    spatialReference: derivedSpatialReference(source, axes, {
      keepNoData: true,
      regrid: new Map([
        [horizontal.id, { start: parameters.x, scale: 1 }],
        [vertical.id, { start: parameters.y, scale: 1 }],
      ]),
    }),
    metadata: {
      ...(source.metadata ?? {}),
      analysisOperation: analysisCropOperationId,
      cropAxes: parameters.displayAxes,
      cropRegion: [parameters.x, parameters.y, parameters.width, parameters.height],
    },
  })
}

interface SliceParameters {
  readonly displayAxes: readonly [string, string]
  readonly fixedIndices: readonly ScientificAxisIndex[]
}

const sliceParameters = (value: OperationJsonValue): SliceParameters => {
  const parameters = parameterRecord(value)
  return Object.freeze({
    displayAxes: displayAxesParameter(parameters),
    fixedIndices: fixedIndicesParameter(parameters),
  })
}

const twoDimensionalDescriptor = (
  source: NormalizedScientificDatasetDescriptor,
  { displayAxes, fixedIndices }: SliceParameters,
  sampleType: RasterSampleType,
  operation: string,
  keepNoData: boolean,
): NormalizedScientificDatasetDescriptor => {
  assertLevelZero(source)
  const axes = displayAxes.map((id) => axis(source, id))
  return normalizeScientificDatasetDescriptor({
    schemaVersion: 1,
    axes,
    sampleType,
    components: resolveScientificPlaneComponents(source, fixedIndices),
    levels: levelZero(axes),
    ...(keepNoData ? noDataFields(source) : {}),
    spatialReference: derivedSpatialReference(source, axes, { keepNoData }),
    metadata: { ...(source.metadata ?? {}), analysisOperation: operation },
    capabilities: {
      regionReads: true,
      resolutionLevels: false,
      planeReads: { kind: 'ordered-axis-pairs', pairs: [displayAxes] },
    },
  })
}

const inferSliceDescriptor = (
  source: NormalizedScientificDatasetDescriptor,
  parameters: SliceParameters,
): NormalizedScientificDatasetDescriptor => {
  validateSelection(source, parameters.displayAxes, parameters.fixedIndices)
  return twoDimensionalDescriptor(
    source,
    parameters,
    source.sampleType,
    analysisSliceOperationId,
    true,
  )
}

type ResampleKernel = 'nearest' | 'bilinear'
type ResampleOutputType = 'preserve' | 'float32' | 'float64'

interface ResampleParameters {
  readonly displayAxes: readonly [string, string]
  readonly fixedIndices: readonly ScientificAxisIndex[]
  readonly width: number
  readonly height: number
  readonly kernel: ResampleKernel
  readonly outputSampleType: ResampleOutputType
  readonly invalidPolicy: 'propagate' | 'ignore'
}

const resampleParameters = (
  value: OperationJsonValue,
  source?: NormalizedScientificDatasetDescriptor,
): ResampleParameters => {
  const parameters = parameterRecord(value)
  const displayAxes = displayAxesParameter(parameters)
  const fixedIndices = fixedIndicesParameter(parameters)
  const kernel = stringParameter(parameters, 'kernel')
  if (kernel !== 'nearest' && kernel !== 'bilinear')
    throw invalidInput('Unsupported resample kernel')
  const explicitWidth = optionalNumberParameter(parameters, 'width')
  const explicitHeight = optionalNumberParameter(parameters, 'height')
  const scaleX = optionalNumberParameter(parameters, 'scaleX')
  const scaleY = optionalNumberParameter(parameters, 'scaleY')
  if (
    (explicitWidth === undefined) === (scaleX === undefined) ||
    (explicitHeight === undefined) === (scaleY === undefined)
  ) {
    throw invalidInput('Resample requires exactly one width/scaleX and one height/scaleY')
  }
  let width = explicitWidth
  let height = explicitHeight
  if (source !== undefined) {
    if (width === undefined)
      width = Math.max(1, Math.round(axis(source, displayAxes[0]).length * (scaleX ?? 0)))
    if (height === undefined)
      height = Math.max(1, Math.round(axis(source, displayAxes[1]).length * (scaleY ?? 0)))
  }
  if (width === undefined || height === undefined) {
    if (!(scaleX !== undefined && scaleX > 0 && scaleY !== undefined && scaleY > 0)) {
      throw invalidInput('Resample scales must be positive')
    }
    width = 1
    height = 1
  }
  if (!Number.isSafeInteger(width) || width < 1 || !Number.isSafeInteger(height) || height < 1) {
    throw invalidInput('Resample output dimensions must be positive safe integers')
  }
  const requested = parameters.outputSampleType
  const outputSampleType =
    requested === undefined ? (kernel === 'bilinear' ? 'float32' : 'preserve') : requested
  if (
    outputSampleType !== 'preserve' &&
    outputSampleType !== 'float32' &&
    outputSampleType !== 'float64'
  ) {
    throw invalidInput('Unsupported resample output sample type')
  }
  if (kernel === 'bilinear' && outputSampleType === 'preserve') {
    throw invalidInput('Bilinear resampling requires float32 or float64 output')
  }
  const invalidPolicy = stringParameter(parameters, 'invalidPolicy')
  if (invalidPolicy !== 'propagate' && invalidPolicy !== 'ignore')
    throw invalidInput('Unsupported resample invalid policy')
  if (source !== undefined) validateSelection(source, displayAxes, fixedIndices)
  return Object.freeze({
    displayAxes,
    fixedIndices,
    width,
    height,
    kernel,
    outputSampleType,
    invalidPolicy,
  })
}

const resampledCoordinates = (
  source: ScientificAxisDescriptor,
  outputLength: number,
  kernel: ResampleKernel,
): ScientificAxisCoordinates => {
  const scale = source.length / outputLength
  if (source.coordinates.type === 'index') {
    return Object.freeze({ type: 'linear', origin: scale * 0.5 - 0.5, step: scale })
  }
  if (source.coordinates.type === 'linear') {
    return Object.freeze({
      type: 'linear',
      origin: source.coordinates.origin + (scale * 0.5 - 0.5) * source.coordinates.step,
      step: source.coordinates.step * scale,
    })
  }
  if (source.coordinates.type === 'labels') {
    if (kernel !== 'nearest')
      throw invalidInput('Bilinear resampling cannot interpolate label coordinates')
    const values: string[] = []
    for (let index = 0; index < outputLength; index += 1) {
      const sourceIndex = Math.min(source.length - 1, Math.floor((index + 0.5) * scale))
      values.push(source.coordinates.values[sourceIndex] ?? '')
    }
    return Object.freeze({ type: 'labels', values: Object.freeze(values) })
  }
  const values: number[] = []
  for (let index = 0; index < outputLength; index += 1) {
    const position = (index + 0.5) * scale - 0.5
    const low = Math.max(0, Math.min(source.length - 1, Math.floor(position)))
    const high = Math.max(0, Math.min(source.length - 1, low + 1))
    const weight = Math.max(0, Math.min(1, position - Math.floor(position)))
    const first = source.coordinates.values[low] ?? Number.NaN
    const second = source.coordinates.values[high] ?? first
    values.push(
      kernel === 'nearest'
        ? (source.coordinates.values[
            Math.min(source.length - 1, Math.floor((index + 0.5) * scale))
          ] ?? Number.NaN)
        : first + (second - first) * weight,
    )
  }
  return Object.freeze({ type: 'lookup', values: Object.freeze(values) })
}

const outputRasterSampleType = (
  source: RasterSampleType,
  output: ResampleOutputType,
): RasterSampleType => (output === 'preserve' ? source : output)

const inferResampleDescriptor = (
  source: NormalizedScientificDatasetDescriptor,
  value: OperationJsonValue,
): NormalizedScientificDatasetDescriptor => {
  assertLevelZero(source)
  const parameters = resampleParameters(value, source)
  const [horizontalId, verticalId] = parameters.displayAxes
  const regrid = new Map<string, AxisRegrid>()
  const axes = parameters.displayAxes.map((id, index) => {
    const entry = axis(source, id)
    const length = index === 0 ? parameters.width : parameters.height
    if (length === entry.length) return entry
    regrid.set(id, { start: 0, scale: entry.length / length })
    return movedAxis(
      entry,
      length,
      resampledCoordinates(entry, length, parameters.kernel),
      entry.entries &&
        Array.from({ length }, (_, index) => {
          const sourceIndex = Math.min(
            entry.length - 1,
            Math.floor(((index + 0.5) * entry.length) / length),
          )
          return entry.entries?.[sourceIndex] ?? {}
        }),
    )
  })
  const keepNoData = parameters.outputSampleType === 'preserve'
  const sampleType = outputRasterSampleType(source.sampleType, parameters.outputSampleType)
  return normalizeScientificDatasetDescriptor({
    schemaVersion: 1,
    axes,
    sampleType,
    components: resolveScientificPlaneComponents(source, parameters.fixedIndices),
    levels: levelZero(axes),
    ...(keepNoData ? noDataFields(source) : {}),
    spatialReference: derivedSpatialReference(source, axes, { keepNoData, regrid }),
    metadata: {
      ...(source.metadata ?? {}),
      analysisOperation: analysisResampleOperationId,
      resampleKernel: parameters.kernel,
      resampleInvalidPolicy: parameters.invalidPolicy,
      sourceAxisLengths: [axis(source, horizontalId).length, axis(source, verticalId).length],
    },
    capabilities: {
      regionReads: true,
      resolutionLevels: false,
      planeReads: { kind: 'ordered-axis-pairs', pairs: [parameters.displayAxes] },
    },
  })
}

type ProjectionMode = 'max' | 'min' | 'mean'
type ProjectionInvalidPolicy = 'ignore' | 'propagate'

interface ProjectionParameters extends SliceParameters {
  readonly reductionAxis: string
  readonly mode: ProjectionMode
  readonly invalidPolicy: ProjectionInvalidPolicy
  readonly outputSampleType: 'preserve' | 'float32' | 'float64'
}

const projectionParameters = (
  value: OperationJsonValue,
  source?: NormalizedScientificDatasetDescriptor,
): ProjectionParameters => {
  const parameters = parameterRecord(value)
  const mode = stringParameter(parameters, 'mode')
  if (mode !== 'max' && mode !== 'min' && mode !== 'mean')
    throw invalidInput('Unsupported projection mode')
  const invalidPolicy = stringParameter(parameters, 'invalidPolicy')
  if (invalidPolicy !== 'ignore' && invalidPolicy !== 'propagate')
    throw invalidInput('Unsupported projection invalid policy')
  const requested = parameters.outputSampleType
  const outputSampleType =
    requested === undefined ? (mode === 'mean' ? 'float64' : 'preserve') : requested
  if (
    outputSampleType !== 'preserve' &&
    outputSampleType !== 'float32' &&
    outputSampleType !== 'float64'
  ) {
    throw invalidInput('Unsupported projection output sample type')
  }
  if (mode === 'mean' && outputSampleType === 'preserve') {
    throw invalidInput('Mean projection requires float32 or float64 output')
  }
  const result = Object.freeze({
    displayAxes: displayAxesParameter(parameters),
    fixedIndices: fixedIndicesParameter(parameters),
    reductionAxis: stringParameter(parameters, 'reductionAxis'),
    mode,
    invalidPolicy,
    outputSampleType,
  })
  if (source !== undefined)
    validateSelection(source, result.displayAxes, result.fixedIndices, result.reductionAxis)
  return result
}

const inferProjectionDescriptor = (
  source: NormalizedScientificDatasetDescriptor,
  value: OperationJsonValue,
): NormalizedScientificDatasetDescriptor => {
  const parameters = projectionParameters(value, source)
  return twoDimensionalDescriptor(
    source,
    parameters,
    outputRasterSampleType(source.sampleType, parameters.outputSampleType),
    analysisProjectionOperationId,
    parameters.outputSampleType === 'preserve',
  )
}

type ThresholdMode =
  | 'greater-than'
  | 'greater-or-equal'
  | 'less-than'
  | 'less-or-equal'
  | 'inside'
  | 'outside'

interface ThresholdParameters {
  readonly component: number
  readonly mode: ThresholdMode
  readonly threshold?: number
  readonly minimum?: number
  readonly maximum?: number
  readonly invalidOutput: 0 | 1
}

const thresholdParameters = (
  value: OperationJsonValue,
  source?: NormalizedScientificDatasetDescriptor,
): ThresholdParameters => {
  const parameters = parameterRecord(value)
  const component = optionalNumberParameter(parameters, 'component') ?? 0
  if (!Number.isSafeInteger(component) || component < 0) {
    throw invalidInput('Threshold component must be a non-negative safe integer')
  }
  const mode = stringParameter(parameters, 'mode')
  if (
    mode !== 'greater-than' &&
    mode !== 'greater-or-equal' &&
    mode !== 'less-than' &&
    mode !== 'less-or-equal' &&
    mode !== 'inside' &&
    mode !== 'outside'
  ) {
    throw invalidInput('Unsupported threshold comparison mode')
  }
  const threshold = optionalNumberParameter(parameters, 'threshold')
  const minimum = optionalNumberParameter(parameters, 'minimum')
  const maximum = optionalNumberParameter(parameters, 'maximum')
  if (mode === 'inside' || mode === 'outside') {
    if (minimum === undefined || maximum === undefined || minimum > maximum) {
      throw invalidInput('Range threshold requires ordered minimum and maximum values')
    }
  } else if (threshold === undefined) {
    throw invalidInput('Threshold comparison requires a threshold value')
  }
  const invalidOutput = numberParameter(parameters, 'invalidOutput')
  if (invalidOutput !== 0 && invalidOutput !== 1)
    throw invalidInput('invalidOutput must be zero or one')
  if (source !== undefined) {
    assertLevelZero(source)
    if (component >= source.components.length)
      throw invalidInput('Threshold component is unavailable')
    if (source.sampleType === 'uint64' || source.sampleType === 'int64') {
      const unsigned = source.sampleType === 'uint64'
      for (const boundary of [threshold, minimum, maximum]) {
        if (
          boundary !== undefined &&
          (!Number.isSafeInteger(boundary) || (unsigned && boundary < 0))
        ) {
          throw invalidInput(
            `${source.sampleType} threshold boundaries must be ${unsigned ? 'non-negative ' : ''}safe integers`,
          )
        }
      }
    }
  }
  return Object.freeze({
    component,
    mode,
    ...(threshold === undefined ? {} : { threshold }),
    ...(minimum === undefined ? {} : { minimum }),
    ...(maximum === undefined ? {} : { maximum }),
    invalidOutput,
  })
}

const inferThresholdDescriptor = (
  source: NormalizedScientificDatasetDescriptor,
  value: OperationJsonValue,
): NormalizedScientificDatasetDescriptor => {
  thresholdParameters(value, source)
  return normalizeScientificDatasetDescriptor({
    ...source,
    levels: levelZero(source.axes),
    spatialReference: derivedSpatialReference(source, source.axes, { keepNoData: false }),
    sampleType: 'uint8',
    components: [{ id: 'mask', name: 'Threshold mask', kind: 'scalar' }],
    metadata: {
      ...(source.metadata ?? {}),
      analysisOperation: analysisThresholdOperationId,
      maskFalseValue: 0,
      maskTrueValue: 1,
      sourceComponent: thresholdParameters(value, source).component,
    },
    noDataValue: undefined,
    noDataRange: undefined,
    otherNoDataValues: undefined,
    validRange: undefined,
  })
}

type GaussianBoundaryMode = 'clamp' | 'mirror' | 'constant'
type GaussianInvalidPolicy = 'propagate' | 'ignore'

interface GaussianBlurParameters {
  readonly displayAxes: readonly [string, string]
  readonly fixedIndices: readonly ScientificAxisIndex[]
  readonly component: number
  readonly sigma: number
  readonly radius: number
  readonly boundary: GaussianBoundaryMode
  readonly constantValue: number
  readonly invalidPolicy: GaussianInvalidPolicy
}

const gaussianBlurParameters = (
  value: OperationJsonValue,
  source?: NormalizedScientificDatasetDescriptor,
): GaussianBlurParameters => {
  const parameters = parameterRecord(value)
  const component = numberParameter(parameters, 'component')
  if (!Number.isSafeInteger(component) || component < 0)
    throw invalidInput('Gaussian blur component must be a non-negative integer')
  const sigma = numberParameter(parameters, 'sigma')
  if (!(sigma > 0) || sigma > 64) throw invalidInput('Gaussian blur sigma must be in (0, 64]')
  const boundary = stringParameter(parameters, 'boundary')
  if (boundary !== 'clamp' && boundary !== 'mirror' && boundary !== 'constant')
    throw invalidInput('Unsupported Gaussian blur boundary mode')
  const invalidPolicy = stringParameter(parameters, 'invalidPolicy')
  if (invalidPolicy !== 'propagate' && invalidPolicy !== 'ignore')
    throw invalidInput('Unsupported Gaussian blur invalid policy')
  const result = Object.freeze({
    displayAxes: displayAxesParameter(parameters),
    fixedIndices: fixedIndicesParameter(parameters),
    component,
    sigma,
    radius: Math.ceil(3 * sigma),
    boundary,
    constantValue: numberParameter(parameters, 'constantValue'),
    invalidPolicy,
  })
  if (source !== undefined) {
    assertLevelZero(source)
    validateSelection(source, result.displayAxes, result.fixedIndices)
    if (result.component >= source.components.length)
      throw invalidInput('Gaussian blur component is unavailable')
  }
  return result
}

const inferGaussianBlurDescriptor = (
  source: NormalizedScientificDatasetDescriptor,
  value: OperationJsonValue,
): NormalizedScientificDatasetDescriptor => {
  const parameters = gaussianBlurParameters(value, source)
  const plane = twoDimensionalDescriptor(
    source,
    parameters,
    'float32',
    analysisGaussianBlurOperationId,
    false,
  )
  const component = plane.components[parameters.component]
  if (component === undefined) throw invalidInput('Gaussian blur component is unavailable')
  return normalizeScientificDatasetDescriptor({
    ...plane,
    components: [component],
    metadata: {
      ...plane.metadata,
      gaussianSigmaPixels: parameters.sigma,
      gaussianRadiusPixels: parameters.radius,
      gaussianBoundary: parameters.boundary,
      gaussianInvalidPolicy: parameters.invalidPolicy,
    },
  })
}

export const analysisDatasetOperationDefinitions: readonly OperationDefinition[] = Object.freeze([
  semanticDefinition({
    id: analysisSelectResolutionLevelOperationId,
    title: 'Select scientific resolution level',
    execution: 'dataset-transform',
    parameters: objectSchema({ level: nonNegativeIntegerSchema }, ['level']),
    validate: (value) => {
      selectResolutionLevelParameter(value)
    },
    infer: (value, input) =>
      resolveScientificDescriptorAtResolutionLevel(input, selectResolutionLevelParameter(value)),
  }),
  semanticDefinition({
    id: analysisCropOperationId,
    title: 'Crop scientific dataset',
    execution: 'dataset-transform',
    parameters: objectSchema(
      {
        displayAxes: displayAxesSchema,
        x: nonNegativeIntegerSchema,
        y: nonNegativeIntegerSchema,
        width: positiveIntegerSchema,
        height: positiveIntegerSchema,
      },
      ['displayAxes', 'x', 'y', 'width', 'height'],
    ),
    validate: (value) => {
      cropParameters(value)
    },
    infer: (value, input) => inferCropDescriptor(input, cropParameters(value)),
  }),
  semanticDefinition({
    id: analysisResampleOperationId,
    title: 'Resample scientific dataset',
    execution: 'neighborhood',
    reproducibility: { class: 'tolerance-based', absolute: 1e-6, relative: 1e-6 },
    parameters: objectSchema(
      {
        displayAxes: displayAxesSchema,
        fixedIndices: fixedIndicesSchema,
        width: positiveIntegerSchema,
        height: positiveIntegerSchema,
        scaleX: Object.freeze({
          type: 'number',
          minimum: 0,
          exclusiveMinimum: true,
          finiteOnly: true,
        }),
        scaleY: Object.freeze({
          type: 'number',
          minimum: 0,
          exclusiveMinimum: true,
          finiteOnly: true,
        }),
        kernel: Object.freeze({
          type: 'enum',
          values: ['nearest', 'bilinear'],
          default: 'nearest',
        }),
        outputSampleType: Object.freeze({
          type: 'enum',
          values: ['preserve', 'float32', 'float64'],
        }),
        invalidPolicy: Object.freeze({
          type: 'enum',
          values: ['propagate', 'ignore'],
          default: 'propagate',
        }),
      },
      ['displayAxes', 'fixedIndices'],
    ),
    validate: (value) => {
      resampleParameters(value)
    },
    infer: (value, input) => inferResampleDescriptor(input, value),
  }),
  semanticDefinition({
    id: analysisSliceOperationId,
    title: 'Slice scientific dataset',
    execution: 'dataset-transform',
    parameters: objectSchema({ displayAxes: displayAxesSchema, fixedIndices: fixedIndicesSchema }, [
      'displayAxes',
      'fixedIndices',
    ]),
    validate: (value) => {
      sliceParameters(value)
    },
    infer: (value, input) => inferSliceDescriptor(input, sliceParameters(value)),
  }),
  semanticDefinition({
    id: analysisProjectionOperationId,
    title: 'Project scientific dataset',
    execution: 'reduction',
    reproducibility: { class: 'tolerance-based', absolute: 1e-12, relative: 1e-12 },
    parameters: objectSchema(
      {
        displayAxes: displayAxesSchema,
        fixedIndices: fixedIndicesSchema,
        reductionAxis: axisIdSchema,
        mode: Object.freeze({ type: 'enum', values: ['max', 'min', 'mean'] }),
        invalidPolicy: Object.freeze({
          type: 'enum',
          values: ['ignore', 'propagate'],
          default: 'ignore',
        }),
        outputSampleType: Object.freeze({
          type: 'enum',
          values: ['preserve', 'float32', 'float64'],
        }),
      },
      ['displayAxes', 'fixedIndices', 'reductionAxis', 'mode'],
    ),
    validate: (value) => {
      projectionParameters(value)
    },
    infer: (value, input) => inferProjectionDescriptor(input, value),
  }),
  semanticDefinition({
    id: analysisThresholdOperationId,
    title: 'Threshold scientific dataset',
    execution: 'tile-local',
    parameters: objectSchema(
      {
        mode: Object.freeze({
          type: 'enum',
          values: [
            'greater-than',
            'greater-or-equal',
            'less-than',
            'less-or-equal',
            'inside',
            'outside',
          ],
        }),
        component: Object.freeze({ type: 'integer', minimum: 0, default: 0 }),
        threshold: Object.freeze({ type: 'number', finiteOnly: true }),
        minimum: Object.freeze({ type: 'number', finiteOnly: true }),
        maximum: Object.freeze({ type: 'number', finiteOnly: true }),
        invalidOutput: Object.freeze({ type: 'enum', values: [0, 1], default: 0 }),
      },
      ['mode'],
    ),
    validate: (value) => {
      thresholdParameters(value)
    },
    infer: (value, input) => inferThresholdDescriptor(input, value),
  }),
  semanticDefinition({
    id: analysisGaussianBlurOperationId,
    title: 'Gaussian blur scientific dataset',
    execution: 'neighborhood',
    reproducibility: { class: 'tolerance-based', absolute: 1e-5, relative: 1e-6 },
    parameters: objectSchema(
      {
        displayAxes: displayAxesSchema,
        fixedIndices: fixedIndicesSchema,
        component: Object.freeze({ type: 'integer', minimum: 0, default: 0 }),
        sigma: Object.freeze({
          type: 'number',
          minimum: 0,
          maximum: 64,
          exclusiveMinimum: true,
          finiteOnly: true,
        }),
        boundary: Object.freeze({
          type: 'enum',
          values: ['clamp', 'mirror', 'constant'],
          default: 'clamp',
        }),
        constantValue: Object.freeze({ type: 'number', finiteOnly: true, default: 0 }),
        invalidPolicy: Object.freeze({
          type: 'enum',
          values: ['propagate', 'ignore'],
          default: 'propagate',
        }),
      },
      ['displayAxes', 'fixedIndices', 'sigma'],
    ),
    validate: (value) => {
      gaussianBlurParameters(value)
    },
    infer: (value, input) => inferGaussianBlurDescriptor(input, value),
  }),
])

const numericSampleType = (sampleType: RasterSampleType): NumericSampleType =>
  sampleType === 'float16' ? 'float32' : sampleType

const isBigIntArray = (data: NumericArray): data is BigUint64Array | BigInt64Array =>
  data instanceof BigUint64Array || data instanceof BigInt64Array

const numericValue = (
  tile: NumericTile,
  x: number,
  y: number,
  component: number,
): number | bigint => {
  const value = tile.data[numericTileSampleOffset(tile, x, y, component)]
  return value ?? (isBigIntArray(tile.data) ? 0n : 0)
}

const exactNumber = (value: bigint): number => {
  const result = Number(value)
  if (!Number.isSafeInteger(result))
    throw invalidInput('64-bit value exceeds exact numeric conversion')
  return result
}

const setNumericValue = (data: NumericArray, index: number, value: number | bigint): void => {
  if (isBigIntArray(data)) {
    if (typeof value !== 'bigint') throw invalidInput('Expected an exact 64-bit value')
    data[index] = value
    return
  }
  data[index] = typeof value === 'number' ? value : exactNumber(value)
}

const packedTile = (
  request: Readonly<{
    readonly x: number
    readonly y: number
    readonly width: number
    readonly height: number
  }>,
  sampleType: NumericSampleType,
  components: number,
  maxTileBytes: number,
): NumericTile => {
  const elements = request.width * request.height * components
  if (!Number.isSafeInteger(elements)) throw invalidInput('Numeric output tile is too large')
  if (elements * numericSampleBytes(sampleType) > maxTileBytes) {
    throw invalidInput('Analysis output tile exceeds maxTileBytes')
  }
  const data = allocateNumericArray(sampleType, elements)
  return Object.freeze({
    x: request.x,
    y: request.y,
    width: request.width,
    height: request.height,
    sampleType,
    componentCount: components,
    layout: 'interleaved' as const,
    rowStrideElements: request.width * components,
    data,
    release() {},
  })
}

/** Derived datasets declare interleaved tiles. A reader or direct source may emit planar ones. */
const interleavedTile = (tile: NumericTile, maxTileBytes: number): NumericTile => {
  if (tile.layout === 'interleaved') return tile
  if (tile.componentCount === 1) {
    const { planeStrideElements: _planeStrideElements, ...plane } = tile
    return Object.freeze({ ...plane, layout: 'interleaved' as const })
  }
  try {
    const output = packedTile(tile, tile.sampleType, tile.componentCount, maxTileBytes)
    let index = 0
    for (let y = 0; y < tile.height; y += 1) {
      for (let x = 0; x < tile.width; x += 1) {
        for (let component = 0; component < tile.componentCount; component += 1) {
          setNumericValue(output.data, index, numericValue(tile, x, y, component))
          index += 1
        }
      }
    }
    return output
  } finally {
    tile.release()
  }
}

const writeTileSample = (
  view: DataView,
  offset: number,
  sampleType: RasterSampleType,
  value: number | bigint,
): void => {
  if (sampleType === 'uint64' || sampleType === 'int64') {
    if (typeof value === 'number' && !Number.isSafeInteger(value))
      throw invalidInput(`Invalid ${sampleType} output sample`)
    const exact = BigInt(value)
    if (sampleType === 'int64') view.setBigInt64(offset, exact, false)
    else if (exact < 0n) throw invalidInput('Invalid uint64 output sample')
    else view.setBigUint64(offset, exact, false)
    return
  }
  writeRasterSample(
    view,
    offset,
    sampleType,
    typeof value === 'number' ? value : exactNumber(value),
  )
}

const tileToRasterBlock = (tile: NumericTile, sampleType: RasterSampleType): RasterBlock => {
  validateNumericTile(tile)
  const bytes = rasterSampleBytes(sampleType)
  const stride = tile.width * tile.componentCount * bytes
  const data = new Uint8Array(stride * tile.height)
  const view = new DataView(data.buffer)
  for (let y = 0; y < tile.height; y += 1) {
    for (let x = 0; x < tile.width; x += 1) {
      for (let component = 0; component < tile.componentCount; component += 1) {
        const offset = y * stride + (x * tile.componentCount + component) * bytes
        writeTileSample(view, offset, sampleType, numericValue(tile, x, y, component))
      }
    }
  }
  return Object.freeze({
    x: tile.x,
    y: tile.y,
    width: tile.width,
    height: tile.height,
    stride,
    format: Object.freeze({ sampleType, channels: tile.componentCount, planar: false }),
    data,
  })
}

type TileReader = (request: NormalizedScientificPlaneReadRequest) => Promise<NumericTile>

const analysisTileDatasetIdentity = Symbol('purejsimage.analysis.tile-dataset-identity')

interface TileIdentifiedScientificDataset extends ScientificDataset {
  readonly [analysisTileDatasetIdentity]: TileDatasetIdentity
}

const attachedTileDatasetIdentity = (
  dataset: ScientificDataset,
): TileDatasetIdentity | undefined =>
  analysisTileDatasetIdentity in dataset
    ? (dataset as TileIdentifiedScientificDataset)[analysisTileDatasetIdentity]
    : undefined

const operationDataset = (
  descriptor: NormalizedScientificDatasetDescriptor,
  readTile: TileReader,
  tileWidth: number,
  tileHeight: number,
  identity: TileDatasetIdentity,
): DirectNumericTileDataset => {
  const nativeType = numericSampleType(descriptor.sampleType)
  const source: NumericTileSource = Object.freeze({
    descriptor,
    directSemantics: Object.freeze({
      sourceSampleType: descriptor.sampleType,
      nativeSampleType: nativeType,
      componentCount: descriptor.components.length,
      layout: 'interleaved' as const,
      supportedTargetSampleTypes: Object.freeze([nativeType]),
    }),
    async *readNumericTiles({
      targetSampleType,
      ...plane
    }: Readonly<NumericTileReadRequest>): AsyncGenerator<NumericTile> {
      const request = normalizeScientificPlaneReadRequest(descriptor, plane)
      if (targetSampleType !== undefined && targetSampleType !== nativeType) {
        throw invalidInput(`Derived dataset supports native ${nativeType} tiles only`)
      }
      for (let y = request.y; y < request.y + request.height; y += tileHeight) {
        const height = Math.min(tileHeight, request.y + request.height - y)
        for (let x = request.x; x < request.x + request.width; x += tileWidth) {
          throwIfAborted(request.signal)
          const width = Math.min(tileWidth, request.x + request.width - x)
          yield await readTile(Object.freeze({ ...request, x, y, width, height }))
        }
      }
    },
  })
  const dataset = {
    descriptor,
    numericTileSource: source,
    async *readPlane(input: Readonly<ScientificPlaneReadRequest>): AsyncGenerator<RasterBlock> {
      for await (const tile of source.readNumericTiles(input)) {
        try {
          yield tileToRasterBlock(tile, descriptor.sampleType)
        } finally {
          tile.release()
        }
      }
    },
  }
  Object.defineProperty(dataset, analysisTileDatasetIdentity, {
    value: identity,
    enumerable: false,
  })
  return Object.freeze(dataset)
}

const selectedResolutionDataset = (
  source: ScientificDataset,
  value: OperationJsonValue,
  identity: TileDatasetIdentity,
): ScientificDataset => {
  const selectedLevel = selectResolutionLevelParameter(value)
  const descriptor = resolveScientificDescriptorAtResolutionLevel(source.descriptor, selectedLevel)
  const dataset = {
    descriptor,
    async *readPlane(input: Readonly<ScientificPlaneReadRequest>): AsyncGenerator<RasterBlock> {
      const request = normalizeScientificPlaneReadRequest(descriptor, input)
      yield* source.readPlane({
        ...request,
        resolutionLevel: selectedLevel,
      })
    },
  }
  Object.defineProperty(dataset, analysisTileDatasetIdentity, {
    value: identity,
    enumerable: false,
  })
  return Object.freeze(dataset)
}

const providerDerivedDataset = (
  source: ScientificDataset,
  descriptor: NormalizedScientificDatasetDescriptor,
  definition: OperationDefinition,
  request: Readonly<OperationExecutionRequest>,
  context: AnalysisDatasetOperationContext,
  identity: TileDatasetIdentity,
): ScientificDataset => {
  if (identity.semantic.kind !== 'derived-dataset') {
    throw invalidInput('Provider-derived dataset requires a derived semantic identity')
  }
  if (request.selection === undefined) {
    throw invalidInput('Provider-derived dataset requires its prepared provider selection')
  }
  const derivedSource = createDerivedTileSource({
    runtime: context.runtime,
    source: context.source(source),
    sourceDescriptor: source.descriptor,
    sourceIdentity: context.identity(source),
    descriptor,
    operation: definition,
    selection: request.selection,
    parameters: request.parameters,
    nodeSemanticHash: identity.semantic.sha256,
    executionFingerprint: identity.semantic.sha256,
    sourceNamespace: 'purejsimage.analysis.source',
  })
  return operationDataset(
    descriptor,
    async (plane) =>
      context.runtime.request(
        derivedSource,
        Object.freeze({
          address: Object.freeze({
            cacheClass: 'derived' as const,
            namespace: 'purejsimage.analysis.derived',
            dataset: identity,
            displayAxes: plane.displayAxes,
            fixedIndices: plane.fixedIndices,
            resolutionLevel: plane.resolutionLevel,
            x: plane.x,
            y: plane.y,
            width: plane.width,
            height: plane.height,
          }),
          priority: 'visible' as const,
          signal: plane.signal ?? new AbortController().signal,
          target: Object.freeze({
            sampleType: numericSampleType(descriptor.sampleType),
            layout: 'interleaved' as const,
          }),
        }),
      ),
    context.tileWidth,
    context.tileHeight,
    identity,
  )
}

export interface AnalysisDatasetOperationContextOptions {
  readonly runtime: TileRuntime
  readonly tileWidth?: number
  readonly tileHeight?: number
  readonly sessionId?: string
}

export class AnalysisDatasetOperationContext {
  readonly runtime: TileRuntime
  readonly tileWidth: number
  readonly tileHeight: number
  readonly #sessionId: string
  readonly #instanceScope: string
  readonly #identities = new WeakMap<ScientificDataset, TileDatasetIdentity>()
  readonly #sources = new WeakMap<ScientificDataset, TileSource>()
  #identityCounter = 0

  constructor(options: Readonly<AnalysisDatasetOperationContextOptions>) {
    this.runtime = options.runtime
    this.tileWidth = options.tileWidth ?? 256
    this.tileHeight = options.tileHeight ?? 256
    if (
      !Number.isSafeInteger(this.tileWidth) ||
      this.tileWidth < 1 ||
      !Number.isSafeInteger(this.tileHeight) ||
      this.tileHeight < 1
    ) {
      throw invalidInput('Analysis tile dimensions must be positive safe integers')
    }
    this.#sessionId =
      options.sessionId ?? options.runtime.allocateIdentityScope('reference-analysis')
    this.#instanceScope = options.runtime.allocateIdentityScope('analysis-dataset-context')
    if (this.#sessionId.trim().length === 0 || this.#sessionId.length > 4_096) {
      throw invalidInput('Analysis operation sessionId must be bounded and non-empty')
    }
  }

  async readSourceTile(
    dataset: ScientificDataset,
    input: Readonly<ScientificPlaneReadRequest>,
    targetSampleType?: NumericSampleType,
  ): Promise<NumericTile> {
    const request = normalizeScientificPlaneReadRequest(dataset.descriptor, input)
    const source = this.#source(dataset)
    const identity = this.#identity(dataset)
    const address: TileAddress = Object.freeze({
      cacheClass: 'source',
      namespace: 'purejsimage.analysis.source',
      dataset: identity,
      displayAxes: request.displayAxes,
      fixedIndices: request.fixedIndices,
      resolutionLevel: request.resolutionLevel,
      x: request.x,
      y: request.y,
      width: request.width,
      height: request.height,
    })
    const tileRequest: TileRequest = Object.freeze({
      address,
      priority: 'visible',
      signal: request.signal ?? new AbortController().signal,
      ...(targetSampleType === undefined
        ? {}
        : {
            target: Object.freeze({ sampleType: targetSampleType, layout: 'interleaved' as const }),
          }),
    })
    return this.runtime.request(source, tileRequest)
  }

  identity(dataset: ScientificDataset): TileDatasetIdentity {
    return this.#identity(dataset)
  }

  source(dataset: ScientificDataset): TileSource {
    return this.#source(dataset)
  }

  createDataset(
    descriptor: NormalizedScientificDatasetDescriptor,
    readTile: TileReader,
    identity: TileDatasetIdentity,
  ): ScientificDataset {
    return operationDataset(descriptor, readTile, this.tileWidth, this.tileHeight, identity)
  }

  async derivedIdentity(
    source: ScientificDataset,
    request: Readonly<OperationExecutionRequest>,
    outputPort: string,
  ): Promise<TileDatasetIdentity> {
    if (request.provider === undefined || request.implementation === undefined) {
      throw invalidInput('Lazy dataset execution requires exact provider provenance')
    }
    return createDerivedTileDatasetIdentity({
      source: this.#identity(source),
      operation: {
        id: request.descriptor.id,
        version: request.descriptor.version,
      },
      normalizedParameters: request.parameters,
      outputPort,
      provider: request.provider,
      implementation: request.implementation,
    })
  }

  #source(dataset: ScientificDataset): TileSource {
    let source = this.#sources.get(dataset)
    if (source === undefined) {
      source = numericTileSourceToTileSource(resolveNumericTileSource(dataset))
      this.#sources.set(dataset, source)
    }
    return source
  }

  #identity(dataset: ScientificDataset): TileDatasetIdentity {
    const attached = attachedTileDatasetIdentity(dataset)
    if (attached !== undefined) return attached
    let identity = this.#identities.get(dataset)
    if (identity === undefined) {
      this.#identityCounter += 1
      identity = createTileDatasetIdentityForScientificDataset(dataset, {
        sessionId: this.#sessionId,
        unidentifiedDatasetId: `${this.#instanceScope}:${this.#identityCounter}`,
      })
      this.#identities.set(dataset, identity)
    }
    return identity
  }
}

const rebaseTile = (tile: NumericTile, x: number, y: number): NumericTile =>
  Object.freeze({ ...tile, x, y, release: tile.release })

const cropDataset = (
  source: ScientificDataset,
  value: OperationJsonValue,
  context: AnalysisDatasetOperationContext,
  identity: TileDatasetIdentity,
): ScientificDataset => {
  const parameters = cropParameters(value)
  const descriptor = inferCropDescriptor(source.descriptor, parameters)
  return operationDataset(
    descriptor,
    async (request) => {
      const fixedIndices = request.fixedIndices.map((entry) => {
        if (entry.axisId === parameters.displayAxes[0])
          return Object.freeze({ ...entry, index: entry.index + parameters.x })
        if (entry.axisId === parameters.displayAxes[1])
          return Object.freeze({ ...entry, index: entry.index + parameters.y })
        return entry
      })
      const xOffset =
        request.displayAxes[0] === parameters.displayAxes[0]
          ? parameters.x
          : request.displayAxes[0] === parameters.displayAxes[1]
            ? parameters.y
            : 0
      const yOffset =
        request.displayAxes[1] === parameters.displayAxes[0]
          ? parameters.x
          : request.displayAxes[1] === parameters.displayAxes[1]
            ? parameters.y
            : 0
      const tile = await context.readSourceTile(source, {
        ...request,
        fixedIndices,
        x: request.x + xOffset,
        y: request.y + yOffset,
      })
      return rebaseTile(
        interleavedTile(tile, context.runtime.limits.maxTileBytes),
        request.x,
        request.y,
      )
    },
    context.tileWidth,
    context.tileHeight,
    identity,
  )
}

const sliceDataset = (
  source: ScientificDataset,
  value: OperationJsonValue,
  context: AnalysisDatasetOperationContext,
  identity: TileDatasetIdentity,
): ScientificDataset => {
  const parameters = sliceParameters(value)
  const descriptor = inferSliceDescriptor(source.descriptor, parameters)
  return operationDataset(
    descriptor,
    async (request) =>
      interleavedTile(
        await context.readSourceTile(source, {
          ...request,
          fixedIndices: parameters.fixedIndices,
        }),
        context.runtime.limits.maxTileBytes,
      ),
    context.tileWidth,
    context.tileHeight,
    identity,
  )
}

const sourcePosition = (outputIndex: number, sourceLength: number, outputLength: number): number =>
  (outputIndex + 0.5) * (sourceLength / outputLength) - 0.5

const resampleDataset = (
  source: ScientificDataset,
  value: OperationJsonValue,
  context: AnalysisDatasetOperationContext,
  identity: TileDatasetIdentity,
): ScientificDataset => {
  const parameters = resampleParameters(value, source.descriptor)
  const descriptor = inferResampleDescriptor(source.descriptor, value)
  const sourceWidth = axis(source.descriptor, parameters.displayAxes[0]).length
  const sourceHeight = axis(source.descriptor, parameters.displayAxes[1]).length
  const targetType = numericSampleType(descriptor.sampleType)
  const missing = componentMarkers(source.descriptor)
  return operationDataset(
    descriptor,
    async (request) => {
      if (
        request.displayAxes[0] !== parameters.displayAxes[0] ||
        request.displayAxes[1] !== parameters.displayAxes[1]
      ) {
        throw invalidInput('Resample reads must use the operation display-axis order')
      }
      const firstX = sourcePosition(request.x, sourceWidth, parameters.width)
      const lastX = sourcePosition(request.x + request.width - 1, sourceWidth, parameters.width)
      const firstY = sourcePosition(request.y, sourceHeight, parameters.height)
      const lastY = sourcePosition(request.y + request.height - 1, sourceHeight, parameters.height)
      const sourceX = Math.max(0, Math.floor(Math.min(firstX, lastX)))
      const sourceY = Math.max(0, Math.floor(Math.min(firstY, lastY)))
      const sourceRight = Math.min(sourceWidth, Math.floor(Math.max(firstX, lastX)) + 2)
      const sourceBottom = Math.min(sourceHeight, Math.floor(Math.max(firstY, lastY)) + 2)
      const input = await context.readSourceTile(
        source,
        {
          ...request,
          fixedIndices: parameters.fixedIndices,
          x: sourceX,
          y: sourceY,
          width: sourceRight - sourceX,
          height: sourceBottom - sourceY,
        },
        parameters.kernel === 'bilinear' ? 'float64' : undefined,
      )
      try {
        const output = packedTile(
          request,
          targetType,
          input.componentCount,
          context.runtime.limits.maxTileBytes,
        )
        for (let y = 0; y < request.height; y += 1) {
          throwIfAborted(request.signal)
          const positionY = sourcePosition(request.y + y, sourceHeight, parameters.height)
          const nearestY = Math.max(0, Math.min(sourceHeight - 1, Math.floor(positionY + 0.5)))
          const y0 = Math.max(0, Math.min(sourceHeight - 1, Math.floor(positionY)))
          const y1 = Math.max(0, Math.min(sourceHeight - 1, y0 + 1))
          const wy = Math.max(0, Math.min(1, positionY - Math.floor(positionY)))
          for (let x = 0; x < request.width; x += 1) {
            const positionX = sourcePosition(request.x + x, sourceWidth, parameters.width)
            const nearestX = Math.max(0, Math.min(sourceWidth - 1, Math.floor(positionX + 0.5)))
            const x0 = Math.max(0, Math.min(sourceWidth - 1, Math.floor(positionX)))
            const x1 = Math.max(0, Math.min(sourceWidth - 1, x0 + 1))
            const wx = Math.max(0, Math.min(1, positionX - Math.floor(positionX)))
            for (let component = 0; component < input.componentCount; component += 1) {
              const marker = componentMarker(missing, component)
              let outputValue: number | bigint
              if (parameters.kernel === 'nearest') {
                outputValue = numericValue(input, nearestX - sourceX, nearestY - sourceY, component)
                if (
                  parameters.outputSampleType !== 'preserve' &&
                  !usableSample(outputValue, marker)
                ) {
                  outputValue = Number.NaN
                }
              } else {
                const topLeft = numericValue(input, x0 - sourceX, y0 - sourceY, component)
                const topRight = numericValue(input, x1 - sourceX, y0 - sourceY, component)
                const bottomLeft = numericValue(input, x0 - sourceX, y1 - sourceY, component)
                const bottomRight = numericValue(input, x1 - sourceX, y1 - sourceY, component)
                if (
                  typeof topLeft !== 'number' ||
                  typeof topRight !== 'number' ||
                  typeof bottomLeft !== 'number' ||
                  typeof bottomRight !== 'number'
                ) {
                  throw invalidInput('Bilinear resampling cannot interpolate inexact uint64 values')
                }
                const topLeftWeight = (1 - wx) * (1 - wy)
                const topRightWeight = wx * (1 - wy)
                const bottomLeftWeight = (1 - wx) * wy
                const bottomRightWeight = wx * wy
                let weighted = 0
                let weight = 0
                let invalid = false
                if (usableSample(topLeft, marker)) {
                  weighted += topLeft * topLeftWeight
                  weight += topLeftWeight
                } else invalid = true
                if (usableSample(topRight, marker)) {
                  weighted += topRight * topRightWeight
                  weight += topRightWeight
                } else invalid = true
                if (usableSample(bottomLeft, marker)) {
                  weighted += bottomLeft * bottomLeftWeight
                  weight += bottomLeftWeight
                } else invalid = true
                if (usableSample(bottomRight, marker)) {
                  weighted += bottomRight * bottomRightWeight
                  weight += bottomRightWeight
                } else invalid = true
                outputValue =
                  (invalid && parameters.invalidPolicy === 'propagate') || weight === 0
                    ? Number.NaN
                    : weighted / weight
              }
              setNumericValue(
                output.data,
                (y * request.width + x) * input.componentCount + component,
                outputValue,
              )
            }
          }
        }
        return output
      } finally {
        input.release()
      }
    },
    context.tileWidth,
    context.tileHeight,
    identity,
  )
}

const componentMarkers = (
  descriptor: NormalizedScientificDatasetDescriptor,
): readonly SampleNoData[] =>
  descriptor.components.map((_, component) => sampleNoData(descriptor, component))

const componentMarker = (missing: readonly SampleNoData[], component: number): SampleNoData => {
  const marker = missing[component]
  if (marker === undefined) throw invalidInput('Dataset component is unavailable')
  return marker
}

const thresholdBoundary = (value: number | bigint, boundary: number): number | bigint =>
  typeof value === 'bigint' ? BigInt(boundary) : boundary

const thresholdMatches = (value: number | bigint, parameters: ThresholdParameters): boolean => {
  if (parameters.mode === 'greater-than')
    return value > thresholdBoundary(value, parameters.threshold ?? 0)
  if (parameters.mode === 'greater-or-equal')
    return value >= thresholdBoundary(value, parameters.threshold ?? 0)
  if (parameters.mode === 'less-than')
    return value < thresholdBoundary(value, parameters.threshold ?? 0)
  if (parameters.mode === 'less-or-equal')
    return value <= thresholdBoundary(value, parameters.threshold ?? 0)
  const inside =
    value >= thresholdBoundary(value, parameters.minimum ?? 0) &&
    value <= thresholdBoundary(value, parameters.maximum ?? 0)
  return parameters.mode === 'inside' ? inside : !inside
}

const thresholdDataset = (
  source: ScientificDataset,
  request: Readonly<OperationExecutionRequest>,
  definition: OperationDefinition,
  context: AnalysisDatasetOperationContext,
  identity: TileDatasetIdentity,
): ScientificDataset =>
  providerDerivedDataset(
    source,
    inferThresholdDescriptor(source.descriptor, request.parameters),
    definition,
    request,
    context,
    identity,
  )

const thresholdTileKernel = (maxTileBytes: number): OperationTileKernel =>
  Object.freeze({
    halo: () => Object.freeze({ left: 0, right: 0, top: 0, bottom: 0 }),
    estimate: (
      request: Readonly<
        OperationTileKernelPlanningRequest & {
          readonly sourceRegion: OperationTileRegion
          readonly outputRegion: OperationTileRegion
        }
      >,
    ) => {
      const { outputRegion } = request
      const outputBytes = outputRegion.width * outputRegion.height
      return Object.freeze({
        outputRetainedBytes: outputBytes,
        peakWorkingBytes: outputBytes,
        retainedAuxiliaryBytes: 0,
      })
    },
    async execute(request: Readonly<OperationTileKernelRequest>): Promise<OperationOwnedOutput> {
      request.signal.throwIfAborted()
      const parameters = thresholdParameters(request.parameters, request.sourceDescriptor)
      const marker = sampleNoData(request.sourceDescriptor, parameters.component)
      const output = packedTile(request.outputRegion, 'uint8', 1, maxTileBytes)
      if (!(output.data instanceof Uint8Array)) {
        throw invalidInput('Threshold output allocation must be uint8')
      }
      for (let y = 0; y < request.outputRegion.height; y += 1) {
        throwIfAborted(request.signal)
        for (let x = 0; x < request.outputRegion.width; x += 1) {
          const index = y * request.outputRegion.width + x
          const sample = numericValue(request.sourceTile, x, y, parameters.component)
          output.data[index] = usableSample(sample, marker)
            ? thresholdMatches(sample, parameters)
              ? 1
              : 0
            : parameters.invalidOutput
        }
      }
      request.signal.throwIfAborted()
      return Object.freeze({
        value: output,
        ownershipIdentity: output.data.buffer,
        release: output.release,
      })
    },
  })

const gaussianKernel = (sigma: number, radius: number): Float64Array => {
  const result = new Float64Array(radius * 2 + 1)
  const denominator = 2 * sigma * sigma
  let total = 0
  for (let index = -radius; index <= radius; index += 1) {
    const coefficient = Math.exp(-(index * index) / denominator)
    result[index + radius] = coefficient
    total += coefficient
  }
  for (let index = 0; index < result.length; index += 1)
    result[index] = (result[index] ?? 0) / total
  return result
}

const boundaryIndex = (index: number, length: number, boundary: GaussianBoundaryMode): number => {
  if (index >= 0 && index < length) return index
  if (boundary === 'constant') return -1
  if (boundary === 'clamp') return index < 0 ? 0 : length - 1
  if (length === 1) return 0
  const period = 2 * (length - 1)
  const wrapped = ((index % period) + period) % period
  return wrapped < length ? wrapped : period - wrapped
}

const gaussianBlurDataset = (
  source: ScientificDataset,
  request: Readonly<OperationExecutionRequest>,
  definition: OperationDefinition,
  context: AnalysisDatasetOperationContext,
  identity: TileDatasetIdentity,
): ScientificDataset =>
  providerDerivedDataset(
    source,
    inferGaussianBlurDescriptor(source.descriptor, request.parameters),
    definition,
    request,
    context,
    identity,
  )

const gaussianBlurTileKernel = (maxTileBytes: number): OperationTileKernel =>
  Object.freeze({
    halo: (request: Readonly<OperationTileKernelPlanningRequest>) => {
      const { parameters, sourceDescriptor } = request
      const radius = gaussianBlurParameters(parameters, sourceDescriptor).radius
      return Object.freeze({ left: radius, right: radius, top: radius, bottom: radius })
    },
    sourceFixedIndices: (request: Readonly<OperationTileKernelPlanningRequest>) =>
      gaussianBlurParameters(request.parameters, request.sourceDescriptor).fixedIndices,
    sourceTarget: () =>
      Object.freeze({ sampleType: 'float64' as const, layout: 'interleaved' as const }),
    estimate: (
      request: Readonly<
        OperationTileKernelPlanningRequest & {
          readonly sourceRegion: OperationTileRegion
          readonly outputRegion: OperationTileRegion
        }
      >,
    ) => {
      const { parameters, sourceDescriptor, outputRegion } = request
      const parsed = gaussianBlurParameters(parameters, sourceDescriptor)
      const expandedHeight = outputRegion.height + parsed.radius * 2
      const horizontalElements = outputRegion.width * expandedHeight
      const outputBytes = outputRegion.width * outputRegion.height * Float32Array.BYTES_PER_ELEMENT
      const scratchBytes =
        horizontalElements * Float64Array.BYTES_PER_ELEMENT +
        horizontalElements *
          (parsed.invalidPolicy === 'ignore'
            ? Float64Array.BYTES_PER_ELEMENT
            : Uint8Array.BYTES_PER_ELEMENT) +
        (outputRegion.width + parsed.radius * 2 + expandedHeight) * Int32Array.BYTES_PER_ELEMENT
      return Object.freeze({
        outputRetainedBytes: outputBytes,
        peakWorkingBytes: outputBytes + scratchBytes,
        retainedAuxiliaryBytes: 0,
      })
    },
    async execute(request: Readonly<OperationTileKernelRequest>): Promise<OperationOwnedOutput> {
      request.signal.throwIfAborted()
      const parameters = gaussianBlurParameters(request.parameters, request.sourceDescriptor)
      const sourceWidth = axis(request.sourceDescriptor, parameters.displayAxes[0]).length
      const sourceHeight = axis(request.sourceDescriptor, parameters.displayAxes[1]).length
      const marker = sampleNoData(request.sourceDescriptor, parameters.component)
      const kernel = gaussianKernel(parameters.sigma, parameters.radius)
      const radius = parameters.radius
      const expandedHeight = request.outputRegion.height + radius * 2
      const horizontalValues = new Float64Array(request.outputRegion.width * expandedHeight)
      const horizontalWeights =
        parameters.invalidPolicy === 'ignore'
          ? new Float64Array(request.outputRegion.width * expandedHeight)
          : undefined
      const horizontalInvalid =
        parameters.invalidPolicy === 'propagate'
          ? new Uint8Array(request.outputRegion.width * expandedHeight)
          : undefined
      const mappedX = new Int32Array(request.outputRegion.width + radius * 2)
      const mappedY = new Int32Array(expandedHeight)
      for (let index = 0; index < mappedX.length; index += 1) {
        mappedX[index] = boundaryIndex(
          request.outputRegion.x + index - radius,
          sourceWidth,
          parameters.boundary,
        )
      }
      for (let index = 0; index < mappedY.length; index += 1) {
        mappedY[index] = boundaryIndex(
          request.outputRegion.y + index - radius,
          sourceHeight,
          parameters.boundary,
        )
      }
      for (let row = 0; row < expandedHeight; row += 1) {
        throwIfAborted(request.signal)
        const mappedRow = mappedY[row] ?? -1
        for (let x = 0; x < request.outputRegion.width; x += 1) {
          let sum = 0
          let weight = 0
          let invalid = false
          for (let kernelIndex = 0; kernelIndex < kernel.length; kernelIndex += 1) {
            const mappedColumn = mappedX[x + kernelIndex] ?? -1
            const coefficient = kernel[kernelIndex] ?? 0
            const sample =
              mappedColumn < 0 || mappedRow < 0
                ? parameters.constantValue
                : numericValue(
                    request.sourceTile,
                    mappedColumn - request.sourceRegion.x,
                    mappedRow - request.sourceRegion.y,
                    parameters.component,
                  )
            if (typeof sample !== 'number' || !usableSample(sample, marker)) {
              invalid = true
              continue
            }
            sum += sample * coefficient
            weight += coefficient
          }
          const offset = row * request.outputRegion.width + x
          horizontalValues[offset] = sum
          if (horizontalWeights !== undefined) horizontalWeights[offset] = weight
          if (invalid && horizontalInvalid !== undefined) horizontalInvalid[offset] = 1
        }
      }
      const output = packedTile(request.outputRegion, 'float32', 1, maxTileBytes)
      if (!(output.data instanceof Float32Array)) {
        throw invalidInput('Gaussian blur output allocation must be float32')
      }
      for (let y = 0; y < request.outputRegion.height; y += 1) {
        throwIfAborted(request.signal)
        for (let x = 0; x < request.outputRegion.width; x += 1) {
          let sum = 0
          let weight = 0
          let invalid = false
          for (let kernelIndex = 0; kernelIndex < kernel.length; kernelIndex += 1) {
            const offset = (y + kernelIndex) * request.outputRegion.width + x
            const coefficient = kernel[kernelIndex] ?? 0
            if (horizontalInvalid?.[offset] === 1) invalid = true
            sum += (horizontalValues[offset] ?? 0) * coefficient
            if (horizontalWeights !== undefined) {
              weight += (horizontalWeights[offset] ?? 0) * coefficient
            }
          }
          output.data[y * request.outputRegion.width + x] =
            (invalid && parameters.invalidPolicy === 'propagate') ||
            (horizontalWeights !== undefined && weight === 0)
              ? Number.NaN
              : horizontalWeights === undefined
                ? sum
                : sum / weight
        }
      }
      request.signal.throwIfAborted()
      return Object.freeze({
        value: output,
        ownershipIdentity: output.data.buffer,
        release: output.release,
      })
    },
  })

const integerOutputRange = (
  data: NumericArray,
): readonly [minimum: number, maximum: number] | null => {
  if (data instanceof Uint8Array) return [0, 255]
  if (data instanceof Uint16Array) return [0, 65_535]
  if (data instanceof Uint32Array) return [0, 4_294_967_295]
  if (data instanceof Int8Array) return [-128, 127]
  if (data instanceof Int16Array) return [-32_768, 32_767]
  if (data instanceof Int32Array) return [-2_147_483_648, 2_147_483_647]
  return null
}

const projectionDataset = (
  source: ScientificDataset,
  value: OperationJsonValue,
  context: AnalysisDatasetOperationContext,
  identity: TileDatasetIdentity,
): ScientificDataset => {
  const parameters = projectionParameters(value, source.descriptor)
  const descriptor = inferProjectionDescriptor(source.descriptor, value)
  const reductionLength = axis(source.descriptor, parameters.reductionAxis).length
  const targetType = numericSampleType(descriptor.sampleType)
  const missing = componentMarkers(source.descriptor)
  const outputMissing = componentMarkers(descriptor)
  return operationDataset(
    descriptor,
    async (request) => {
      if (
        request.displayAxes[0] !== parameters.displayAxes[0] ||
        request.displayAxes[1] !== parameters.displayAxes[1]
      ) {
        throw invalidInput('Projection reads must use the operation display-axis order')
      }
      const output = packedTile(
        request,
        targetType,
        descriptor.components.length,
        context.runtime.limits.maxTileBytes,
      )
      const sampleCount = request.width * request.height * descriptor.components.length
      const scratchBytes =
        sampleCount *
        (Uint32Array.BYTES_PER_ELEMENT +
          (parameters.invalidPolicy === 'propagate' ? Uint8Array.BYTES_PER_ELEMENT : 0) +
          (isBigIntArray(output.data) ? 0 : Float64Array.BYTES_PER_ELEMENT))
      return context.runtime.withOperationWorkingBytes(
        scratchBytes,
        {
          label: analysisProjectionOperationId,
          ...(request.signal === undefined ? {} : { signal: request.signal }),
        },
        async () => {
          const counts = new Uint32Array(sampleCount)
          const invalid =
            parameters.invalidPolicy === 'propagate' ? new Uint8Array(sampleCount) : undefined
          const numericAccumulator = isBigIntArray(output.data)
            ? undefined
            : new Float64Array(sampleCount)
          if (numericAccumulator !== undefined)
            numericAccumulator.fill(
              parameters.mode === 'min'
                ? Number.POSITIVE_INFINITY
                : parameters.mode === 'max'
                  ? Number.NEGATIVE_INFINITY
                  : 0,
            )
          for (let reductionIndex = 0; reductionIndex < reductionLength; reductionIndex += 1) {
            throwIfAborted(request.signal)
            const tile = await context.readSourceTile(
              source,
              {
                ...request,
                fixedIndices: Object.freeze([
                  ...parameters.fixedIndices,
                  Object.freeze({ axisId: parameters.reductionAxis, index: reductionIndex }),
                ]),
              },
              parameters.outputSampleType === 'preserve' ? undefined : 'float64',
            )
            try {
              for (let y = 0; y < request.height; y += 1) {
                for (let x = 0; x < request.width; x += 1) {
                  for (let component = 0; component < tile.componentCount; component += 1) {
                    const index = (y * request.width + x) * tile.componentCount + component
                    const sample = numericValue(tile, x, y, component)
                    if (!usableSample(sample, componentMarker(missing, component))) {
                      if (invalid !== undefined) invalid[index] = 1
                      continue
                    }
                    if (isBigIntArray(output.data)) {
                      if (typeof sample !== 'bigint')
                        throw invalidInput('Projection changed 64-bit semantics')
                      if (
                        counts[index] === 0 ||
                        (parameters.mode === 'min'
                          ? sample < (output.data[index] ?? 0n)
                          : sample > (output.data[index] ?? 0n))
                      )
                        output.data[index] = sample
                    } else {
                      if (typeof sample !== 'number')
                        throw invalidInput('Projection requires exact numeric samples')
                      const previous = numericAccumulator?.[index] ?? 0
                      if (numericAccumulator === undefined) {
                        throw invalidInput('Projection numeric accumulator is unavailable')
                      }
                      if (parameters.mode === 'mean') numericAccumulator[index] = previous + sample
                      else if (parameters.mode === 'min') {
                        numericAccumulator[index] = Math.min(previous, sample)
                      } else numericAccumulator[index] = Math.max(previous, sample)
                    }
                    counts[index] = (counts[index] ?? 0) + 1
                  }
                }
              }
            } finally {
              tile.release()
            }
          }
          for (let index = 0; index < sampleCount; index += 1) {
            if (invalid?.[index] === 1 || counts[index] === 0) {
              const marker = componentMarker(outputMissing, index % outputMissing.length)
              if (isBigIntArray(output.data)) {
                const empty = marker.exactSample ?? marker.exactSpatial
                if (empty === undefined || (output.data instanceof BigUint64Array && empty < 0n)) {
                  throw invalidInput(
                    'Integer projection needs an exactly representable noDataValue for empty output',
                  )
                }
                output.data[index] = empty
              } else {
                const empty = Number.isNaN(marker.sample) ? marker.spatial : marker.sample
                const range = integerOutputRange(output.data)
                if (
                  range !== null &&
                  (!Number.isSafeInteger(empty) || empty < range[0] || empty > range[1])
                ) {
                  throw invalidInput(
                    'Integer projection needs an exactly representable noDataValue for empty output',
                  )
                }
                output.data[index] = empty
              }
              continue
            }
            if (isBigIntArray(output.data)) continue
            const accumulated = numericAccumulator?.[index] ?? Number.NaN
            output.data[index] =
              parameters.mode === 'mean' ? accumulated / (counts[index] ?? 1) : accumulated
          }
          throwIfAborted(request.signal)
          return output
        },
      )
    },
    context.tileWidth,
    context.tileHeight,
    identity,
  )
}

const ownedDataset = (dataset: ScientificDataset): readonly OperationOwnedOutput[] =>
  Object.freeze([Object.freeze({ value: dataset, release() {} })])

const costEstimate = (
  request: Readonly<OperationPlanningRequest>,
  context: AnalysisDatasetOperationContext,
): OperationCostEstimate => {
  let retainedBytes = 0
  let peakWorkingBytes = 0
  let outputBytes = 0
  let computeMilliseconds = 0
  try {
    {
      const descriptor = datasetDescriptorFromCharacteristics(request.inputCharacteristics[0])
      const definition = analysisDatasetOperationDefinitions.find(
        (candidate) => candidate.descriptor.id === request.descriptor.id,
      )
      const inferred = definition?.inferOutputShapes?.({
        parameters: request.parameters,
        inputs: Object.freeze([scientificDatasetCharacteristics(descriptor)]),
      })
      if (!inferred?.valid || inferred.value?.[0] === undefined) {
        throw invalidInput('Operation output characteristics are unavailable')
      }
      const outputDescriptor = datasetDescriptorFromCharacteristics(inferred.value[0])
      if (request.descriptor.id === analysisSelectResolutionLevelOperationId) {
        return Object.freeze({
          setupMilliseconds: 0,
          transferMilliseconds: 0,
          computeMilliseconds: 0,
          readbackMilliseconds: 0,
          retainedBytes: 0,
          peakWorkingBytes: 0,
          transferBytes: 0,
          outputBytes: 0,
          confidence: 1,
        })
      }
      const selectedAxes = displayAxesParameter(parameterRecord(request.parameters))
      const width = Math.min(axis(outputDescriptor, selectedAxes[0]).length, context.tileWidth)
      const height = Math.min(axis(outputDescriptor, selectedAxes[1]).length, context.tileHeight)
      const sampleCount = width * height * outputDescriptor.components.length
      outputBytes = sampleCount * rasterSampleBytes(outputDescriptor.sampleType)
      retainedBytes = outputBytes
      peakWorkingBytes = outputBytes
      if (request.descriptor.id === analysisGaussianBlurOperationId) {
        const parameters = gaussianBlurParameters(request.parameters, descriptor)
        const expandedHeight = height + parameters.radius * 2
        peakWorkingBytes +=
          width * expandedHeight * (parameters.invalidPolicy === 'propagate' ? 9 : 16) +
          (width + parameters.radius * 2 + expandedHeight) * 4
        computeMilliseconds =
          (width * expandedHeight * (parameters.radius * 2 + 1) * 2) / 10_000_000
      } else if (request.descriptor.id === analysisProjectionOperationId) {
        const parameters = projectionParameters(request.parameters, descriptor)
        peakWorkingBytes +=
          sampleCount *
          (Uint32Array.BYTES_PER_ELEMENT +
            (parameters.invalidPolicy === 'propagate' ? Uint8Array.BYTES_PER_ELEMENT : 0) +
            (outputDescriptor.sampleType === 'uint64' || outputDescriptor.sampleType === 'int64'
              ? 0
              : Float64Array.BYTES_PER_ELEMENT))
      }
    }
  } catch {
    retainedBytes = 0
    peakWorkingBytes = 0
    outputBytes = 0
  }
  return Object.freeze({
    setupMilliseconds: 0,
    transferMilliseconds: 0,
    computeMilliseconds,
    readbackMilliseconds: 0,
    retainedBytes,
    peakWorkingBytes,
    transferBytes: 0,
    outputBytes,
    confidence: retainedBytes === 0 ? 0 : 0.5,
  })
}

export const createAnalysisDatasetOperationImplementations = (
  context: AnalysisDatasetOperationContext,
): readonly OperationImplementation[] =>
  Object.freeze(
    analysisDatasetOperationDefinitions.map((definition) =>
      Object.freeze({
        descriptor: Object.freeze({
          operationId: definition.descriptor.id,
          operationVersion: definition.descriptor.version,
          implementationVersion: '1.0.0',
          ...(definition.descriptor.reproducibility.class === 'bit-exact'
            ? { bitExactConformance: true }
            : {}),
        }),
        ...(definition.descriptor.id === analysisThresholdOperationId
          ? { tileKernel: thresholdTileKernel(context.runtime.limits.maxTileBytes) }
          : definition.descriptor.id === analysisGaussianBlurOperationId
            ? { tileKernel: gaussianBlurTileKernel(context.runtime.limits.maxTileBytes) }
            : {}),
        supportsPlan(request: Readonly<OperationPlanningRequest>): boolean {
          try {
            const descriptor = datasetDescriptorFromCharacteristics(request.inputCharacteristics[0])
            if (definition.inferOutputShapes === undefined) return false
            const inferred = definition.inferOutputShapes({
              parameters: request.parameters,
              inputs: Object.freeze([scientificDatasetCharacteristics(descriptor)]),
            })
            return inferred.valid && inferred.value !== undefined
          } catch {
            return false
          }
        },
        estimatePlan: (request: Readonly<OperationPlanningRequest>) =>
          costEstimate(request, context),
        validateExecution(request: Readonly<OperationExecutionRequest>): void {
          datasetInput(request)
        },
        async execute(
          request: Readonly<OperationExecutionRequest>,
        ): Promise<readonly OperationOwnedOutput[]> {
          request.signal.throwIfAborted()
          const source = datasetInput(request)
          const identity = await context.derivedIdentity(source, request, 'dataset')
          if (definition.descriptor.id === analysisSelectResolutionLevelOperationId)
            return ownedDataset(selectedResolutionDataset(source, request.parameters, identity))
          if (definition.descriptor.id === analysisCropOperationId)
            return ownedDataset(cropDataset(source, request.parameters, context, identity))
          if (definition.descriptor.id === analysisResampleOperationId)
            return ownedDataset(resampleDataset(source, request.parameters, context, identity))
          if (definition.descriptor.id === analysisSliceOperationId)
            return ownedDataset(sliceDataset(source, request.parameters, context, identity))
          if (definition.descriptor.id === analysisProjectionOperationId)
            return ownedDataset(projectionDataset(source, request.parameters, context, identity))
          if (definition.descriptor.id === analysisThresholdOperationId)
            return ownedDataset(thresholdDataset(source, request, definition, context, identity))
          if (definition.descriptor.id === analysisGaussianBlurOperationId)
            return ownedDataset(gaussianBlurDataset(source, request, definition, context, identity))
          throw invalidInput(`Unknown analysis dataset operation ${definition.descriptor.id}`)
        },
      }),
    ),
  )
