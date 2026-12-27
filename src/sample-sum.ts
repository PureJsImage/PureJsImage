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
    let sum = 0
    for (let i = 0; i < this.length; i++) sum += this.parts[i] ?? 0
    return sum / count
  }
}
