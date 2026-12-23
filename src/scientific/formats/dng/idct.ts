import type { InverseDct } from '../../../codecs/jpeg-baseline.ts'

// The rounding of a lossy tile matters when callers ask for exact camera samples.
// Matrix form of the 13-bit fixed point cosine basis. Round after the column
// pass with two fractional bits, then divide by 8 and round after the row pass.
// Rows 4 through 7 mirror rows 3 through 0 with odd frequencies negated.
const basis = Int16Array.of(
  8192,
  11363,
  10703,
  9633,
  8192,
  6437,
  4433,
  2260,
  8192,
  9633,
  4433,
  -2259,
  -8192,
  -11362,
  -10704,
  -6436,
  8192,
  6437,
  -4433,
  -11362,
  -8192,
  2261,
  10704,
  9633,
  8192,
  2260,
  -10703,
  -6436,
  8192,
  9633,
  -4433,
  -11363,
)
export const tileTransform: InverseDct = (
  coeff,
  q,
  work,
  _active,
  _scale,
  output,
  stride,
  bx,
  by,
) => {
  for (let col = 0; col < 8; col++) {
    for (let row = 0; row < 4; row++) {
      let even = 0,
        odd = 0
      for (let k = 0; k < 8; k += 2) {
        const i = col + 8 * k
        even += (coeff[i] ?? 0) * (q[i] ?? 0) * (basis[row * 8 + k] ?? 0)
        odd += (coeff[i + 8] ?? 0) * (q[i + 8] ?? 0) * (basis[row * 8 + k + 1] ?? 0)
      }
      work[row * 8 + col] = Math.floor((even + odd + 1024) / 2048)
      work[(7 - row) * 8 + col] = Math.floor((even - odd + 1024) / 2048)
    }
  }
  for (let row = 0; row < 8; row++) {
    const offset = (by * 8 + row) * stride + bx * 8
    for (let col = 0; col < 4; col++) {
      let even = 0,
        odd = 0
      for (let k = 0; k < 8; k += 2) {
        even += (work[row * 8 + k] ?? 0) * (basis[col * 8 + k] ?? 0)
        odd += (work[row * 8 + k + 1] ?? 0) * (basis[col * 8 + k + 1] ?? 0)
      }
      output[offset + col] = Math.max(0, Math.min(255, 128 + Math.round((even + odd) / 262144)))
      output[offset + 7 - col] = Math.max(0, Math.min(255, 128 + Math.round((even - odd) / 262144)))
    }
  }
}
