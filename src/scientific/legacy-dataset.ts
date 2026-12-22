import type { AbortOptions } from '../abort.ts'
import type { DecodeCounter, RasterBlock, RasterSampleType } from '../raster.ts'
import type { ScientificAxisDescriptor, ScientificPlaneStorage } from './dataset.ts'

/** Metadata for one logical channel of a native numeric raster. */
export interface RasterChannelInfo {
  readonly id?: string
  readonly name?: string
  readonly color?: number
  readonly samplesPerPixel: number
  readonly unit?: string
  readonly spectral?: {
    readonly center: number
    readonly unit?: string
    readonly fwhm?: number
  }
}

export interface PhysicalPixelSize {
  readonly value: number
  readonly unit?: string
}

/**
 * Selects one Z/C/T plane and an optional spatial region. Coordinates are
 * zero-based. Readers may return the plane as several bounded `RasterBlock`s.
 */
export interface RasterPlaneRequest extends AbortOptions {
  readonly z: number
  readonly c?: number | readonly number[]
  readonly t: number
  readonly resolutionLevel?: number
  readonly x?: number
  readonly y?: number
  readonly width?: number
  readonly height?: number
  readonly counter?: DecodeCounter
}

/**
 * A lazy native-sample raster with explicit X/Y/Z/channel/time dimensions.
 * `readPlane()` preserves the declared sample type and metadata unless a format
 * requires a lossless quantitative conversion, such as FITS BSCALE/BZERO.
 *
 * @deprecated Use the labeled-axis `ScientificDataset`. This fixed-axis contract remains only as a
 * temporary bridge while scientific readers migrate.
 */
export interface MultidimensionalRasterDataset {
  readonly sizeX: number
  readonly sizeY: number
  readonly sizeZ: number
  readonly sizeC: number
  readonly sizeT: number
  /** Calibrated times in frame order, when available. */
  readonly timeAxis?: Pick<ScientificAxisDescriptor, 'coordinates' | 'unit' | 'calibration'>
  readonly sampleType: RasterSampleType
  readonly dimensionOrder: string
  readonly channels: readonly RasterChannelInfo[]
  readonly physicalSizeX?: PhysicalPixelSize
  readonly physicalSizeY?: PhysicalPixelSize
  readonly physicalSizeZ?: PhysicalPixelSize
  readonly originX?: PhysicalPixelSize
  readonly originY?: PhysicalPixelSize
  readonly originZ?: PhysicalPixelSize
  /** A stored sample equal to this value is missing. */
  readonly noDataValue?: number
  /** A stored sample inside this range, including either end, is missing. */
  readonly noDataRange?: readonly [low: number, high: number]
  /** Other stored values that mark missing samples. */
  readonly otherNoDataValues?: readonly number[]
  /** A stored sample outside this range is missing. */
  readonly validRange?: readonly [minimum: number, maximum: number]
  readonly metadata?: Readonly<Record<string, string>>

  /** How the file stores a plane. A dataset that states it also raises `counter` of a request. */
  storage?(
    plane: Readonly<Pick<RasterPlaneRequest, 'z' | 'c' | 't' | 'resolutionLevel'>>,
  ): Promise<ScientificPlaneStorage | undefined>
  readPlane(options: Readonly<RasterPlaneRequest>): AsyncIterable<RasterBlock>
}
