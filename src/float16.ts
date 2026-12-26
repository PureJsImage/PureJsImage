/** Expand a binary16 bit pattern, including subnormals, signed zeros and non-finite values. */
export const halfFloat = (bits: number): number => {
  const sign = (bits & 0x8000) === 0 ? 1 : -1
  const exponent = (bits >>> 10) & 0x1f
  const fraction = bits & 0x03ff
  if (exponent === 0) return sign * 2 ** -14 * (fraction / 1024)
  if (exponent === 0x1f) return fraction === 0 ? sign * Number.POSITIVE_INFINITY : Number.NaN
  // Normal exponents are 1..30, so the shift stays positive before applying the bias.
  return sign * (1 << exponent) * 2 ** -15 * (1 + fraction / 1024)
}

export const floatToHalf = (value: number): number => {
  const float = new Float32Array(1)
  const bits = new Uint32Array(float.buffer)
  float[0] = value
  const word = bits[0] ?? 0
  const sign = (word >>> 16) & 0x8000
  const exponent = (word >>> 23) & 0xff
  const fraction = word & 0x7fffff
  if (exponent === 0xff) return sign | (fraction === 0 ? 0x7c00 : 0x7e00)
  const halfExponent = exponent - 127 + 15
  if (halfExponent >= 0x1f) return sign | 0x7c00
  if (halfExponent <= 0) {
    if (halfExponent < -10) return sign
    const significand = fraction | 0x800000
    const shift = 14 - halfExponent
    const rounded = (significand + (1 << (shift - 1)) - 1 + ((significand >>> shift) & 1)) >>> shift
    return sign | rounded
  }
  const rounded = fraction + 0x0fff + ((fraction >>> 13) & 1)
  if ((rounded & 0x800000) !== 0) {
    const nextExponent = halfExponent + 1
    return nextExponent >= 0x1f ? sign | 0x7c00 : sign | (nextExponent << 10)
  }
  return sign | (halfExponent << 10) | (rounded >>> 13)
}
