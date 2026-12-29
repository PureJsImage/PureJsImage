import type { DecodeDamage, DecodeRequest, DecoderOptions, ImageDecoder } from '../codec.ts'
import {
  type DecodeScalePlan,
  type DecodeScales,
  decodeScales,
  type JpegSubsampling,
  jpegSubsampling,
  jpegWorkingFrame,
  needsChromaDetail,
  plannedDecodeScale,
  subsampling,
} from '../decode-scale.ts'
import { invalidInput } from '../errors.ts'
import { type ImageLimits, validateImageDimensions } from '../limits.ts'
import { type PixelBlock, resumePixelBlocks } from '../pixel.ts'
import type { DecodeCounter } from '../raster.ts'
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
import { jpegDamage, mixedRows } from './jpeg-damage.ts'

type JpegDamage = ReturnType<typeof jpegDamage>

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

const colorsAsStored = ({
  iccTransform,
  colorTransform,
}: Pick<BaselineJpeg, 'iccTransform' | 'colorTransform'>) =>
  !iccTransform && colorTransform !== 'cmyk' && colorTransform !== 'ycck'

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
  readonly colorsAsStored: boolean
  readonly [decodeScales]?: DecodeScales
  readonly [jpegSubsampling]: JpegSubsampling | undefined
  readonly #jpeg: BaselineJpeg
  readonly #accelerations: readonly JpegAcceleration[]
  readonly #tolerantDecoding: boolean | 'partial'
  readonly #damage: JpegDamage

  constructor(
    jpeg: BaselineJpeg,
    accelerations: readonly JpegAcceleration[],
    tolerantDecoding: boolean | 'partial',
    damage: JpegDamage,
  ) {
    this.width = jpeg.width
    this.height = jpeg.height
    this[jpegSubsampling] = subsampling(jpeg.components, jpeg.matchChroma)
    this.colorsAsStored = colorsAsStored(jpeg)
    this.#jpeg = jpeg
    this.#accelerations = accelerations
    this.#tolerantDecoding = tolerantDecoding
    damage.mixed = mixedRows(jpeg.components, jpeg.maximumVerticalSampling)
    this.#damage = damage
    if (!accelerations.length) {
      this.storage = mcuRows(jpeg)
      this[decodeScales] = ([first = 1, ...others], dcOnly) =>
        decodeBaselineJpeg(
          jpeg,
          region(this.width / first, this.height / first),
          first,
          undefined,
          tolerantDecoding,
          undefined,
          dcOnly ? [...others, 'dc'] : others,
          undefined,
          undefined,
          damage.report,
        )
    }
  }

  get damage() {
    return this.#damage.found
  }

  async *decode(request: DecodeRequest & { dcOnly?: boolean } = {}): AsyncGenerator<PixelBlock> {
    const scale = scaleDenominator(request)
    const output = region(Math.ceil(this.width / scale), Math.ceil(this.height / scale), request)
    const input = request.dcOnly ? { ...this.#jpeg, matchChroma: false } : this.#jpeg
    for (const acceleration of this.#accelerations) {
      if (!acceleration.decode) continue
      let accelerated: AsyncIterable<PixelBlock> | undefined
      try {
        accelerated = await acceleration.decode({
          jpeg: input,
          region: output,
          scaleDenominator: scale,
          tolerantDecoding: this.#tolerantDecoding,
          onDamage: this.#damage.report,
        })
      } catch {
        continue
      }
      if (!accelerated) continue

      yield* acceleratedRows(accelerated, this.#rows(input, output, scale))
      return
    }
    const { thumbnail: _thumbnail, ...jpeg } = input
    const rows = this.#rows(jpeg, output, scale, request.counter)
    // The fast path for small pictures cannot go on after damage.
    if (_thumbnail && scale === 8)
      yield* acceleratedRows(this.#rows(input, output, scale, request.counter), rows)
    else yield* rows
  }

  #rows(jpeg: BaselineJpeg, output: JpegRegion, scale: 1 | 2 | 4 | 8, counter?: DecodeCounter) {
    return decodeBaselineJpeg(
      jpeg,
      output,
      scale,
      undefined,
      this.#tolerantDecoding,
      undefined,
      undefined,
      counter,
      undefined,
      this.#damage.report,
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
  readonly colorsAsStored: boolean
  readonly #jpeg: JpegCoefficientRenderImage

  readonly #acceleration: JpegAcceleration | undefined
  readonly damage: DecodeDamage | undefined

  constructor(
    jpeg: JpegCoefficientRenderImage,
    progressive: boolean,
    acceleration?: JpegAcceleration,
    damage?: DecodeDamage,
  ) {
    this.damage = damage
    this.width = jpeg.width
    this.height = jpeg.height
    this.#jpeg = jpeg
    this.#acceleration = acceleration
    this.storage = mcuRows(jpeg)
    this[jpegSubsampling] = subsampling(jpeg.components, jpeg.matchChroma)
    this.colorsAsStored = colorsAsStored(jpeg)
    this.capabilities = Object.freeze({
      sequential: true,
      regionDecode: false,
      scaledDecode: true,
      progressive,
    })
  }

  async *decode(request: DecodeRequest & { dcOnly?: boolean } = {}): AsyncGenerator<PixelBlock> {
    const scale = scaleDenominator(request)
    const output = region(Math.ceil(this.width / scale), Math.ceil(this.height / scale), request)
    const input = request.dcOnly ? { ...this.#jpeg, matchChroma: false } : this.#jpeg
    const reference = decodeProgressiveJpeg(input, output, scale, request.counter)
    if (this.#acceleration?.renderCoefficients) {
      let blocks: AsyncIterable<PixelBlock> | undefined
      try {
        blocks = await this.#acceleration.renderCoefficients({
          jpeg: input,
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

const withEdge = <T extends { width: number; height: number }>(image: T) => ({
  ...image,
  chromaBounds: image,
  boundsAtFullSize: true,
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
  const matchChroma = !!options.matchChroma
  const applyIcc = options.preserveIcc !== true
  const budget = options[jpegWorkingFrame]
  const { tolerantDecoding } = options
  const damage = jpegDamage(tolerantDecoding)
  const baseline = await parseBaselineJpegSource(
    source,
    applyIcc,
    budget,
    options.pdfColorTransform,
    false,
    damage.report,
    tolerantDecoding === 'partial',
  )
  if (baseline) {
    validateImageDimensions(baseline.width, baseline.height, 1, limits)
    const matched = matchChroma && needsChromaDetail(baseline, options[plannedDecodeScale])
    if (budget) budget.check({ ...baseline, matchChroma: matched, storage: 'bands' })
    const input = {
      ...withEdge(baseline),
      matchChroma: matched,
      ...(options.fullSizeTransform && { fullSizeTransform: options.fullSizeTransform }),
      ...(thumbnail && !budget && { thumbnail }),
    }
    if (damage.profile) {
      const probe = new JpegDecoder(input, [], 'partial', jpegDamage('partial'))
      for await (const band of probe.decode({ scaleDenominator: 8, height: 1, width: 1 })) {
        if (band.height) throw damage.profile
      }
      throw damage.profile.cause
    }
    return new JpegDecoder(input, accelerations, tolerantDecoding ?? false, damage)
  }
  for (const acceleration of accelerations) {
    if (!acceleration.progressiveCoefficients) continue
    try {
      const image = await acceleration.progressiveCoefficients(source, limits, options)
      if (image) {
        validateImageDimensions(image.width, image.height, 1, limits)
        return new ProgressiveJpegDecoder(withEdge(image), true, acceleration)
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
    tolerantDecoding ?? false,
    options[plannedDecodeScale],
    budget,
    options.pdfColorTransform,
    false,
    damage.report,
    matchChroma,
  )
  // Progressive scans have already supplied their coefficients.
  if (damage.profile) throw damage.profile
  const header = budget?.header
  if (header) return header
  if (!progressive) throw invalidInput('JPEG coding process is unsupported')
  const { found } = damage
  return new ProgressiveJpegDecoder(
    withEdge(progressive),
    progressive.progressive,
    undefined,
    found,
  )
}
