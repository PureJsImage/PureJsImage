import type { ScientificAxisDescriptor } from './dataset.ts'

// Use the shortest decimal calibration that round-trips. When the entire
// grid fits in safe integers, round only once, at the final division.
// Otherwise keep the native arithmetic. Never widen a requested interval.
export function spectralCenter({ coordinates, length }: ScientificAxisDescriptor) {
  if (coordinates.type === 'lookup') return (i: number) => coordinates.values[i] ?? Number.NaN
  if (coordinates.type !== 'linear') return () => Number.NaN
  const { origin, step } = coordinates
  for (let scale = 1; Number.isSafeInteger(scale); scale *= 10) {
    const start = Math.round(origin * scale)
    const stride = Math.round(step * scale)
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(stride * (length - 1))) break
    if (
      start / scale === origin &&
      stride / scale === step &&
      Number.isSafeInteger(start + stride * (length - 1))
    )
      return (i: number) => (start + stride * i) / scale
  }
  return (i: number) => origin + step * i
}
