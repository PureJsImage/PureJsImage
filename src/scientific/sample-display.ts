import type { NormalizedScientificDatasetDescriptor } from './dataset.ts'

/** The colors that the numbers of an image stand for. */
export interface ColorTable {
  /** The number that has the first color. Smaller numbers have it as well. */
  readonly first: number
  /** Red, green and blue of one number after another. Larger numbers have the last color. */
  readonly colors: Uint8Array
}

/** The values that a file shows as black and white. */
export interface DisplayWindow {
  /** In the unit of the values. */
  readonly range: readonly [black: number, white: number]
  /** The gray of equal steps through the range. Without it, the grays follow a straight line. */
  readonly curve?: Uint8Array
  /** Where the range comes from, as sentences for a report. */
  readonly text: string
}

/**
 * What a reader knows about the display of a dataset: the range of each color, a sentence about
 * how it scaled the samples, the colors of a palette, and the window that a file has for a plane.
 */
export const sampleDisplay = new WeakMap<
  NormalizedScientificDatasetDescriptor,
  {
    ranges?: readonly (readonly [number, number])[]
    note?: string
    colorTable?: ColorTable
    window?: (
      fixedIndices: readonly { readonly axisId: string; readonly index: number }[],
    ) => DisplayWindow | undefined
  }
>()
