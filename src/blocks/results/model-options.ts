import type { OutputOptions } from '../../programs/types.ts'

/** The numbers that a model takes. Each is `(sample * scale - mean) / std`. */
export interface ModelOptions extends Pick<OutputOptions, 'background'> {
  /** `uint8` is rounded to the nearest number and cut off at 0 and 255. */
  readonly type: 'float32' | 'uint8'
  /**
   * Order of the axes: `h` rows, `w` columns and `c` components. `n` adds a first axis of length 1
   * for the batch. Default `hwc`.
   */
  readonly layout?: 'hwc' | 'chw' | 'nhwc' | 'nchw'
  /** Such as `1 / 255`. Default 1. */
  readonly scale?: number
  /** One number, or one for each component. Default 0. */
  readonly mean?: number | readonly number[]
  /** One number, or one for each component. Default 1. */
  readonly std?: number | readonly number[]
  /** What a missing sample becomes. Default NaN for `float32` and 0 for `uint8`. */
  readonly missing?: number
}

/** The type makes sure that no option is forgotten here. */
const known: Readonly<Record<keyof ModelOptions, true>> = {
  type: true,
  layout: true,
  scale: true,
  mean: true,
  std: true,
  missing: true,
  background: true,
}
export const modelKeys = Object.keys(known)
