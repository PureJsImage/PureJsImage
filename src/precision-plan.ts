import { formatColorSemantics } from './canvas-color.ts'
import type { ImageCodec, ImageDecoder } from './codec.ts'
import type { PixelColorSemantics } from './color.ts'
import { convertedPixelColorSemantics, isConvertiblePixelFormat } from './convert.ts'
import { rejectOperation, unsupportedOperation } from './errors.ts'
import {
  drawingPixelFormat,
  isMetadataOperation,
  isRowFilter,
  normalizedRotation,
  type PipelineOperation,
  rotationDimensions,
  rotationPixelFormat,
  warpSize,
} from './pipeline.ts'
import { replacesSourceColor } from './pipeline-color.ts'
import {
  isByteColorFormat,
  normalizedPixelFormat,
  type PixelFormat,
  pixelStorage,
} from './pixel.ts'
import { createResizeTransform } from './resize.ts'

export type PrecisionPlanMemoryClass = 'streaming-rows' | 'temporary-storage' | 'full-frame'
export type PrecisionPlanStageReason =
  | 'decoder-output'
  | 'byte-preserving-transform'
  | 'native-transform'
  | 'caller-conversion'
  | 'encoder-required'

export interface PrecisionPlanStageDescription {
  readonly operation: string
  readonly reason: PrecisionPlanStageReason
  readonly inputWidth: number
  readonly inputHeight: number
  readonly outputWidth: number
  readonly outputHeight: number
  readonly inputFormat: PixelFormat
  readonly outputFormat: PixelFormat
  readonly inputColorSemantics?: PixelColorSemantics
  readonly outputColorSemantics?: PixelColorSemantics
  readonly exactBytes: boolean
  readonly precisionLoss: boolean
  readonly precisionLossReason?: string
  readonly memoryClass: PrecisionPlanMemoryClass
}

export interface PrecisionExecutionPlanDescription {
  readonly version: 1
  readonly stages: readonly PrecisionPlanStageDescription[]
  readonly outputFormat: PixelFormat
  readonly outputColorSemantics?: PixelColorSemantics
}

export const hasFullRangeBytes = (format: PixelFormat, depths?: readonly number[]): boolean =>
  isByteColorFormat(format) && !depths?.some((depth) => depth !== 8)

/** AVIF accepts native 16-bit rows only when encoding at 10 or 12 bits. */
export const encoderPixelFormatsFor = (
  codec: ImageCodec | undefined,
  options: Extract<PipelineOperation, { type: 'encode' }>['options'],
): ImageCodec['encoderPixelFormats'] => {
  const formats = codec?.encoderPixelFormats
  if (codec?.format !== 'avif') return formats
  return 'bitDepth' in options && (options.bitDepth === 10 || options.bitDepth === 12)
    ? formats
    : formats?.filter(isByteColorFormat)
}

export const unsupportedEncoderColor = (format: string) =>
  unsupportedOperation(`${format} encoder does not accept the current pixel color semantics`)

const isOutputOption = (type: PipelineOperation['type']) =>
  type === 'encode' || isMetadataOperation(type)

const bytePreservingOperation = (operation: PipelineOperation): boolean => {
  const { type } = operation
  if (type === 'crop' || type === 'autoOrient' || type === 'flip' || type === 'flop') {
    return true
  }
  return type === 'rotate' && normalizedRotation(operation.degrees) % 90 === 0
}

const transformAcceptsPixelFormat = (
  operation: PipelineOperation,
  format: PixelFormat,
): boolean => {
  const { type } = operation
  if (isOutputOption(type)) {
    return true
  }
  if (type === 'to8Bit') return pixelStorage(format).layout === 'interleaved'
  if (type === 'window') return format.startsWith('gray')
  if (type === 'convertPixelFormat') return !operation.byteAlpha || isByteColorFormat(format)
  if (type === 'extractChannel')
    return isByteColorFormat(format) && operation.channel < pixelStorage(format).channels
  if (type === 'lut') {
    return format === 'gray8' || (format === 'rgba8' && operation.options.format === 'rgba8')
  }
  if (type === 'resize') return isConvertiblePixelFormat(format)
  if (bytePreservingOperation(operation)) return pixelStorage(format).layout === 'interleaved'
  if (type === 'rotate' || type === 'warp' || isRowFilter(operation)) {
    return isByteColorFormat(format)
  }
  return false
}

