import type { Matrix } from './fit.ts'

interface Pair {
  x: number
  y: number
  u: number
  v: number
}

// Least squares on u(1+gx+hy)=ax+by+tx and its vertical counterpart.
// Use it only when it explains a substantial part of the affine residual.
export function perspective(pairs: Pair[], m: Matrix): Matrix {
  if (pairs.length < 18) return m
  const system = new Float64Array(8 * 9)
  const add = (row: number[]) => {
    for (let i = 0; i < 8; i++)
      for (let j = 0; j < 9; j++) {
        const k = 9 * i + j
        system[k] = Number(system[k]) + Number(row[i]) * Number(row[j])
      }
  }
  let before = 0
  for (const { x, y, u, v } of pairs) {
    before += (m.a * x + m.b * y + m.tx - u) ** 2 + (m.c * x + m.d * y + m.ty - v) ** 2
    add([x, y, 1, 0, 0, 0, -x * u, -y * u, u])
    add([0, 0, 0, x, y, 1, -x * v, -y * v, v])
  }
  if (before < pairs.length) return m
  for (let i = 0; i < 8; i++) {
    const diagonal = Number(system[10 * i])
    if (!(diagonal > 1e-8)) return m
    for (let j = i; j < 9; j++) system[9 * i + j] = Number(system[9 * i + j]) / diagonal
    for (let k = 0; k < 8; k++) {
      if (i === k) continue
      const factor = Number(system[k * 9 + i])
      for (let j = i; j < 9; j++)
        system[9 * k + j] = Number(system[9 * k + j]) - factor * Number(system[i * 9 + j])
    }
  }
  const a = Number(system[8]),
    b = Number(system[17]),
    tx = Number(system[26]),
    c = Number(system[35]),
    d = Number(system[44]),
    ty = Number(system[53]),
    g = Number(system[62]),
    h = Number(system[71])
  if (
    (Math.abs(g) + Math.abs(h)) * 800 > 0.22 ||
    Math.abs(a * d - b * c) < 0.42 * (a * a + b * b + c * c + d * d)
  )
    return m
  let after = 0
  for (const { x, y, u, v } of pairs) {
    const z = 1 + g * x + h * y
    after += ((a * x + b * y + tx) / z - u) ** 2 + ((c * x + d * y + ty) / z - v) ** 2
  }
  // With many points even a small improvement can be real. The matcher
  // checks that more pixels agree before keeping the extra terms.
  return after < before * 0.63 ||
    (pairs.length >= 50 && after < before * 0.96 && before - after > 0.12 * pairs.length)
    ? { a, b, c, d, tx, ty, g, h }
    : m
}
