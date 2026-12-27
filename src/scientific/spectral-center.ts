import type { ScientificAxisDescriptor } from './dataset.ts'

/** The position of a channel. Saved results and citations hold these numbers. */
export function spectralCenter({ coordinates }: ScientificAxisDescriptor) {
  if (coordinates.type === 'lookup') return (i: number) => coordinates.values[i] ?? Number.NaN
  if (coordinates.type !== 'linear') return () => Number.NaN
  const { origin, step } = coordinates
  return (i: number) => origin + step * i
}

/**
 * The same position as a person writes it, such as 0.3 for 0.1 + 2 * 0.1. When all positions of the
 * axis are safe integers after a shift of the decimal point, only the last division rounds.
 */
export function decimalCenter(axis: ScientificAxisDescriptor) {
  const { coordinates, length } = axis
  if (coordinates.type === 'linear') {
    const { origin, step } = coordinates
    for (let scale = 1; Number.isSafeInteger(scale); scale *= 10) {
      const start = Math.round(origin * scale)
      const stride = Math.round(step * scale)
      const span = stride * (length - 1)
      if (![start, span, start + span].every(Number.isSafeInteger)) break
      if (start / scale === origin && stride / scale === step)
        return (i: number) => (start + stride * i) / scale
    }
  }
  return spectralCenter(axis)
}

/** A channel at a limit belongs to the window in both ways of writing its position. */
export const inWindow = (center: number, decimal: number, from: number, to: number) =>
  (center >= from && center <= to) || (decimal >= from && decimal <= to)
