import type { DecodeRequest, DecoderOptions, ImageDecoder } from '../codec.ts'
import {
  type DecodeScalePlan,
  type DecodeScales,
  decodeScales,
  type JpegSubsampling,
  jpegSubsampling,
  jpegWorkingFrame,
  plannedDecodeScale,
  subsampling,
} from '../decode-scale.ts'
import { invalidInput } from '../errors.ts'
import { type ImageLimits, validateImageDimensions } from '../limits.ts'
import { type PixelBlock, resumePixelBlocks } from '../pixel.ts'
import type { ScientificPlaneStorage } from '../scientific/dataset.ts'
import type { ImageSource } from '../source.ts'
import type { JpegAcceleration } from './jpeg.ts'
import {
  type BaselineJpeg,
  decodeBaselineJpeg,
  decodeProgressiveJpeg,
  type InverseDct,
  type JpegCoefficientRenderImage,
  type JpegRegion,
  parseBaselineJpegSource,
  parseCoefficientJpegSource,
  type ThumbnailDecoder,
} from './jpeg-baseline.ts'

const region = (width: number, height: number, request: DecodeRequest = {}): JpegRegion => {
  const x = request.x ?? 0
  const y = request.y ?? 0
  const outputWidth = request.width ?? width - x
  const outputHeight = request.height ?? height - y
  if (
    !Number.isSafeInteger(x) ||
    !Number.isSafeInteger(y) ||
    !Number.isSafeInteger(outputWidth) ||
    !Number.isSafeInteger(outputHeight) ||
    x < 0 ||
    y < 0 ||
    outputWidth < 1 ||
    outputHeight < 1
  ) {
    throw invalidInput('JPEG decode region is invalid')
  }
  if (x + outputWidth > width || y + outputHeight > height) {
    throw invalidInput(
      `Decode region ${x},${y} ${outputWidth}x${outputHeight} exceeds ${width}x${height}`,
    )
  }
  return { x, y, width: outputWidth, height: outputHeight }
}

// One MCU row is the smallest part. Entropy decoding only moves down.
const mcuRows = (jpeg: BaselineJpeg | JpegCoefficientRenderImage): ScientificPlaneStorage => ({
  tile: [jpeg.width, Math.min(jpeg.height, jpeg.maximumVerticalSampling * 8)],
  forward: true,
  // The colors of the last rows are smoothed with the rows below them.
  ahead: 1,
})

const scaleDenominator = (request: DecodeRequest): 1 | 2 | 4 | 8 => {
  const scale = request.scaleDenominator ?? 1
  if (scale !== 1 && scale !== 2 && scale !== 4 && scale !== 8) {
    throw invalidInput('JPEG decode scale denominator must be 1, 2, 4, or 8')
  }
  return scale
}

async function* acceleratedRows(
  accelerated: AsyncIterable<PixelBlock>,
  reference: AsyncIterable<PixelBlock>,
): AsyncGenerator<PixelBlock> {
  const iterator = accelerated[Symbol.asyncIterator]()
  let emitted = 0
  try {
    while (true) {
      let result: IteratorResult<PixelBlock>
      try {
        result = await iterator.next()
      } catch {
        break
      }
      if (result.done) return
      emitted = Math.max(emitted, result.value.y + result.value.height)
      yield result.value
    }
  } finally {
    try {
      await iterator.return?.()
    } catch {}
  }
  yield* resumePixelBlocks(reference, emitted)
}

class JpegDecoder implements ImageDecoder {
  readonly width: number
  readonly height: number
  readonly pixelFormat = 'rgb8' as const
  readonly capabilities = Object.freeze({
    sequential: true,
    regionDecode: true,
    scaledDecode: true,
    progressive: false,
  })
  readonly storage?: ScientificPlaneStorage
  readonly [decodeScales]?: DecodeScales
  readonly [jpegSubsampling]: JpegSubsampling | undefined
  readonly #jpeg: BaselineJpeg
  readonly #accelerations: readonly JpegAcceleration[]
  readonly #tolerantDecoding: boolean

  constructor(
    jpeg: BaselineJpeg,
    accelerations: readonly JpegAcceleration[],
    tolerantDecoding: boolean,
  ) {
    this.width = jpeg.width
    this.height = jpeg.height
    this[jpegSubsampling] = subsampling(jpeg.components)
    this.#jpeg = jpeg
    this.#accelerations = accelerations
    this.#tolerantDecoding = tolerantDecoding
    if (!accelerations.length) {
      this.storage = mcuRows(jpeg)
      this[decodeScales] = ([first = 1, ...others]) =>
        decodeBaselineJpeg(
          jpeg,
          region(this.width / first, this.height / first),
          first,
          undefined,
          tolerantDecoding,
          undefined,
          others,
        )
    }
  }

