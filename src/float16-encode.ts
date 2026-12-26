// Apart from float16.ts, because measuring a photo in a browser loads the decoder and never encodes.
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
  // A carry out of the fraction raises the exponent, up to infinity.
  const rounded = fraction + 0x0fff + ((fraction >>> 13) & 1)
  return sign | ((halfExponent << 10) + (rounded >>> 13))
}
