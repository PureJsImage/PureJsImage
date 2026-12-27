import { invalidInput } from './errors.ts'

/** The part of a + b that was rounded away in total. Subtract the larger term first. */
export const remainder = (a: number, b: number, total: number) =>
  Math.abs(a) >= Math.abs(b) ? a - total + b : b - total + a

/** Each part holds the bits that did not fit in the next larger part. */
export class SampleSum {
  readonly parts = new Float64Array(64)
  length = 0

  add(value: number) {
    const { parts, length } = this
    let kept = 0
    for (let i = 0; i < length; i++) {
      const part = parts[i] ?? 0
      const total = value + part
      const small = remainder(value, part, total)
      if (small) parts[kept++] = small
      value = total
    }
    if (!Number.isFinite(value) || kept === parts.length)
      throw invalidInput(
        'The sum exceeds the range of float64. Rescale the samples before measuring.',
      )
    parts[kept] = value
    this.length = kept + 1
  }

  mean(count: number) {
    if (this.length <= 1) return (this.parts[0] ?? 0) / count
    // Divide before rounding. Express each finite part in units of the smallest subnormal.
    const bits = new DataView(new ArrayBuffer(8))
    const hidden = 1n << 52n
    let sum = 0n
    for (let i = 0; i < this.length; i++) {
      const value = this.parts[i] ?? 0
      bits.setFloat64(0, Math.abs(value))
      const exponent = bits.getUint16(0) >> 4
      const fraction = bits.getBigUint64(0) & (hidden - 1n)
      const units = exponent ? (hidden + fraction) << BigInt(exponent - 1) : fraction
      sum += value < 0 ? -units : units
    }
    const magnitude = sum < 0 ? -sum : sum
    const divisor = BigInt(count)
    const shift = Math.max(0, (magnitude / divisor).toString(2).length - 53)
    const step = divisor << BigInt(shift)
    let rounded = magnitude / step
    const twice = 2n * (magnitude % step)
    if (twice > step || (twice === step && rounded % 2n)) rounded++
    const result = Number(rounded) * 2 ** (shift - 1074)
    return sum < 0 ? -result : result
  }
}