  async *decode(request: DecodeRequest = {}): AsyncGenerator<PixelBlock> {
    const scale = scaleDenominator(request)
    const output = region(Math.ceil(this.width / scale), Math.ceil(this.height / scale), request)
    for (const acceleration of this.#accelerations) {
      if (!acceleration.decode) continue
      let accelerated: AsyncIterable<PixelBlock> | undefined
      try {
        accelerated = await acceleration.decode({
          jpeg: this.#jpeg,
          region: output,
          scaleDenominator: scale,
          tolerantDecoding: this.#tolerantDecoding,
        })
      } catch {
        continue
      }
      if (!accelerated) continue

      yield* acceleratedRows(
        accelerated,
        decodeBaselineJpeg(this.#jpeg, output, scale, undefined, this.#tolerantDecoding),
      )
      return
    }
    yield* decodeBaselineJpeg(
      this.#jpeg,
      output,
      scale,
      undefined,
      this.#tolerantDecoding,
      undefined,
      undefined,
      request.counter,
    )
  }
}

class ProgressiveJpegDecoder implements ImageDecoder {
  readonly [jpegSubsampling]: JpegSubsampling | undefined
  readonly width: number
  readonly height: number
  readonly pixelFormat = 'rgb8' as const
  readonly capabilities: ImageDecoder['capabilities']
  readonly storage: ScientificPlaneStorage
  readonly #jpeg: JpegCoefficientRenderImage

  readonly #acceleration: JpegAcceleration | undefined

  constructor(
    jpeg: JpegCoefficientRenderImage,
    progressive: boolean,
    acceleration?: JpegAcceleration,
  ) {
    this.width = jpeg.width
    this.height = jpeg.height
    this.#jpeg = jpeg
    this.#acceleration = acceleration
    this.storage = mcuRows(jpeg)
    this[jpegSubsampling] = subsampling(jpeg.components)
    this.capabilities = Object.freeze({
      sequential: true,
      regionDecode: false,
      scaledDecode: true,
      progressive,
    })
  }

  async *decode(request: DecodeRequest = {}): AsyncGenerator<PixelBlock> {
    const scale = scaleDenominator(request)
    const output = region(Math.ceil(this.width / scale), Math.ceil(this.height / scale), request)
    const reference = decodeProgressiveJpeg(this.#jpeg, output, scale, request.counter)
    if (this.#acceleration?.renderCoefficients) {
      let blocks: AsyncIterable<PixelBlock> | undefined
      try {
        blocks = await this.#acceleration.renderCoefficients({
          jpeg: this.#jpeg,
          region: output,
          scaleDenominator: scale,
        })
      } catch {}
      if (blocks) {
        yield* acceleratedRows(blocks, reference)
        return
      }
    }
    yield* reference
  }
}

const fullSizeEdge = ({ width, height }: { width: number; height: number }) => ({
  width,
  height,
  fullSizeOnly: true,
})

export const createJpegDecoder = async (
  source: ImageSource,
  limits: ImageLimits,
  options: Readonly<DecoderOptions> &
    DecodeScalePlan & {
      pdfColorTransform?: 0 | 1
      fullSizeTransform?: InverseDct
    } = {},
  accelerations: readonly JpegAcceleration[] = [],
  thumbnail?: ThumbnailDecoder,
): Promise<ImageDecoder> => {
  const applyIcc = options.preserveIcc !== true
  const budget = options[jpegWorkingFrame]
  const baseline = await parseBaselineJpegSource(
    source,
    applyIcc,
    !!budget,
    options.pdfColorTransform,
  )
  if (baseline) {
    validateImageDimensions(baseline.width, baseline.height, 1, limits)
    if (budget) budget.check({ ...baseline, storage: 'bands' })
    const input = {
      ...baseline,
      chromaBounds: fullSizeEdge(baseline),
      ...(options.fullSizeTransform && { fullSizeTransform: options.fullSizeTransform }),
      ...(thumbnail && !budget && { thumbnail }),
    }
    return new JpegDecoder(input, accelerations, options.tolerantDecoding === true)
  }
  for (const acceleration of accelerations) {
    if (!acceleration.progressiveCoefficients) continue
    try {
      const image = await acceleration.progressiveCoefficients(source, limits, options)
      if (image) {
        validateImageDimensions(image.width, image.height, 1, limits)
        return new ProgressiveJpegDecoder(
          { ...image, chromaBounds: fullSizeEdge(image) },
          true,
          acceleration,
        )
      }
    } catch {
      // No rows have been emitted. The reference parser owns error reporting.
    }
  }
  const progressive = await parseCoefficientJpegSource(
    source,
    (width, height) => {
      validateImageDimensions(width, height, 1, limits)
    },
    applyIcc,
    limits.maxDecodedBytes,
    options.tolerantDecoding === true,
    options[plannedDecodeScale],
    budget,
    options.pdfColorTransform,
  )
  const header = budget?.header
  if (header) return header
  if (!progressive) throw invalidInput('JPEG coding process is unsupported')
  return new ProgressiveJpegDecoder(
    { ...progressive, chromaBounds: fullSizeEdge(progressive) },
    progressive.progressive,
  )
}
