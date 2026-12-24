export const side = 32
const band = 8

// First eight orthogonal DCT-II vectors. Integer weights keep symmetric
// terms cancelling exactly. Even the largest sum fits in 53 bits
// (32 * 32 * 255 * 65536²).
const weightScale = 65_536
const basis = new Int32Array(side * band)
for (let k = 0; k < band; k++) {
  const scale = weightScale * (k === 0 ? Math.SQRT1_2 : 1)
  for (let i = 0; i < side; i++)
    basis[k * side + i] = Math.round(scale * Math.cos((Math.PI * k * (i + 0.5)) / side))
}

export function fingerprint(data: Uint8Array): string {
  const row = new Int32Array(band)
  const coefficients = new Float64Array(band * band)
  for (let y = 0; y < side; y++) {
    row.fill(0)
    for (let x = 0; x < side; x++) {
      const p = (y * side + x) * 4
      const alpha = data[p + 3] ?? 0
      // BT.601 luma on a white matte. Round once, after compositing.
      const luma = 299 * (data[p] ?? 0) + 587 * (data[p + 1] ?? 0) + 114 * (data[p + 2] ?? 0)
      const gray = Math.round((luma * alpha + 255_000 * (255 - alpha)) / 255_000)
      for (let u = 0; u < band; u++) row[u] = (row[u] ?? 0) + gray * (basis[u * side + x] ?? 0)
    }
    for (let v = 0; v < band; v++) {
      const weight = basis[v * side + y] ?? 0
      for (let u = 0; u < band; u++) {
        const i = v * band + u
        coefficients[i] = (coefficients[i] ?? 0) + weight * (row[u] ?? 0)
      }
    }
  }

  // Ignore coefficients below four orthonormal DCT units. On simple
  // graphics, compression noise can otherwise decide most of the bits.
  const floor = (4 * side * weightScale * weightScale) / 2
  for (let i = 0; i < coefficients.length; i++)
    if (Math.abs(coefficients[i] ?? 0) < floor) coefficients[i] = 0

  // Include DC. Comparing strictly above the lower middle value gives
  // the same bits as comparing above the mean of the two middle values.
  const threshold = coefficients.slice().sort()[coefficients.length / 2 - 1] ?? 0
  let hex = ''
  for (let i = 0; i < coefficients.length; i += 4) {
    let digit = 0
    for (let j = 0; j < 4; j++)
      digit = (digit << 1) | ((coefficients[i + j] ?? 0) > threshold ? 1 : 0)
    hex += digit.toString(16)
  }
  return hex
}
