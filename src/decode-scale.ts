// Only the executor knows which scale it will request. Decoders that retain
// scan data during open can ask once the frame dimensions are available.
export const plannedDecodeScale = Symbol.for('purejsimage.plannedDecodeScale')

export const jpegSubsampling = Symbol.for('purejsimage.jpegSubsampling')

export interface JpegSubsampling {
  readonly x: number
  readonly y: number
}

export interface JpegSamplingInfo {
  readonly [jpegSubsampling]?: JpegSubsampling | undefined
}

// Only 2x2,1x1,1x1 can use a larger square chroma IDCT on the luma grid.
export const sampling420 = { x: 2, y: 2 }

// When one DC value per block is enough even for chroma, keep the faster
// DC-only decoder and its original samples.
export const needsChromaDetail = (
  { components, width, height }: Pick<JpegWorkingFrame, 'components' | 'width' | 'height'>,
  plan: DecodeScalePlan[typeof plannedDecodeScale],
) =>
  components.length === 3 &&
  components.every(
    (c, i) => c.horizontalSampling === (i ? 1 : 2) && c.verticalSampling === (i ? 1 : 2),
  ) &&
  plan?.(width, height, false, sampling420) !== 8

export const componentSide = (side: number, matched: boolean, index: number) =>
  matched && index && side < 8 ? side * 2 : side

export const subsampling = (
  components: JpegWorkingFrame['components'],
  matched = false,
): JpegSubsampling | undefined => {
  if (matched) return { x: 1, y: 1 }
  const x = components.map((c) => c.horizontalSampling)
  const y = components.map((c) => c.verticalSampling)
  const horizontal = Math.max(...x) / Math.min(...x)
  const vertical = Math.max(...y) / Math.min(...y)
  return horizontal === 1 && vertical === 1 ? undefined : { x: horizontal, y: vertical }
}

export interface DecodeScalePlan {
  readonly matchChroma?: boolean
  readonly [jpegWorkingFrame]?: JpegFrameCheck
  // Only the TypeScript coefficient renderer can reconstruct a full-resolution crop.
  readonly [plannedDecodeScale]?: (
    width: number,
    height: number,
    canCrop?: boolean,
    sampling?: JpegSubsampling,
  ) => 1 | 2 | 4 | 8
}

// Internal full-frame path. Each scale emits ordered bands of its own width.
export const decodeScales = Symbol('purejsimage.decodeScales')
export type DecodeScales = (
  scales: readonly (1 | 2 | 4 | 8)[],
  dcOnly?: boolean,
) => AsyncIterable<import('./pixel.ts').PixelBlock>

// The budget planner must see sampling and scan storage before coefficient allocation.
export interface JpegWorkingFrame {
  readonly width: number
  readonly height: number
  readonly components: readonly {
    readonly horizontalSampling: number
    readonly verticalSampling: number
  }[]
  readonly matchChroma?: boolean
  readonly iccBytes?: number
  readonly storage: 'bands' | 'progressive' | 'sequential'
}
export const jpegWorkingFrame = Symbol('purejsimage.jpegWorkingFrame')
export interface JpegFrameCheck {
  readonly header?: import('./codec.ts').ImageDecoder
  readonly inspectOnly: boolean
  checkProfile(bytes: number): void
  check(frame: JpegWorkingFrame): void
}
export const referenceJpegCodecs = new WeakMap<
  import('./codec.ts').ImageCodec,
  import('./codec.ts').ImageCodec
>()
