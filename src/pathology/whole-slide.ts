import type { AbortOptions } from '../abort.ts'
import type { PixelBlock, PixelFormat } from '../pixel.ts'
import type { DecodeCounter } from '../raster.ts'
import type { ScientificPlaneStorage } from '../scientific/dataset.ts'

export interface WholeSlideImageMetadata {
  readonly compression: number
  readonly photometric: number
  readonly samplesPerPixel: number
  readonly bitsPerSample: readonly number[]
  /** Lightweight TIFF ICC tag metadata. Profile bytes remain lazy in the TIFF decoder. */
  readonly iccProfile?: {
    readonly present: true
    readonly byteLength: number
    readonly tag: 34675
  }
}

export interface WholeSlideLevel {
  readonly index: number
  readonly width: number
  readonly height: number
  readonly downsample: number
  readonly downsampleX?: number
  readonly downsampleY?: number
  readonly format?: PixelFormat
  readonly metadata?: WholeSlideImageMetadata
  readonly tileWidth?: number
  readonly tileHeight?: number

  /** How the file stores this level. A level that states it also raises `counter` of a read. */
  storage?(): Promise<ScientificPlaneStorage | undefined>
  tile(column: number, row: number, options?: Readonly<AbortOptions>): AsyncIterable<PixelBlock>
}

export interface WholeSlideRegionRequest extends AbortOptions {
  readonly level: number
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
  readonly counter?: DecodeCounter
}

export interface WholeSlideAssociatedImageRequest extends AbortOptions {
  readonly x?: number
  readonly y?: number
  readonly width?: number
  readonly height?: number
  readonly counter?: DecodeCounter
}

export interface WholeSlideAssociatedImage {
  readonly id: string
  readonly label: string
  readonly width: number
  readonly height: number
  readonly format?: PixelFormat
  readonly metadata?: WholeSlideImageMetadata

  /** How the file stores this image. An image that states it also raises `counter` of a read. */
  storage?(): Promise<ScientificPlaneStorage | undefined>
  read(options?: Readonly<WholeSlideAssociatedImageRequest>): AsyncIterable<PixelBlock>
}

export interface WholeSlideImage {
  readonly width: number
  readonly height: number
  readonly levels: readonly WholeSlideLevel[]
  readonly associatedImages: readonly WholeSlideAssociatedImage[]
  readonly properties: Readonly<Record<string, string>>
  readonly micronsPerPixel?: number
  readonly objectivePower?: number
  readonly format?: PixelFormat

  readRegion(options: Readonly<WholeSlideRegionRequest>): AsyncIterable<PixelBlock>
}
