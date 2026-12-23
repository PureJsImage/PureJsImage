import type { Area } from '../readers/pdf/pixels.ts'
import type { Scanner } from './scan.ts'

// Traverse a tensor patch in rows. The PDF stores the boundary clockwise
// followed by four interior points. A Coons patch has just the boundary.
function cubic(a: number, b: number, c: number, d: number, t: number) {
  const s = 1 - t
  return s * s * s * a + 3 * s * t * (s * b + t * c) + t * t * t * d
}
export function patch(
  data: Float64Array,
  start: number,
  points: number,
  rows: Float64Array,
  stride: number,
  triangle: (v: Float64Array, a: number, b: number, c: number) => void,
  area: Area,
  scanner: Scanner,
) {
  let l = Infinity,
    r = -Infinity,
    t = Infinity,
    b = -Infinity
  for (let i = start; i < start + points * 2; i += 2) {
    const x = Number(data[i]),
      y = Number(data[i + 1])
    l = Math.min(l, x)
    r = Math.max(r, x)
    t = Math.min(t, y)
    b = Math.max(b, y)
  }
  // Coons interpolation can go beyond the hull of the boundary points.
  const mx = points === 12 ? r - l : 0,
    my = points === 12 ? b - t : 0
  if (
    r + mx < area.x ||
    l - mx > area.x + area.width ||
    b + my < area.y ||
    t - my > area.y + area.height
  )
    return
  const n = Math.max(4, Math.min(64, Math.ceil(Math.sqrt(4 * Math.max(r - l, b - t)))))
  scanner.spend((n + 1) ** 2 * (stride + 12))
  const pitch = (n + 1) * stride
  const at = (p: number, c: number) => Number(data[start + p * 2 + c])
  function curve(a: number, b: number, c: number, d: number, t: number, k: number) {
    return cubic(at(a, k), at(b, k), at(c, k), at(d, k), t)
  }
  for (let j = 0; j <= n; j++) {
    const v = j / n
    for (let i = 0; i <= n; i++) {
      const u = i / n
      const pos = (j % 2) * pitch + i * stride
      for (let k = 0; k < 2; k++) {
        const top = curve(0, 1, 2, 3, u, k),
          bottom = curve(9, 8, 7, 6, u, k)
        if (points === 16)
          rows[pos + k] = cubic(
            top,
            curve(11, 12, 13, 4, u, k),
            curve(10, 15, 14, 5, u, k),
            bottom,
            v,
          )
        else {
          const left = curve(0, 11, 10, 9, v, k),
            right = curve(3, 4, 5, 6, v, k)
          rows[pos + k] =
            (1 - v) * (top - (1 - u) * at(0, k) - u * at(3, k)) +
            v * (bottom - (1 - u) * at(9, k) - u * at(6, k)) +
            (1 - u) * left +
            u * right
        }
      }
      for (let k = 2; k < stride; k++) {
        const p = start + points * 2 + k - 2,
          nc = stride - 2
        rows[pos + k] =
          (1 - v) * ((1 - u) * Number(data[p]) + u * Number(data[p + nc])) +
          v * ((1 - u) * Number(data[p + 3 * nc]) + u * Number(data[p + 2 * nc]))
      }
      if (i && j) {
        const prev = pos + (j % 2 ? -pitch : pitch)
        triangle(rows, prev - stride, prev, pos - stride)
        triangle(rows, pos - stride, prev, pos)
      }
    }
  }
}
