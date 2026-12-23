import { invalidInput } from '../errors.ts'
import type { RasterBlock } from '../raster.ts'
import { rasterSampleBytes } from '../raster.ts'
import {
  getResolutionLevel,
  type NormalizedScientificDatasetDescriptor,
  type NormalizedScientificSeriesReadRequest,
  nonNegativeInteger,
  type ScientificAxisIndex,
  type ScientificDataset,
  type ScientificPlaneReadRequest,
  type ScientificSeriesBlock,
  type ScientificSeriesReadRequest,
  supportsScientificPlaneRead,
} from './dataset.ts'
import {
  arrayValue,
  onlyKeys,
  positiveInteger,
  recordValue,
  requiredString,
} from './input-values.ts'

export const supportsScientificSeriesRead = (
  descriptor: NormalizedScientificDatasetDescriptor,
  axisId: string,
): boolean => {
  if (!descriptor.axes.some((axis) => axis.id === axisId)) return false
  const seriesReads = descriptor.capabilities.seriesReads
  if (seriesReads === undefined) return false
  if (seriesReads.kind === 'any-axis') return true
  return seriesReads.axes.includes(axisId)
}

/** Resolve fixed selections, level dimensions, and one bounded series range before I/O. */
const normalizeSeriesReadRequest = (
  descriptor: NormalizedScientificDatasetDescriptor,
  request: unknown,
  requireCapability: boolean,
): NormalizedScientificSeriesReadRequest => {
  const input = recordValue(request, 'Scientific series request')
  onlyKeys(
    input,
    ['axisId', 'fixedIndices', 'resolutionLevel', 'start', 'length', 'signal'],
    'Scientific series request',
  )
  const axisId = requiredString(input.axisId, 'Scientific series request.axisId')
  const axisById = new Map(descriptor.axes.map((axis) => [axis.id, axis]))
  if (!axisById.has(axisId)) throw invalidInput(`Unknown scientific series axis ${axisId}`)
  if (requireCapability && !supportsScientificSeriesRead(descriptor, axisId)) {
    throw invalidInput(`Scientific dataset does not support series axis ${axisId}`)
  }

  const resolutionLevel = nonNegativeInteger(
    input.resolutionLevel ?? 0,
    'Scientific series resolutionLevel',
  )
  const levelDescriptor = getResolutionLevel(descriptor, resolutionLevel)
  const lengths = new Map(levelDescriptor.axisLengths.map((axis) => [axis.axisId, axis.length]))
  const selections = new Map<string, number>()
  const fixedInputs = arrayValue(input.fixedIndices, 'Scientific series request.fixedIndices')
  for (let index = 0; index < fixedInputs.length; index += 1) {
    const label = `Scientific series request.fixedIndices[${index}]`
    const selection = recordValue(fixedInputs[index], label)
    onlyKeys(selection, ['axisId', 'index'], label)
    const fixedAxisId = requiredString(selection.axisId, `${label}.axisId`)
    if (!axisById.has(fixedAxisId)) {
      throw invalidInput(`Scientific fixed index names unknown axis ${fixedAxisId}`)
    }
    if (fixedAxisId === axisId) {
      throw invalidInput(`Scientific series axis ${fixedAxisId} must not also be fixed`)
    }
    if (selections.has(fixedAxisId)) {
      throw invalidInput(`Scientific fixed index repeats axis ${fixedAxisId}`)
    }
    const fixedAxisLength = lengths.get(fixedAxisId)
    if (fixedAxisLength === undefined) {
      throw invalidInput(`Resolution level is missing axis ${fixedAxisId}`)
    }
    const selectedIndex = nonNegativeInteger(
      selection.index,
      `Scientific fixed index for ${fixedAxisId}`,
    )
    if (selectedIndex >= fixedAxisLength) {
      throw invalidInput(`Scientific fixed index for ${fixedAxisId} is outside the selected level`)
    }
    selections.set(fixedAxisId, selectedIndex)
  }

  const fixedIndices: ScientificAxisIndex[] = []
  for (const axis of descriptor.axes) {
    if (axis.id === axisId) continue
    const fixedAxisLength = lengths.get(axis.id)
    if (fixedAxisLength === undefined) {
      throw invalidInput(`Resolution level is missing axis ${axis.id}`)
    }
    const index = selections.get(axis.id)
    if (index === undefined && fixedAxisLength !== 1) {
      throw invalidInput(`Scientific series request must fix non-singleton axis ${axis.id}`)
    }
    fixedIndices.push(Object.freeze({ axisId: axis.id, index: index ?? 0 }))
  }

  const axisLength = lengths.get(axisId)
  if (axisLength === undefined) throw invalidInput(`Resolution level is missing axis ${axisId}`)
  const start = nonNegativeInteger(input.start ?? 0, 'Scientific series start')
  const length = positiveInteger(input.length ?? axisLength - start, 'Scientific series length')
  if (start > axisLength || length > axisLength - start) {
    throw invalidInput('Scientific series range is outside the selected resolution level')
  }
  if (!descriptor.capabilities.regionReads && (start !== 0 || length !== axisLength)) {
    throw invalidInput('Scientific dataset does not support region reads')
  }
  if (input.signal !== undefined && !(input.signal instanceof AbortSignal)) {
    throw invalidInput('Scientific series request.signal must be an AbortSignal')
  }

  return Object.freeze({
    axisId,
    fixedIndices: Object.freeze(fixedIndices),
    resolutionLevel,
    start,
    length,
    ...(input.signal === undefined ? {} : { signal: input.signal }),
  })
}

