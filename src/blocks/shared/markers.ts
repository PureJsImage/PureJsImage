import type { Samples } from '../../engine/types.ts'
import type { Markers } from './window.ts'

// Move one representable sample at a time. Adding a fixed epsilon can round
// straight back to a floating point marker, even at zero.
const bits = new DataView(new ArrayBuffer(8))
function adjacent(data: Samples, value: number, direction: number) {
  const change = value < 0 ? -direction : direction
  if (data instanceof Float32Array) {
    if (!value) return direction * 2 ** -149
    bits.setFloat32(0, value)
    bits.setUint32(0, bits.getUint32(0) + change)
    return bits.getFloat32(0)
  }
  if (data instanceof Float64Array) {
    if (!value) return direction * Number.MIN_VALUE
    bits.setFloat64(0, value)
    bits.setBigUint64(0, bits.getBigUint64(0) + BigInt(change))
    return bits.getFloat64(0)
  }
  return value + direction
}

/**
 * Use the closest available value on either side of a run of markers.
 * A mean lies between real samples, so both ends of the run lie in their range.
 * A type conversion may also land on a marker at the end of its type.
 */
export function present(data: Samples, rounded: number, mean: number, markers: Markers) {
  if (!Number.isFinite(rounded) || !markers.includes(rounded)) return rounded
  let low = rounded
  let high = rounded
  do low = adjacent(data, low, -1)
  while (Number.isFinite(low) && markers.includes(low))
  do high = adjacent(data, high, 1)
  while (Number.isFinite(high) && markers.includes(high))
  if (!(data instanceof Float32Array || data instanceof Float64Array)) {
    const signed =
      data instanceof Int8Array || data instanceof Int16Array || data instanceof Int32Array
    const limit = 2 ** (8 * data.BYTES_PER_ELEMENT - (signed ? 1 : 0))
    if (low < (signed ? -limit : 0)) return high
    if (high >= limit) return low
  }
  return mean - low < high - mean ? low : high
}

/** Compare distances before division so the mean never loses low bits. */
export function presentWide(
  data: BigInt64Array | BigUint64Array,
  value: bigint,
  sum: bigint,
  count: bigint,
  markers: Markers,
) {
  if (!markers.includes(value)) return value
  let low = value - 1n
  let high = value + 1n
  while (markers.includes(low)) low--
  while (markers.includes(high)) high++
  const limit = data instanceof BigInt64Array ? 1n << 63n : 1n << 64n
  if (low < (data instanceof BigInt64Array ? -limit : 0n)) return high
  if (high >= limit) return low
  return sum - low * count < high * count - sum ? low : high
}

/** RGB has one hole only when all three channels are marked. */
export function presentColor(data: Samples, at: number, markers: readonly Markers[], red: number) {
  const [r, g, b] = markers
  if (
    r?.includes(data[at] ?? 0) &&
    g?.includes(data[at + 1] ?? 0) &&
    b?.includes(data[at + 2] ?? 0)
  ) {
    if (data instanceof BigInt64Array || data instanceof BigUint64Array) {
      const value = data[at] ?? 0n
      data[at] = presentWide(data, value, value, 1n, r)
    } else data[at] = present(data, Number(data[at]), red, r)
  }
}
