import type { ImageDecoder } from './codec.ts'
import {
  type JpegWorkingFrame,
  jpegWorkingFrame,
  needsChromaDetail,
  subsampling,
} from './decode-scale.ts'
import { trialReservation } from './encode-trials.ts'
import { invalidInput, missingEncoder, unsupportedOperation } from './errors.ts'
import {
  type DirectImageExecutionPlanTarget,
  directImageExecutionPlan,
  type ExplainImageOptions,
  type ImageExecutionPlanTarget,
  imageExecutionPlanInput,
} from './execution-plan-contract.ts'
import {
  type DecodeScaleDenominator,
  type ExecutionContext,
  planOutput,
  prepareDecode,
  type Region,
  readOrientation,
  readPreserved,
  selectDecodeScaleDenominator,
} from './executor.ts'
import { validateImageDimensions } from './limits.ts'
import type { ExifOrientation } from './orient.ts'
import { frameSelection, isMetadataOperation, metadataSelection } from './pipeline.ts'
import { decodeColorOptions } from './pipeline-color.ts'
import { pixelBytesPerPixel } from './pixel.ts'
import {
  describePrecisionExecution,
  encoderPixelFormatsFor,
  negotiateEncoderOptions,
  type PrecisionExecutionPlanDescription,
} from './precision-plan.ts'
import { withSourceSession } from './source.ts'
import {
  encoderStorage,
  measurePass,
  thumbnail,
  validateBudget,
  WorkingFrame,
  type WorkingMemoryPlan,
} from './working-memory.ts'

export interface ImageExecutionPlanDescription {
  readonly version: 1
  readonly source: {
    readonly format: string
    readonly width: number
    readonly height: number
    readonly pixelFormat: string
  }
  readonly requestedOperations: readonly string[]
  readonly decoderCapabilities: {
    readonly sequential: boolean
    readonly regionDecode: boolean
    readonly scaledDecode: boolean
    readonly progressive: boolean
  }
  readonly decoderRegion: Region
  readonly scaleDenominator: DecodeScaleDenominator
  readonly pushedOperations: readonly string[]
  readonly remainingStages: readonly string[]
  readonly eliminatedStages: readonly string[]
  readonly fullFrameFallbackReasons: readonly string[]
  readonly output: { readonly format: string; readonly width: number; readonly height: number }
  readonly precision: PrecisionExecutionPlanDescription
  readonly io: { readonly metadataReads: 'codec-dependent'; readonly pixelDecode: boolean }
  readonly orientation: number
  readonly decoderExecution?: ImageDecoder['execution']
  readonly encoderNegotiation: Readonly<{
    pixelFormat: string
    options: unknown
    alphaConversion: 'none' | 'composite-over-background'
  }>
  readonly workingMemory?: WorkingMemoryPlan
  readonly memoryEstimate: Readonly<{
    decoderWorkingBytes: number | null
    outputPixelBytes: number
    fullFrameTransform: boolean
  }>
}