export const normalizeScientificSeriesReadRequest = (
  descriptor: NormalizedScientificDatasetDescriptor,
  request: unknown,
): NormalizedScientificSeriesReadRequest => normalizeSeriesReadRequest(descriptor, request, true)

const compactPlaneBlockToSeries = (
  block: RasterBlock,
  horizontal: boolean,
): ScientificSeriesBlock => {
  if (
    !Number.isSafeInteger(block.x) ||
    block.x < 0 ||
    !Number.isSafeInteger(block.y) ||
    block.y < 0 ||
    !Number.isSafeInteger(block.width) ||
    !Number.isSafeInteger(block.height)
  ) {
    throw invalidInput('Scientific plane-series adapter received invalid block dimensions')
  }
  const length = horizontal ? block.width : block.height
  const crossLength = horizontal ? block.height : block.width
  if (length < 1 || crossLength !== 1) {
    throw invalidInput('Scientific plane-series adapter requires one-pixel-wide source blocks')
  }
  const bytesPerSample = rasterSampleBytes(block.format.sampleType)
  const channels = block.format.channels
  if (!Number.isSafeInteger(channels) || channels < 1) {
    throw invalidInput('Scientific plane-series adapter received an invalid channel count')
  }
  const rowBytes = block.width * bytesPerSample * (block.format.planar ? 1 : channels)
  if (
    !Number.isSafeInteger(rowBytes) ||
    !Number.isSafeInteger(block.stride) ||
    block.stride < rowBytes
  ) {
    throw invalidInput('Scientific plane-series adapter received an invalid row stride')
  }
  const occupiedPlaneBytes = block.stride * (block.height - 1) + rowBytes
  const planeStride = block.format.planar ? block.planeStride : occupiedPlaneBytes
  if (
    !Number.isSafeInteger(occupiedPlaneBytes) ||
    planeStride === undefined ||
    !Number.isSafeInteger(planeStride) ||
    planeStride < occupiedPlaneBytes
  ) {
    throw invalidInput('Scientific plane-series adapter received an invalid plane stride')
  }
  const requiredBytes = block.format.planar
    ? planeStride * (channels - 1) + occupiedPlaneBytes
    : occupiedPlaneBytes
  if (!Number.isSafeInteger(requiredBytes) || block.data.byteLength < requiredBytes) {
    throw invalidInput('Scientific plane-series adapter received truncated sample data')
  }
  const outputBytes = length * channels * bytesPerSample
  if (!Number.isSafeInteger(outputBytes)) {
    throw invalidInput('Scientific plane-series adapter output is too large')
  }
  const data = new Uint8Array(outputBytes)
  for (let point = 0; point < length; point += 1) {
    const x = horizontal ? point : 0
    const y = horizontal ? 0 : point
    for (let channel = 0; channel < channels; channel += 1) {
      const sourceOffset = block.format.planar
        ? channel * planeStride + y * block.stride + x * bytesPerSample
        : y * block.stride + (x * channels + channel) * bytesPerSample
      const outputOffset = block.format.planar
        ? channel * length * bytesPerSample + point * bytesPerSample
        : (point * channels + channel) * bytesPerSample
      data.set(block.data.subarray(sourceOffset, sourceOffset + bytesPerSample), outputOffset)
    }
  }
  return Object.freeze({
    start: horizontal ? block.x : block.y,
    length,
    format: Object.freeze({ ...block.format }),
    data,
  })
}

