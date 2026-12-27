import { invalidInput } from '../../errors.ts'

/** Apply a scale and offset before rounding a large integer. Work in units of 2^-bits. */
export function unpackInteger(scale: number, offset: number, precision?: { rounded: boolean }) {
  let bits = 0
  while ((!Number.isInteger(scale) || !Number.isInteger(offset)) && bits < 1074) {
    scale *= 2
    offset *= 2
    bits++
  }
  if (!Number.isFinite(scale) || !Number.isFinite(offset))
    throw invalidInput(
      'The scale and offset span too many digits. Set stored to true to read the original integers.',
    )
  const factor = BigInt(scale)
  const intercept = BigInt(offset)
  const unit = 1n << BigInt(bits)
  return (sample: bigint) => {
    const total = sample * factor + intercept
    if (total % unit === 0n) return total / unit
    const value = Number(total)
    if (Number.isFinite(value)) {
      if (
        precision &&
        !precision.rounded &&
        !Number.isSafeInteger(Number(sample)) &&
        BigInt(value) !== total
      )
        precision.rounded = true
      return value * 2 ** -bits
    }
    if (precision) precision.rounded = true
    // A finite scale may make the numerator alone too large.
    const magnitude = total < 0n ? -total : total
    const shift = BigInt(magnitude.toString(2).length - 60)
    const top = magnitude >> shift
    const rounded = Number(top << shift === magnitude ? top : top | 1n)
    return (total < 0n ? -rounded : rounded) * 2 ** (Number(shift) - bits)
  }
}