const explainImageInSession = async (
  input: ReturnType<ImageExecutionPlanTarget[typeof imageExecutionPlanInput]>,
  options: Readonly<ExplainImageOptions> = {},
  inspected?: (frame: JpegWorkingFrame, orientation: ExifOrientation) => void,
): Promise<ImageExecutionPlanDescription> => {
  const context: ExecutionContext = input.context
  const operations = input.operations
  if (!context.codec.createDecoder)
    throw unsupportedOperation(`${context.codec.format} decoding is not implemented`)
  const { maxWorkingBytes, destination = 'collect' } = options
  if (destination !== 'collect' && destination !== 'sink')
    throw invalidInput('Invalid memory plan destination')
  const layout = maxWorkingBytes === undefined ? undefined : new WorkingFrame()
  if (maxWorkingBytes !== undefined) validateBudget(context, maxWorkingBytes)
  const request = layout ? thumbnail(operations) : undefined
  const keepIcc = operations.some((operation) => operation.type === 'keepIcc')
  const preserved = operations.some((op) => op.type === 'keepXmp')
    ? await readPreserved(context, operations, options.signal)
    : keepIcc && context.codec.preservedMetadata
      ? await context.codec.preservedMetadata(context.source, context.limits, {
          icc: true,
          exif: false,
          ...frameSelection(context, options.signal),
        })
      : undefined
  const preserveIcc = preserved?.icc !== undefined
  const selection = metadataSelection(context, options.signal)
  const sourceOrientation = await readOrientation(context, operations, options.signal)
  const planning = prepareDecode(context.codec.format, operations, sourceOrientation)
  const decoder = await context.codec.createDecoder(context.source, context.limits, {
    ...planning.options,
    ...(layout && { [jpegWorkingFrame]: layout }),
    tolerantDecoding: context.tolerantDecoding,
    preserveIcc,
    ...selection,
    ...(context.alphaOutput === undefined ? {} : { alphaOutput: context.alphaOutput }),
    ...(context.hdrOutput === undefined ? {} : { hdrOutput: context.hdrOutput }),
    ...decodeColorOptions(context.codec.format, operations, context.colorOutput),
  })
  const { output, decoderRegion, scaleDenominator, regionDecode, fallback, cropped } =
    planning.resolve(decoder)
  const outputCodec = context.registry.get(output.format)
  if (!outputCodec?.createEncoder) throw missingEncoder(output.format, outputCodec)
  const width = decoderRegion.width / scaleDenominator
  const height = decoderRegion.height / scaleDenominator
  const precision = describePrecisionExecution({
    width,
    height,
    pixelFormat: decoder.pixelFormat,
    colorSemantics: decoder.colorSemantics,
    operations: output.window ? [output.window, ...output.stages] : output.stages,
    requireExplicitConversion: context.codec.format === 'jpegxl',
    decoderExecution: decoder.execution,
    encoderFormat: output.format,
    encoderPixelFormats: encoderPixelFormatsFor(outputCodec, output.options),
    encoderAcceptsColorSemantics: outputCodec.acceptsColorSemantics,
    sourceOrientation,
  })
  for (const stage of precision.stages) {
    if (stage.operation === 'warp')
      validateImageDimensions(stage.outputWidth, stage.outputHeight, 1, context.limits)
  }
  const encoderOptions = negotiateEncoderOptions(
    decoder,
    outputCodec,
    operations,
    output.options,
    preserveIcc,
    precision.outputFormat,
  )
  const finalStage = precision.stages[precision.stages.length - 1]
  const workingMemory =
    layout && request && maxWorkingBytes !== undefined
      ? measurePass(
          layout.frame,
          sourceOrientation,
          [
            {
              ...request,
              stages: output.stages,
              name: 'output',
              key: 'output',
              width: finalStage?.outputWidth ?? width,
              height: finalStage?.outputHeight ?? height,
              scaleDenominator,
              collect: destination === 'collect',
            },
          ],
          maxWorkingBytes,
          scaleDenominator,
        )
      : undefined
  if (layout) inspected?.(layout.frame, sourceOrientation)
  return Object.freeze({
    version: 1,
    source: Object.freeze({
      format: context.codec.format,
      width: decoder.width,
      height: decoder.height,
      pixelFormat: decoder.pixelFormat,
    }),
    requestedOperations: Object.freeze(
      operations.map((operation) =>
        operation.type === 'encode' ? `encode:${operation.format}` : operation.type,
      ),
    ),
    decoderCapabilities: Object.freeze({ ...decoder.capabilities, regionDecode }),
    decoderRegion: Object.freeze({ ...decoderRegion }),
    scaleDenominator,
    pushedOperations: Object.freeze([
      ...(cropped && regionDecode ? ['crop'] : []),
      ...(scaleDenominator === 1 ? [] : ['resize']),
    ]),
    remainingStages: Object.freeze(output.stages.map((operation) => operation.type)),
    eliminatedStages: Object.freeze(
      operations
        .filter(
          (operation) =>
            isMetadataOperation(operation.type) ||
            (operation.type === 'to8Bit' && !output.stages.includes(operation)) ||
            (operation.type === 'autoOrient' && sourceOrientation === 1),
        )
        .map((operation) => operation.type),
    ),
    fullFrameFallbackReasons: Object.freeze([
      ...(fallback ? ['decoder does not support region decoding'] : []),
      ...(decoder.execution?.fullFrameFallbackReasons ?? []),
    ]),
    output: Object.freeze({
      format: output.format,
      width: finalStage?.outputWidth ?? width,
      height: finalStage?.outputHeight ?? height,
    }),
    precision,
    orientation: decoder.execution?.orientation ?? sourceOrientation,
    ...(decoder.execution ? { decoderExecution: decoder.execution } : {}),
    encoderNegotiation: Object.freeze({
      pixelFormat: precision.outputFormat,
      options: encoderOptions,
      alphaConversion:
        precision.outputFormat.startsWith('rgba') &&
        (output.format === 'jpeg' ||
          (output.format === 'avif' &&
            typeof encoderOptions === 'object' &&
            encoderOptions !== null &&
            'background' in encoderOptions &&
            encoderOptions.background !== undefined))
          ? ('composite-over-background' as const)
          : ('none' as const),
    }),
    ...(workingMemory && { workingMemory }),
    memoryEstimate: Object.freeze({
      decoderWorkingBytes: workingMemory
        ? workingMemory.buffers.reduce(
            (bytes, buffer) =>
              buffer.kind === 'decoder' ||
              buffer.kind === 'coefficients' ||
              buffer.kind === 'decode-bands'
                ? bytes + buffer.bytes
                : bytes,
            0,
          )
        : (decoder.execution?.estimatedWorkingBytes ?? null),
      outputPixelBytes:
        (finalStage?.outputWidth ?? width) *
        (finalStage?.outputHeight ?? height) *
        pixelBytesPerPixel(precision.outputFormat),
      fullFrameTransform: precision.stages.some(
        (stage) => stage.operation !== 'decode' && stage.memoryClass !== 'streaming-rows',
      ),
    }),
    io: Object.freeze({
      metadataReads: 'codec-dependent' as const,
      pixelDecode: decoder.execution?.decodeDuringOpen ?? false,
    }),
  })
}