export function checkTransformPixelFormat(operation: PipelineOperation, format: PixelFormat): void {
  if (transformAcceptsPixelFormat(operation, format)) return
  const alpha = operation.type === 'convertPixelFormat' && operation.byteAlpha
  const hint =
    (alpha || isRowFilter(operation) || operation.type === 'warp') &&
    !isByteColorFormat(format) &&
    pixelStorage(format).layout === 'interleaved'
  rejectOperation(
    `${alpha ? 'Alpha editing' : operation.type} does not support ${format} pixels${hint ? '. Call to8Bit() first to opt in to display bytes' : ''}`,
  )
}

interface PlanOptions {
  readonly width: number
  readonly height: number
  readonly pixelFormat: PixelFormat
  readonly colorSemantics?: PixelColorSemantics | undefined
  readonly operations: readonly PipelineOperation[]
  readonly encoderFormat: string
  readonly encoderPixelFormats?: ImageCodec['encoderPixelFormats']
  readonly encoderAcceptsColorSemantics?: ImageCodec['acceptsColorSemantics']
  readonly decoderExecution?: ImageDecoder['execution']
  readonly requireExplicitConversion?: boolean
  readonly sourceOrientation?: 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8
}

interface OutputStep {
  readonly operation: string
  readonly outputWidth: number
  readonly outputHeight: number
  readonly outputFormat: PixelFormat
  readonly outputColorSemantics: PixelColorSemantics | undefined
  readonly precisionLossReason: string | undefined
}

// Execution needs the output of each step. Only explainImage and variants
// need a frozen description with both sides of every transition.
export function describePrecisionExecution(
  options: PlanOptions,
): PrecisionExecutionPlanDescription {
  const stages: PrecisionPlanStageDescription[] = []
  const { decoderExecution } = options
  let width = options.width
  let height = options.height
  let format = decoderExecution?.nativePixelFormat ?? options.pixelFormat
  let semantics = decoderExecution?.inputColorSemantics ?? options.colorSemantics
  const outputFormat = walkPrecision(options, (step, op, warpMemory) => {
    const {
      operation: type,
      outputFormat,
      outputWidth,
      outputHeight,
      outputColorSemantics,
      precisionLossReason,
    } = step
    const exactBytes = op
      ? bytePreservingOperation(op) || (op.type === 'to8Bit' && !precisionLossReason)
      : type === 'decode' && decoderExecution?.precisionLoss !== true
    const reason =
      type === 'decode'
        ? 'decoder-output'
        : !op
          ? 'encoder-required'
          : type === 'convertPixelFormat' || type === 'to8Bit'
            ? 'caller-conversion'
            : exactBytes
              ? 'byte-preserving-transform'
              : 'native-transform'
    const memory =
      type === 'decode' && decoderExecution?.fullFrameFallbackReasons.length
        ? 'full-frame'
        : (warpMemory ??
          (type === 'autoOrient' ||
          type === 'flip' ||
          (op?.type === 'rotate' && normalizedRotation(op.degrees) !== 0)
            ? 'temporary-storage'
            : 'streaming-rows'))
    stages.push(
      Object.freeze({
        operation: type,
        reason,
        inputWidth: width,
        inputHeight: height,
        outputWidth,
        outputHeight,
        inputFormat: format,
        outputFormat,
        ...(semantics && { inputColorSemantics: semantics }),
        ...(outputColorSemantics && { outputColorSemantics }),
        exactBytes,
        precisionLoss: precisionLossReason !== undefined,
        ...(precisionLossReason && { precisionLossReason }),
        memoryClass: memory,
      }),
    )
    width = outputWidth
    height = outputHeight
    format = outputFormat
    semantics = outputColorSemantics
  })
  return Object.freeze({
    version: 1,
    stages: Object.freeze(stages),
    outputFormat,
    ...(semantics === undefined ? {} : { outputColorSemantics: semantics }),
  })
}

