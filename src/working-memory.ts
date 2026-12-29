import { MAX_ICC_PROFILE_BYTES } from './codecs/icc-limits.ts'
import {
  componentSide,
  type JpegSamplingInfo,
  type JpegWorkingFrame,
  jpegSubsampling,
  referenceJpegCodecs,
  subsampling,
} from './decode-scale.ts'
import { ImageError, invalidInput, limitExceeded, unsupportedOperation } from './errors.ts'
import type { ExecutionContext } from './executor.ts'
import { passBytes } from './pass-memory.ts'
import type { JpegEncodeOptions, PipelineOperation, ResizeOptions } from './pipeline.ts'
import { boxShrinkFactor, resizePlan } from './resize.ts'

export interface VariantBuffer {
  readonly kind:
    | 'decoder'
    | 'coefficients'
    | 'decode-bands'
    | 'orientation'
    | 'filters'
    | 'queued-rows'
    | 'encoder'
    | 'collection'
    | 'previous-outputs'
    | 'previous-filters'
  readonly bytes: number
  readonly outputs: readonly string[]
}

export interface ManagedMemoryBuffer extends Omit<VariantBuffer, 'kind'> {
  readonly kind: VariantBuffer['kind'] | 'headers' | 'icc' | 'trials'
}

export type WorkingMemoryBuffer = ManagedMemoryBuffer

export interface WorkingMemoryPlan {
  readonly maxWorkingBytes: number
  readonly requiredBytes: number
  readonly fits: boolean
  readonly buffers: readonly VariantBuffer[]
}

const MiB = 1024 * 1024
// Four 256 KiB source slots, a replacement slot, overlapping reader windows,
// entropy input, marker payloads, 16 DC/AC/quantization tables and DCT scratch.
export const decoderBytes = 2 * MiB

export const validateBudget = (context: ExecutionContext, limit: number) => {
  if (!Number.isSafeInteger(limit) || limit < 1) throw invalidInput('Invalid maxWorkingBytes')
  // What the picture needs is only known after its header.
  if (limit < decoderBytes)
    throw new ImageError(
      'LIMIT_EXCEEDED',
      `JPEG decoder needs at least ${decoderBytes} bytes before header inspection`,
      {
        details: {
          stage: 'plan',
          limit: 'maxWorkingBytes',
          unit: 'bytes',
          allowed: limit,
          bytesWritten: 0,
        },
      },
    )
  const codec = context.codec
  const reference = referenceJpegCodecs.get(codec)
  if (
    !reference ||
    reference.createDecoder !== codec.createDecoder ||
    reference.createEncoder !== codec.createEncoder ||
    reference.metadata !== codec.metadata ||
    context.resizeAccelerator ||
    context.threads
  )
    throw unsupportedOperation(
      'Working memory requires the single-threaded reference JPEG codec and resize',
    )
}

export const thumbnail = (operations: readonly PipelineOperation[]) => {
  const offset = operations[0]?.type === 'autoOrient' ? 1 : 0
  const resize = operations[offset]
  const output = operations[offset + 1]
  if (
    operations.length !== offset + 2 ||
    resize?.type !== 'resize' ||
    output?.type !== 'encode' ||
    output.format !== 'jpeg' ||
    output.options.preserveCoefficients
  )
    throw unsupportedOperation(
      'Working memory requires an optional autoOrient, one resize and JPEG output',
    )
  return { resize, options: output.options }
}

export interface MemoryOutput {
  readonly name: string
  readonly key: string
  readonly width: number
  readonly height: number
  readonly scaleDenominator: number
  readonly dcOnly?: boolean
  readonly stages: readonly PipelineOperation[]
  readonly options: JpegEncodeOptions
  readonly collect: boolean
}

const filterAxis = (
  input: number,
  scaled: number,
  count: number,
  kernel: ResizeOptions['kernel'],
) => {
  // The Lanczos3 window extends three source pixels on each side at unit scale.
  const taps =
    kernel === 'nearest'
      ? 1
      : kernel === 'bilinear'
        ? 2
        : Math.min(input, Math.ceil(6 * Math.max(1, input / scaled)) + 2)
  return { taps, bytes: (count + 1) * 4 + count * taps * 12 }
}