export function explainImage<Options extends ExplainImageOptions, Plan>(
  image: DirectImageExecutionPlanTarget<Options, Plan>,
  options?: Readonly<Options>,
): Promise<Plan>
export function explainImage(
  image: ImageExecutionPlanTarget,
  options?: Readonly<ExplainImageOptions>,
): Promise<ImageExecutionPlanDescription>
export async function explainImage(
  image: ImageExecutionPlanTarget | DirectImageExecutionPlanTarget<ExplainImageOptions, unknown>,
  options: Readonly<ExplainImageOptions> = {},
): Promise<unknown> {
  if (directImageExecutionPlan in image) return image[directImageExecutionPlan](options)
  const input = image[imageExecutionPlanInput]()
  return withSourceSession(input.context.source, () => explainImageInSession(input, options))
}

// JPEG quality trials use the ordinary resize for the first attempt. Smaller
// attempts use exact fill sizes, including height-first rounding on thin images.
export async function explainJpegTrials(
  image: ImageExecutionPlanTarget,
  limit: number,
  signal?: AbortSignal,
  visit?: (pass: WorkingMemoryPlan) => void,
) {
  if (!Number.isSafeInteger(limit) || limit < 1) throw invalidInput('Invalid JPEG file limit')
  const input = image[imageExecutionPlanInput]()
  const { options } = thumbnail(input.operations)
  if (options.optimize || options.progressive)
    throw unsupportedOperation('JPEG trials require the baseline writer')
  let header: { frame: JpegWorkingFrame; orientation: ExifOrientation } | undefined
  const explained = await withSourceSession(input.context.source, () =>
    explainImageInSession(
      input,
      {
        destination: 'sink',
        maxWorkingBytes: Number.MAX_SAFE_INTEGER,
        ...(signal && { signal }),
      },
      (frame, orientation) => {
        header = { frame, orientation }
      },
    ),
  )
  if (!header || !explained.workingMemory) throw unsupportedOperation('Missing JPEG trial bound')
  visit?.(explained.workingMemory)
  const { frame, orientation } = header
  const { width: w, height: h } = explained.output
  // Bound planning time independently of the input pixel limit.
  if (w + h > 8192)
    throw unsupportedOperation(
      'For JPEG size trials choose a width and height totaling at most 8192 pixels.',
    )
  let largest = {
    width: w,
    height: h,
    scaleDenominator: explained.scaleDenominator,
    pass: explained.workingMemory,
  }
  const { file } = encoderStorage({ width: w, height: h, options })
  const measure = (width: number, height: number) => {
    const { decoderRegion, stages } = planOutput(
      frame.width,
      frame.height,
      'jpeg',
      [{ type: 'autoOrient' }, { type: 'resize', width, height, fit: 'fill' }],
      orientation,
    )
    const matchChroma = needsChromaDetail(frame, (_w, _h, _crop, sampling) =>
      selectDecodeScaleDenominator(decoderRegion, stages, true, sampling),
    )
    const scaleDenominator = selectDecodeScaleDenominator(
      decoderRegion,
      stages,
      true,
      subsampling(frame.components, matchChroma),
    )
    const pass = measurePass(
      { ...frame, matchChroma },
      orientation,
      [
        {
          width,
          height,
          options,
          scaleDenominator,
          stages,
          name: 'output',
          key: 'output',
          collect: false,
        },
      ],
      Number.MAX_SAFE_INTEGER,
      scaleDenominator,
    )
    visit?.(pass)
    if (pass.requiredBytes > largest.pass.requiredBytes)
      largest = { width, height, scaleDenominator, pass }
  }
  // Each next dimension is rounded from the original aspect ratio. Include
  // both supersets since decoder scale and filter storage are not monotone.
  if (Math.max(w, h) > 32) {
    for (let x = 1; x < w; x++) measure(x, Math.max(1, Math.round((x * h) / w)))
    for (let y = 1; y < h; y++) measure(Math.max(1, Math.round((y * w) / h)), y)
  }
  // At fixed sampling the initial MCU count and quality bound every file.
  const trialBytes = trialReservation(limit, file)
  const requiredBytes = largest.pass.requiredBytes + trialBytes
  if (!Number.isSafeInteger(requiredBytes))
    throw unsupportedOperation('JPEG trial bound exceeds safe integer range')
  return { explained, largest, trialBytes, requiredBytes }
}
