import type { NormalizedScientificDatasetDescriptor } from './dataset.ts'

/** Readers can supply the range of each color or explain how they scaled the samples. */
export const sampleDisplay = new WeakMap<
  NormalizedScientificDatasetDescriptor,
  {
    ranges?: readonly (readonly [number, number])[]
    note?: string
  }
>()