// Sort the 63 AC divisors before quality scaling. Take the minimum in
// each group of eight (seven in the last). For optimize use the smaller
// of the graphics and photo ramps, including the smaller chroma scale.
const lumaSteps = [10, 16, 24, 49, 58, 72, 92, 103]
const chromaSteps = [18, 47, 99, 99, 99, 99, 99, 99]
const optimizedLuma = [8, 14, 20, 23, 26, 29, 35, 38]
const optimizedChroma = [3, 7, 11, 13, 15, 17, 21, 23]

// Maximum no-run code lengths across the standard and graphics tables.
// Nine bits per zero pay for EOB, ZRL and the extra length of a run code.
const acLengths = [0, 3, 3, 4, 5, 5, 8, 9, 11, 16, 16]

const blockBytes = (options: JpegEncodeOptions, luma: boolean) => {
  const { quality = 80, optimize, progressive, restartInterval } = options
  const steps = optimize ? (luma ? optimizedLuma : optimizedChroma) : luma ? lumaSteps : chromaSteps
  const scale =
    (optimize ? 1.6 : 1) * (quality < 50 ? Math.floor(5000 / quality) : 200 - 2 * quality)
  // The orthonormal DCT preserves squared energy. Samples are at most
  // 128 in magnitude, plus 32 for optimized edge extension. Allow one
  // extra unit of norm for roundoff. Charge one bit per 16384 units of
  // energy up front, then deduct each category's minimum cost before rounding.
  const norm = optimize && luma ? 1281 : 1025
  let bits = 16 + 12 + norm ** 2 / 16384 // DC code and signed difference
  for (const [index, step] of steps.entries()) {
    const q = Math.max(1, Math.min(255, Math.floor((step * scale + 50) / 100)))
    let worst = optimize || progressive ? 16 : 9
    for (let size = 1; size <= 11; size++) {
      const minimum = (2 ** (size - 1) - 0.5) * q
      if (minimum > norm) break
      const code = optimize || progressive ? 16 : (acLengths[size] ?? 16)
      worst = Math.max(worst, code + size - minimum ** 2 / 16384)
    }
    bits += (index === 7 ? 7 : 8) * worst
  }
  // DC refinement adds one bit. Luma AC refinement adds at most one
  // 16-bit code and a sign or correction per position. Stuff every byte.
  // Each scan can pad by seven bits and write a two-byte restart per block.
  if (progressive) bits += 1 + (luma ? 63 * 17 : 0)
  const scans = progressive ? (luma ? 4 : 3) : 1
  return 2 * Math.ceil(bits / 8) + (restartInterval ? 4 * scans : 0)
}

export const encoderStorage = ({
  width,
  height,
  options,
}: Pick<MemoryOutput, 'width' | 'height' | 'options'>) => {
  const sampling =
    options.chromaSubsampling ?? (options.optimize && (options.quality ?? 80) >= 95 ? '444' : '420')
  const h = sampling === '444' ? 1 : 2
  const v = sampling === '420' ? 2 : 1
  const columns = Math.ceil(width / (8 * h))
  const mcus = columns * Math.ceil(height / (8 * v))
  const perMcu = h * v * blockBytes(options, true) + 2 * blockBytes(options, false)
  // The preamble, two quantizers, up to six scans and their Huffman
  // tables and final padding fit in 4096 bytes without metadata.
  const file = 4096 + mcus * perMcu
  const blocks = h * v + 2
  const sample = options.optimize ? Math.min(mcus, Math.floor(8192 / blocks)) : 0
  const coefficients = 128 * blocks * (options.progressive ? mcus : sample)
  // A baseline flush can include the sampled prefix plus the current MCU row.
  // The writer doubles capacity and copies its live prefix on take().
  const flush = options.progressive ? 128 * 1024 : 8192 + (columns + sample) * perMcu
  const scratch = width * v * 8 * 3 + 128 * 1024 + coefficients + 3 * flush
  return { scratch, file }
}

type Charge = (kind: VariantBuffer['kind'], bytes: number, outputs?: readonly string[]) => void

