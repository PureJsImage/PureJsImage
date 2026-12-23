import type { DecodeRequest, ImageErrorCode, ImageLimitOptions } from '../../src/index.ts'

export type JpegPixelRule =
  | { readonly kind: 'exact'; readonly sha256: string }
  | {
      readonly kind: 'tolerant'
      readonly referenceSha256: string
      readonly maximumMeanAbsoluteError: number
      readonly maximumChannelError: number
    }

export interface JpegReferenceVector {
  readonly id: string
  readonly file: string
  readonly request: Readonly<DecodeRequest>
  readonly limits?: Readonly<ImageLimitOptions>
  readonly mutation?: 'entropy-marker'
  readonly metadata?: Readonly<{
    width: number
    height: number
    colorSpace: string
    chromaSubsampling: string
  }>
  readonly pixels?: JpegPixelRule
  readonly expectedError?: ImageErrorCode
}

export const jpegReferenceVectors: readonly JpegReferenceVector[] = Object.freeze([
  {
    id: 'rgb-full-exact',
    file: 'generated-adobe-rgb.jpg',
    request: {},
    metadata: { width: 37, height: 23, colorSpace: 'rgb', chromaSubsampling: '444' },
    pixels: {
      kind: 'exact',
      sha256: '24e19e9d9756a8386773aa9988b643273096843debe507f75f28b7af056ad5ca',
    },
  },
  {
    id: 'yuv440-region-tolerant',
    file: 'generated-yuv440.jpg',
    request: { x: 3, y: 2, width: 29, height: 17 },
    metadata: { width: 37, height: 23, colorSpace: 'ycbcr', chromaSubsampling: '440' },
    pixels: {
      kind: 'tolerant',
      referenceSha256: '9a5ffd24822b24a5e0f512984f31a9a05d5884ee99af36198ed4f8c49d61fe08',
      maximumMeanAbsoluteError: 1,
      maximumChannelError: 2,
    },
  },
  {
    id: 'progressive-scaled-region-tolerant',
    file: 'generated-progressive.jpg',
    request: { scaleDenominator: 2, x: 1, y: 1, width: 17, height: 10 },
    metadata: { width: 37, height: 23, colorSpace: 'ycbcr', chromaSubsampling: '420' },
    pixels: {
      kind: 'tolerant',
      referenceSha256: 'e87e3141073fb37bfa4cb85c67540b4a74c1916143b37164338a5b19952e4b11',
      maximumMeanAbsoluteError: 1,
      maximumChannelError: 2,
    },
  },
  {
    id: 'sequential-multiscan-scaled-tolerant',
    file: 'generated-sequential-multiscan.jpg',
    request: { scaleDenominator: 4 },
    metadata: { width: 37, height: 23, colorSpace: 'ycbcr', chromaSubsampling: '420' },
    pixels: {
      kind: 'tolerant',
      referenceSha256: 'f58494fda34eaaa294258b83753de460f0791c81fdb5659670fe1e357682a8d3',
      maximumMeanAbsoluteError: 1,
      maximumChannelError: 2,
    },
  },
  {
    id: 'progressive-coefficient-limit',
    file: 'generated-progressive.jpg',
    request: {},
    limits: { maxDecodedBytes: 4_096 },
    expectedError: 'LIMIT_EXCEEDED',
  },
  {
    id: 'entropy-marker-failure',
    file: 'generated-sof1-8bit.jpg',
    request: {},
    mutation: 'entropy-marker',
    expectedError: 'INVALID_INPUT',
  },
])
