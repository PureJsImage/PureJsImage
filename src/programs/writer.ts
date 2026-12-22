import type { ImageShape, Tile } from '../engine/types.ts'

/** What a writer that keeps values needs to know before the first tile. */
export interface WrittenImage extends ImageShape {
  /** Size of a pixel when `place` is not a physical unit. */
  readonly pixelSize?: { readonly x: number; readonly y: number; readonly unit: string }
  /** EPSG code or WKT text of `place.space`. */
  readonly coordinateSystem?: { readonly epsg?: number; readonly wkt?: string }
  readonly description?: string
}

/** Takes tiles in rows, from top to bottom, each at most `tile` in size. */
export interface SampleWriter {
  readonly tile: readonly [width: number, height: number]
  /** Memory that the writer holds at its peak. */
  readonly workingBytes: number
  add(tile: Tile): Promise<void>
  finish(): Promise<void>
}