/**
 * Bounded fallback that extracts one row or column from an existing native plane reader.
 * The adapter compacts each emitted source block independently and never materializes the series.
 */
export const readScientificSeriesFromPlane = async function* (
  dataset: ScientificDataset,
  displayAxes: readonly [horizontal: string, vertical: string],
  request: Readonly<ScientificSeriesReadRequest>,
): AsyncGenerator<ScientificSeriesBlock> {
  const normalized = normalizeSeriesReadRequest(dataset.descriptor, request, false)
  if (!supportsScientificPlaneRead(dataset.descriptor, displayAxes)) {
    throw invalidInput(
      `Scientific dataset does not support plane axes ${displayAxes[0]}/${displayAxes[1]}`,
    )
  }
  const horizontal = displayAxes[0] === normalized.axisId
  const vertical = displayAxes[1] === normalized.axisId
  if (horizontal === vertical) {
    throw invalidInput(
      `Scientific plane-series adapter display axes must contain series axis ${normalized.axisId} exactly once`,
    )
  }
  const crossAxisId = horizontal ? displayAxes[1] : displayAxes[0]
  const crossIndex = normalized.fixedIndices.find((entry) => entry.axisId === crossAxisId)
  if (crossIndex === undefined) {
    throw invalidInput(`Scientific series request must fix plane cross-axis ${crossAxisId}`)
  }
  const fixedIndices = normalized.fixedIndices.filter((entry) => entry.axisId !== crossAxisId)
  const planeRequest: ScientificPlaneReadRequest = {
    displayAxes,
    fixedIndices,
    resolutionLevel: normalized.resolutionLevel,
    x: horizontal ? normalized.start : crossIndex.index,
    y: horizontal ? crossIndex.index : normalized.start,
    width: horizontal ? normalized.length : 1,
    height: horizontal ? 1 : normalized.length,
    ...(normalized.signal === undefined ? {} : { signal: normalized.signal }),
  }
  let nextStart = normalized.start
  for await (const block of dataset.readPlane(planeRequest)) {
    try {
      normalized.signal?.throwIfAborted()
      const blockStart = horizontal ? block.x : block.y
      const blockLength = horizontal ? block.width : block.height
      const blockCrossIndex = horizontal ? block.y : block.x
      if (
        blockStart !== nextStart ||
        blockCrossIndex !== crossIndex.index ||
        blockLength > normalized.start + normalized.length - nextStart ||
        block.format.sampleType !== dataset.descriptor.sampleType ||
        block.format.channels !== dataset.descriptor.components.length
      ) {
        throw invalidInput('Scientific plane-series adapter received incompatible source blocks')
      }
      yield compactPlaneBlockToSeries(block, horizontal)
      nextStart += blockLength
    } finally {
      block.release?.()
    }
  }
  if (nextStart !== normalized.start + normalized.length) {
    throw invalidInput('Scientific plane-series adapter received incomplete source blocks')
  }
}
