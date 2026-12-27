import type { ImageShape, Tile } from '../engine/types.ts'
import type { ScientificConversion } from '../scientific/dataset.ts'
import type { Change } from './types.ts'

/** What a writer that keeps values needs to know before the first tile. */
export interface WrittenImage extends ImageShape {
  /** Markers that do not fit in numeric metadata. Keep them out of overview averages. */
  readonly wideMissing?: readonly bigint[]
  /** Size of a pixel when `place` is not a physical unit. */
  readonly pixelSize?: { readonly x: number; readonly y: number; readonly unit: string }
  /** EPSG code or WKT text of `place.space`. */
  readonly coordinateSystem?: { readonly epsg?: number; readonly wkt?: string }
  readonly description?: string
  /** 0 is white, so a TIFF tells other software to show larger samples darker. */
  readonly whiteIsZero?: true
  /** What the samples of each channel stand for: `sample * scale + offset`, in this unit. */
  readonly conversions?: readonly ScientificConversion[]
  /** Axes of a stack besides y and x, slowest first. Without them there is one plane. */
  readonly axes?: readonly WrittenAxis[]
}

export interface WrittenAxis {
  /** `t`, `c` and `z` mean time, channel and depth. NPY and TIFF take any name. */
  readonly name: string
  readonly length: number
  /** Distance from one plane to the next, when it is always the same. */
  readonly step?: number
  /** Position of the first plane. */
  readonly start?: number
  /** Position of every plane, when the distance is not always the same. */
  readonly positions?: readonly number[]
  readonly unit?: string
  /** Names of the channels. */
  readonly labels?: readonly string[]
}

/**
 * Takes the tiles of a fixed grid in rows, from top to bottom. Tiles at the right and bottom edge are
 * smaller. The planes of a stack follow each other. Wait for each call before the next one.
 */
export interface SampleWriter {
  readonly tile: readonly [width: number, height: number]
  /** Memory that the writer holds at its peak. */
  readonly workingBytes: number
  /** How many times all tiles must arrive. A large COG stores its overviews before the image. */
  readonly passes: 1 | 2
  /** What this file does not carry. */
  readonly changes: readonly Change[]
  add(tile: Tile): Promise<void>
  /** Write the rest. The caller closes the sink, or aborts it after an error. */
  finish(): Promise<void>
}