export function planPrecision(options: PlanOptions) {
  const stages: OutputStep[] = []
  const outputFormat = walkPrecision(options, (step) => stages.push(step))
  return { stages, outputFormat }
}

function walkPrecision(
  options: PlanOptions,
  visit: (
    step: OutputStep,
    operation?: PipelineOperation,
    warpMemory?: PrecisionPlanMemoryClass,
  ) => void,
) {
  const { decoderExecution, encoderFormat, encoderPixelFormats } = options
  let width = options.width
  let height = options.height
  let format = options.pixelFormat
  let sampleDepths = decoderExecution?.sampleBitDepths
  let semantics = options.colorSemantics

  function add(
    operation: string,
    precisionLossReason?: string,
    op?: PipelineOperation,
    warpMemory?: PrecisionPlanMemoryClass,
  ) {
    const step = {
      operation,
      outputWidth: width,
      outputHeight: height,
      outputFormat: format,
      outputColorSemantics: semantics,
      precisionLossReason,
    }
    visit(step, op, warpMemory)
  }
  add(
    'decode',
    decoderExecution?.precisionLoss
      ? 'Requested decoder output changes native numeric or color values'
      : undefined,
  )
  for (const operation of options.operations) {
    const { type } = operation
    if (isOutputOption(type)) {
      continue
    }
    checkTransformPixelFormat(operation, format)
    const inputFormat = format
    if (
      type === 'warp' ||
      isRowFilter(operation) ||
      (type === 'convertPixelFormat' && operation.byteAlpha)
    ) {
      format = drawingPixelFormat(operation, format)
      if ('checkFormat' in operation) operation.checkFormat?.(format)
      if (semantics?.alpha === 'premultiplied') {
        rejectOperation(`${type} requires straight alpha`)
      }
      if (sampleDepths?.some((depth) => depth !== 8)) {
        rejectOperation(`${type} requires full-range 8-bit channels`)
      }
      if (format !== inputFormat) {
        semantics = convertedPixelColorSemantics(semantics, format)
        sampleDepths = undefined
      }
    }
    const inputWidth = width
    const inputHeight = height
    if (type === 'warp') {
      ;({ width, height } = warpSize(operation.warp, width, height))
    } else if (type === 'crop') {
      width = operation.width
      height = operation.height
    } else if (type === 'resize') {
      const dimensions = createResizeTransform(width, height, format, operation, semantics)
      width = dimensions.width
      height = dimensions.height
      format = dimensions.pixelFormat
      semantics = formatColorSemantics(semantics, format)
    } else if (type === 'rotate') {
      const dimensions = rotationDimensions(width, height, operation.degrees)
      width = dimensions.width
      height = dimensions.height
      if (normalizedRotation(operation.degrees) % 90 !== 0) {
        format = rotationPixelFormat(format, operation.options.background)
        if (format !== inputFormat) {
          semantics = convertedPixelColorSemantics(semantics, format)
          sampleDepths = undefined
        }
      }
    } else if (type === 'autoOrient' && (options.sourceOrientation ?? 1) >= 5) {
      const originalWidth = width
      width = height
      height = originalWidth
    }
    const scaledBytes = type === 'to8Bit' && !hasFullRangeBytes(format, sampleDepths)
    const channelConversion =
      type === 'convertPixelFormat' || type === 'grayscale' || type === 'extractChannel'
    if (scaledBytes || type === 'window' || channelConversion || type === 'lut') {
      sampleDepths = undefined
      format =
        type === 'convertPixelFormat' || type === 'lut'
          ? operation.options.format
          : channelConversion
            ? 'gray8'
            : normalizedPixelFormat(format)
      semantics = replacesSourceColor(operation)
        ? undefined
        : convertedPixelColorSemantics(semantics, format)
    }

    const warpMemory =
      operation.type === 'warp'
        ? operation.warp.plan(inputWidth, inputHeight, format).memoryClass
        : undefined
    add(
      type,
      scaledBytes
        ? 'Caller requested display bytes with to8Bit()'
        : type === 'window' && inputFormat !== format
          ? 'Caller-requested window maps native samples to display bytes'
          : channelConversion && inputFormat !== format
            ? `Caller requested ${inputFormat} to ${format} conversion`
            : undefined,
      operation,
      warpMemory,
    )
  }
  if (!encoderPixelFormats?.includes(format)) {
    const converted = normalizedPixelFormat(format)
    if (options.requireExplicitConversion && pixelStorage(format).bytesPerSample > 1) {
      rejectOperation(
        `${encoderFormat} requires an explicit convertPixelFormat from ${format}; precision is never reduced implicitly`,
      )
    }
    const reason = `${encoderFormat} encoder does not accept ${format} pixels directly`
    format = converted
    semantics = undefined
    add(`encode:${encoderFormat}:conversion`, reason)
  }
  if (semantics !== undefined && options.encoderAcceptsColorSemantics?.(semantics) === false) {
    throw unsupportedEncoderColor(encoderFormat)
  }

  return format
}

