import type { DecodeRequest, ImageDecoder } from '../codec.ts'
import { invalidInput } from '../errors.ts'
import { type ImageLimitOptions, resolveLimits, validateInputSize } from '../limits.ts'
import type { PixelBlock, PixelFormat } from '../pixel.ts'
import {
  displayLayout,
  type Jp2DisplayLayout,
  type Jp2Header,
  rawCodestreamHeader,
} from './jpeg2000-metadata.ts'
import { type HtBlocks, type ParsedCodestream, parseCodestream } from './jpeg2000-packets.ts'

interface Jpeg2000Description {
  readonly container: Jp2Header
  readonly codestream: Uint8Array
  readonly parsed: ParsedCodestream
}

const decodeRegion = (
  width: number,
  height: number,
  request: DecodeRequest,
): { x: number; y: number; width: number; height: number } => {
  const x = request.x ?? 0
  const y = request.y ?? 0
  const regionWidth = request.width ?? width - x
  const regionHeight = request.height ?? height - y
  if (
    !Number.isSafeInteger(x) ||
    !Number.isSafeInteger(y) ||
    !Number.isSafeInteger(regionWidth) ||
    !Number.isSafeInteger(regionHeight) ||
    x < 0 ||
    y < 0 ||
    regionWidth < 1 ||
    regionHeight < 1 ||
    x + regionWidth > width ||
    y + regionHeight > height
  ) {
    throw invalidInput('JPEG 2000 decode region is invalid')
  }
  return { x, y, width: regionWidth, height: regionHeight }
}

export class Jpeg2000Decoder implements ImageDecoder {
  readonly width: number
  readonly height: number
  readonly pixelFormat: PixelFormat
  readonly expandedGrayMax?: number
  readonly capabilities = Object.freeze({
    sequential: true,
    regionDecode: true,
    scaledDecode: true,
    progressive: false,
  })
  readonly #description: Jpeg2000Description
  readonly #layout: Jp2DisplayLayout

  constructor(description: Jpeg2000Description, layout: Jp2DisplayLayout) {
    this.#description = description
    this.width = description.container.width
    this.height = description.container.height
    this.#layout = layout
    this.pixelFormat = this.#layout.format
    if (this.#layout.expandedGrayMax) this.expandedGrayMax = this.#layout.expandedGrayMax
  }

  decode(request: DecodeRequest = {}): AsyncIterable<PixelBlock> {
    const scale = request.scaleDenominator ?? 1
    if (scale !== 1 && scale !== 2 && scale !== 4 && scale !== 8) {
      throw invalidInput('JPEG 2000 decode scale denominator must be 1, 2, 4, or 8')
    }
    const { size } = this.#description.parsed
    const scaledWidth = Math.ceil(size.xSize / scale) - Math.ceil(size.xOrigin / scale)
    const scaledHeight = Math.ceil(size.ySize / scale) - Math.ceil(size.yOrigin / scale)
    const region = decodeRegion(scaledWidth, scaledHeight, request)
    return this.#decodeRegion(region, scale, request.signal)
  }

  async *#decodeRegion(
    region: ReturnType<typeof decodeRegion>,
    scale: 1 | 2 | 4 | 8,
    signal: AbortSignal | undefined,
  ): AsyncGenerator<PixelBlock> {
    const { reconstructPixelBlocks } = await import('./jpeg2000-decode.ts')
    yield* reconstructPixelBlocks(
      this.#description.codestream,
      this.#description.parsed,
      this.#description.container,
      region,
      scale,
      this.#layout,
      signal,
    )
  }
}

export type Jpeg2000CodestreamColorSpace = 'gray' | 'rgb' | 'ycbcr'

export type Jpeg2000CodestreamOptions = ImageLimitOptions & {
  readonly colorSpace?: Jpeg2000CodestreamColorSpace
}

/** `Ht` is left out for streams inside a TIFF or PDF, which do not hold HTJ2K. */
export const codestreamDecoder = (
  codestream: Uint8Array,
  options: Readonly<Jpeg2000CodestreamOptions>,
  Ht?: HtBlocks,
): ImageDecoder => {
  const limits = resolveLimits(options)
  validateInputSize(codestream.byteLength, limits)
  const parsed = parseCodestream(codestream, limits, Ht ? { Ht } : {})
  const colorSpace =
    options.colorSpace === 'rgb'
      ? 'srgb'
      : options.colorSpace === 'ycbcr'
        ? 'sycc'
        : options.colorSpace
  const container = rawCodestreamHeader(parsed.size, codestream.byteLength, colorSpace)
  return new Jpeg2000Decoder({ container, codestream, parsed }, displayLayout(container))
}
