import {
  type NormalizedScientificDatasetDescriptor,
  resolveScientificAxisAtResolutionLevel,
} from './dataset.ts'
import { scientificMapAxes } from './spatial-reference.ts'

/**
 * True when a map stores its southern row first, or a scan its bottom line. A picture must then draw
 * the last row at the top.
 * Reads, regions and points always keep the order of the file.
 */
export const storesSouthFirst = (
  descriptor: NormalizedScientificDatasetDescriptor,
  [horizontal, vertical]: readonly [horizontal: string, vertical: string],
  level = 0,
): boolean => {
  const { direction, coordinates } = resolveScientificAxisAtResolutionLevel(
    descriptor,
    vertical,
    level,
  )
  if (direction && direction !== 'east') {
    if (coordinates.type === 'linear') return coordinates.step > 0
    if (coordinates.type === 'lookup')
      return (coordinates.values[0] ?? 0) < (coordinates.values.at(-1) ?? 0)
  }
  // A transform without a known coordinate system can count upwards for any reason.
  const { crs, pixelToModel } = descriptor.spatialReference ?? {}
  const map = scientificMapAxes(descriptor)
  if (!pixelToModel || crs?.kind === 'unknown') return false
  if (map?.[0].id !== horizontal || map[1].id !== vertical) return false
  const [, b, , d, e] = pixelToModel
  return b === 0 && d === 0 && e > 0
}

/** Reverse packed picture rows in place. */
export const reverseRows = (data: Uint8Array, stride: number): void => {
  const row = new Uint8Array(stride)
  for (let top = 0, bottom = data.length - stride; top < bottom; top += stride, bottom -= stride) {
    row.set(data.subarray(top, top + stride))
    data.copyWithin(top, bottom, bottom + stride)
    data.set(row, bottom)
  }
}
