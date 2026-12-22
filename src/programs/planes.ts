import type { OutputOptions } from './types.ts'

/** Formats that hold every plane of a stack. */
export const holdsPlanes = ({ format }: Pick<OutputOptions, 'format'>) =>
  format === 'ome-tiff' || format === 'ome-zarr'