export function jpegReader(
  frame: JpegWorkingFrame,
  items: readonly Pick<MemoryOutput, 'name' | 'dcOnly' | 'scaleDenominator'>[],
  coefficientScale: number,
  add: Charge,
) {
  let profileBytes = 0
  if (frame.iccBytes !== undefined) {
    // Keep the chunks and assembled profile. A byte grid can double in Uint16.
    // The RGB table path also covers matrix curves (12 x 256 floats), gray
    // and CMYK axes. The color cache is reused one band at a time.
    const curves = (3 * 256 + 6 * 4096) * 4
    const colorCache = 2 * 16384 * 4
    const matrix = 3 * 9 * 8
    profileBytes = 4 * frame.iccBytes + curves + colorCache + matrix + 4096 + 4 * frame.width
  }
  add('decoder', decoderBytes + profileBytes)
  const horizontal = Math.max(...frame.components.map((c) => c.horizontalSampling))
  const vertical = Math.max(...frame.components.map((c) => c.verticalSampling))
  const columns = Math.ceil(frame.width / (8 * horizontal))
  const matched = !!frame.matchChroma
  if (frame.storage !== 'bands') {
    const side = frame.storage === 'progressive' ? 8 / coefficientScale : 8
    const mcus = columns * Math.ceil(frame.height / (8 * vertical))
    const bytes = frame.components.reduce((n, c, index) => {
      const stride = componentSide(side, matched, index)
      // Two possible 64-bit refinement masks per compact block.
      return (
        n +
        c.horizontalSampling * c.verticalSampling * (stride * stride * 2 + (stride < 8 ? 16 : 0))
      )
    }, 0)
    add('coefficients', mcus * bytes)
  }
  for (const [grid, group] of Map.groupBy(items, (item) =>
    item.dcOnly ? 'dc' : item.scaleDenominator,
  )) {
    const scale = grid === 'dc' ? 8 : grid
    const side = 8 / scale
    const planes = frame.components.reduce(
      (n, c) => n + columns * c.horizontalSampling * side * (c.verticalSampling + 2) * side,
      0,
    )
    const width = frame.width / scale
    const rgbBand = width * 3 * vertical * side
    add(
      'decode-bands',
      rgbBand +
        (matched && scale > 1 && grid !== 'dc'
          ? 3 * columns * horizontal * vertical * side * side
          : 2 * planes + width * 10 * frame.components.length),
      group.map((item) => item.name),
    )
  }
}

export function jpegResize(
  frame: Pick<JpegWorkingFrame, 'width' | 'height'>,
  orientation: number,
  items: readonly Omit<MemoryOutput, 'options' | 'collect'>[],
  add: Charge,
) {
  for (const group of Map.groupBy(items, (item) => item.key).values()) {
    const item = group[0]
    if (!item) continue
    const outputs = group.map((x) => x.name)
    let w = frame.width / item.scaleDenominator
    let h = frame.height / item.scaleDenominator
    // Use the executed order. A resize may move ahead of the turn, swapping
    // its requested axes and changing the frame retained for orientation.
    for (const stage of item.stages) {
      if (stage.type === 'autoOrient') {
        if (orientation === 2) add('orientation', w * 32 * 3, outputs)
        if (orientation > 2) {
          const retained = w * h * 3
          if (orientation >= 5) [w, h] = [h, w]
          add('orientation', retained + 512 * 1024 + 2 * w * 32 * 3, outputs)
        }
        continue
      }
      if (stage.type !== 'resize') throw unsupportedOperation('Unexpected JPEG thumbnail stage')
      const plan = resizePlan(w, h, stage)
      const linear = stage.colorSpace === 'linear-light'
      const sw = linear ? w : w / boxShrinkFactor(w, plan.scaledWidth, plan.kernel)
      const sh = linear ? h : h / boxShrinkFactor(h, plan.scaledHeight, plan.kernel)
      const x = filterAxis(sw, plan.scaledWidth, plan.contentWidth, plan.kernel)
      const y = filterAxis(sh, plan.scaledHeight, plan.contentHeight, plan.kernel)
      const box = sw !== w || sh !== h
      add('filters', x.bytes + y.bytes, outputs)
      const ring = (y.taps + 1) * plan.contentWidth * 3 * (linear ? 8 : 4) + sh + 4 * y.taps
      const paired = !linear && x.taps > 2 && sw !== plan.scaledWidth ? 512 * 1024 : 0
      w = plan.canvasWidth
      h = plan.canvasHeight
      add(
        'queued-rows',
        ring + paired + 2 * w * 32 * 4 + (box ? sw * 3 * (8 + 2 * 32) : 0),
        outputs,
      )
    }
  }
}

export function jpegWriter(
  item: Pick<MemoryOutput, 'name' | 'width' | 'height' | 'options' | 'collect'>,
  add: Charge,
) {
  const { scratch, file } = encoderStorage(item)
  add('encoder', scratch, [item.name])
  if (item.collect) add('collection', file * 2, [item.name])
}

