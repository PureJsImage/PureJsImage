/**
 * Round only after division. A nonzero mean is at least 2^-53. With 108 fraction
 * bits the last bit is below the rounding bit, so it can record a remainder.
 */
export function integerMean(sum: bigint, count: number, precision?: { rounded: boolean }) {
  if (!count) return Number.NaN
  if (Number.isSafeInteger(Number(sum))) return Number(sum) / count
  const magnitude = sum < 0n ? -sum : sum
  const scaled = magnitude << 108n
  const n = BigInt(count)
  const quotient = scaled / n
  const rounded = Number(scaled % n ? quotient | 1n : quotient) / 2 ** 108
  const value = sum < 0n ? -rounded : rounded
  if (
    precision &&
    Number.isInteger(value) &&
    (BigInt(value) * n !== sum || BigInt(String(value)) * n !== sum)
  )
    precision.rounded = true
  return value
}
