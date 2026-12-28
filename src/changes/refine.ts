import { type Gray, reduce } from '../locate/features.ts'
import type { Matrix } from '../locate/fit.ts'

/** Long side of the views in which a rough position is improved. */
const side = 160

/** The brightness minus its mean around each pixel, so that only shapes count. */
function shapes(gray: Gray) {
  const { width, height, data } = gray
  const reach = 6
  const sums = new Float64Array((width + 1) * (height + 1))
  for (let y = 0; y < height; y++) {
    let row = 0
    for (let x = 0; x < width; x++) {
      row += data[y * width + x] ?? 0
      sums[(y + 1) * (width + 1) + x + 1] = (sums[y * (width + 1) + x + 1] ?? 0) + row
    }
  }
  const out = new Float32Array(width * height)
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const [l, t] = [Math.max(0, x - reach), Math.max(0, y - reach)]
      const [r, b] = [Math.min(width, x + reach + 1), Math.min(height, y + reach + 1)]
      const at = (v: number, u: number) => sums[v * (width + 1) + u] ?? 0
      const mean = (at(b, r) - at(b, l) - at(t, r) + at(t, l)) / ((r - l) * (b - t))
      out[y * width + x] = (data[y * width + x] ?? 0) - mean
    }
  return out
}

/**
 * Moves and scales a rough position until the shapes of both pictures agree best. Both positions go
 * from 0 to 1 in width and height. The score is a correlation, up to 1.
 */
export function refine(grid: Gray, source: Gray, start: Matrix) {
  const [g, s] = [reduce(grid, side), reduce(source, (side * 5) / 4)]
  const [own, other] = [shapes(g), shapes(s)]
  const score = (m: Matrix, step: number) => {
    let [aa, bb, ab] = [0, 0, 0]
    for (let y = step >> 1; y < g.height; y += step)
      for (let x = step >> 1; x < g.width; x += step) {
        const [px, py] = [(x + 0.5) / g.width, (y + 0.5) / g.height]
        const u = Math.floor((m.a * px + m.b * py + m.tx) * s.width)
        const v = Math.floor((m.c * px + m.d * py + m.ty) * s.height)
        if (u < 0 || v < 0 || u >= s.width || v >= s.height) continue
        const p = own[y * g.width + x] ?? 0
        const q = other[v * s.width + u] ?? 0
        aa += p * p
        bb += q * q
        ab += p * q
      }
    return ab / Math.sqrt(aa * bb + 1)
  }
  // The part keeps its middle while its size changes.
  const changed = (m: Matrix, by: number, dx: number, dy: number): Matrix => {
    const [cx, cy] = [m.a / 2 + m.b / 2 + m.tx, m.c / 2 + m.d / 2 + m.ty]
    const [a, b, c, d] = [m.a * by, m.b * by, m.c * by, m.d * by]
    return { a, b, c, d, tx: cx - a / 2 - b / 2 + dx, ty: cy - c / 2 - d / 2 + dy }
  }
  let best = { score: score(start, 2), matrix: start }
  // From steps of two pixels in a wide range to single pixels close by.
  for (const { reach, pixels, sizes, step } of [
    { reach: 7, pixels: 2, sizes: [0.92, 0.94, 0.96, 0.98, 1, 1.02, 1.04, 1.06, 1.08], step: 3 },
    { reach: 2, pixels: 1, sizes: [0.99, 0.995, 1, 1.005, 1.01], step: 1 },
  ]) {
    const from = best.matrix
    for (const size of sizes)
      for (let j = -reach; j <= reach; j++)
        for (let i = -reach; i <= reach; i++) {
          const matrix = changed(from, size, (i * pixels) / s.width, (j * pixels) / s.height)
          const value = score(matrix, step)
          if (value > best.score) best = { score: value, matrix }
        }
  }
  return best
}