/** Negotiate source sample precision before reading transform rows. */
export const negotiateEncoderOptions = (
  decoder: ImageDecoder,
  codec: ImageCodec,
  operations: readonly PipelineOperation[],
  requested: unknown,
  preserveIcc = false,
  outputFormat = decoder.pixelFormat,
): unknown => {
  const execution = decoder.execution
  if (!execution && !preserveIcc) return requested
  const replaced = operations.some(replacesSourceColor)
  if (preserveIcc && replaced)
    rejectOperation('Cannot preserve a source ICC profile after windowing or extracting alpha')
  if (!execution) return requested
  const luminanceChanged = operations.some(({ type }) => type === 'window' || type === 'lut')
  const storageChanged =
    luminanceChanged ||
    operations.some(
      ({ type }) =>
        (type === 'to8Bit' && !hasFullRangeBytes(decoder.pixelFormat, execution.sampleBitDepths)) ||
        type === 'convertPixelFormat' ||
        type === 'grayscale' ||
        type === 'extractChannel',
    )
  if (
    !storageChanged &&
    codec.format !== execution.encodingDefaults?.format &&
    execution.sampleBitDepths.some(
      (depth) => depth !== pixelStorage(decoder.pixelFormat).bytesPerSample * 8,
    )
  ) {
    rejectOperation(
      `${codec.format} cannot preserve the source sample ranges; use explicit convertPixelFormat`,
    )
  }
  const semantics = replaced ? undefined : decoder.colorSemantics
  if (
    !codec.acceptsColorSemantics &&
    semantics &&
    (semantics.primaries !== 'srgb' ||
      semantics.transfer.kind !== 'srgb' ||
      (semantics.alpha !== 'none' && semantics.alpha !== 'straight')) &&
    !(preserveIcc && semantics.icc?.relevance === 'emitted-pixels')
  ) {
    rejectOperation(`${codec.format} requires an explicit color or alpha conversion`)
  }
  if (
    codec.format !== execution.encodingDefaults?.format ||
    typeof requested !== 'object' ||
    requested === null ||
    Array.isArray(requested)
  )
    return requested
  if (luminanceChanged) {
    rejectOperation(
      `${codec.format} cannot inherit source color semantics after a display window or LUT`,
    )
  }
  // An alpha mask drops the source tone curve but still has the same geometry.
  const { intrinsicSize, sampleBitDepth, alphaBitDepth, toneMapping, ...defaults } =
    execution.encodingDefaults.options
  const oriented = operations.some((op) => op.type === 'autoOrient')
  const geometryChanged =
    oriented ||
    operations.some(
      ({ type }) => type === 'crop' || type === 'resize' || type === 'rotate' || type === 'warp',
    )
  return {
    ...defaults,
    ...(!storageChanged ? { sampleBitDepth, alphaBitDepth } : {}),
    ...(!replaced && toneMapping !== undefined ? { toneMapping } : {}),
    ...(!geometryChanged && intrinsicSize !== undefined ? { intrinsicSize } : {}),
    ...(oriented ? { orientation: 1 } : {}),
    ...(!storageChanged &&
    outputFormat.startsWith('rgba') &&
    !decoder.pixelFormat.startsWith('rgba')
      ? { alphaBitDepth: pixelStorage(outputFormat).bytesPerSample * 8 }
      : {}),
    ...requested,
  }
}