export const measurePass = (
  frame: JpegWorkingFrame,
  orientation: number,
  items: readonly MemoryOutput[],
  maxWorkingBytes: number,
  coefficientScale: number,
) => {
  const buffers: VariantBuffer[] = []
  const names = items.map((item) => item.name)
  let requiredBytes = 0
  const add = (kind: VariantBuffer['kind'], bytes: number, outputs: readonly string[] = names) => {
    if (bytes === 0) return
    requiredBytes += bytes
    if (!Number.isSafeInteger(requiredBytes) || bytes < 0)
      throw limitExceeded('Working memory bound exceeds safe integer range')
    buffers.push(Object.freeze({ kind, bytes, outputs: Object.freeze(outputs) }))
  }
  jpegReader(frame, items, coefficientScale, add)
  jpegResize(frame, orientation, items, add)
  for (const item of items) jpegWriter(item, add)
  return Object.freeze({
    maxWorkingBytes,
    requiredBytes,
    fits: requiredBytes <= maxWorkingBytes,
    buffers: Object.freeze(buffers),
  })
}

/** The conversion owns the outer source cache. Trials use a sink pass
 * and reserve their two files separately from the writer. */
export function jpegConversionMemory(
  pass: WorkingMemoryPlan,
  headers: number,
  trialBytes?: number,
) {
  const outputs = ['output']
  const buffers: WorkingMemoryBuffer[] = [{ kind: 'headers', bytes: headers, outputs }]
  for (const buffer of pass.buffers) {
    if (buffer.kind === 'decoder' && buffer.bytes > decoderBytes) {
      buffers.push({ ...buffer, bytes: decoderBytes })
      buffers.push({ kind: 'icc', bytes: buffer.bytes - decoderBytes, outputs: buffer.outputs })
    } else {
      if (trialBytes !== undefined && buffer.kind === 'collection')
        throw invalidInput('JPEG trials require a sink pass')
      buffers.push(buffer)
    }
  }
  if (trialBytes !== undefined) buffers.push({ kind: 'trials', bytes: trialBytes, outputs })
  return { buffers, requiredBytes: passBytes(buffers) }
}

// A coefficient decoder reopens after header inspection. Check the actual
// frame again before allocating, even for caller-provided mutable sources.
export class WorkingFrame {
  #frame?: JpegWorkingFrame
  #iccBytes?: number
  checkProfile(bytes: number) {
    if (bytes > MAX_ICC_PROFILE_BYTES)
      throw limitExceeded(`JPEG ICC profile exceeds ${MAX_ICC_PROFILE_BYTES} bytes`)
    if (this.inspectOnly) this.#iccBytes = Math.max(bytes, this.#iccBytes ?? 0)
    else if (this.#iccBytes === undefined || bytes > this.#iccBytes)
      throw unsupportedOperation(
        'There is no memory bound for a JPEG ICC profile that appears or grows after planning.',
      )
  }
  inspectOnly = true
  get header(): (import('./codec.ts').ImageDecoder & JpegSamplingInfo) | undefined {
    if (!this.inspectOnly || !this.#frame) return undefined
    const { width, height, storage } = this.#frame
    return {
      [jpegSubsampling]: subsampling(this.#frame.components, this.#frame.matchChroma),
      width,
      height,
      pixelFormat: 'rgb8',
      capabilities: {
        sequential: true,
        regionDecode: false,
        scaledDecode: true,
        progressive: storage === 'progressive',
      },
      decode() {
        throw invalidInput('Cannot decode pixels from a JPEG header')
      },
    }
  }
  get frame() {
    if (!this.#frame) throw unsupportedOperation('Decoder did not supply a working memory bound')
    return this.#iccBytes === undefined ? this.#frame : { ...this.#frame, iccBytes: this.#iccBytes }
  }
  check(frame: JpegWorkingFrame) {
    const before = this.#frame
    if (
      before &&
      (before.width !== frame.width ||
        before.height !== frame.height ||
        before.storage !== frame.storage ||
        before.matchChroma !== frame.matchChroma ||
        before.components.length !== frame.components.length ||
        before.components.some(
          (c, i) =>
            c.horizontalSampling !== frame.components[i]?.horizontalSampling ||
            c.verticalSampling !== frame.components[i]?.verticalSampling,
        ))
    )
      throw invalidInput('JPEG frame changed after memory planning')
    this.#frame = frame
  }
}
