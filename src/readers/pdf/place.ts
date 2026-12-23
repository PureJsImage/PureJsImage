import type { Figure } from './pages.ts'

// A PDF image covers all the device pixels between its outer edges. When those
// edges fall between pixels, interpolate across the resulting integer rectangle.
export function placeRgb(
  out: Uint8Array,
  width: number,
  pixels: Uint8Array,
  fig: Figure,
  sx: number,
  sy: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
) {
  const [a, , , d, x, y] = fig.matrix
  const left = Math.floor(x * sx + 1e-8),
    top = Math.floor((y + d) * sy + 1e-8)
  const across = Math.ceil((x + a) * sx - 1e-8) - left
  const down = Math.ceil(y * sy - 1e-8) - top
  const { width: w, height: h } = fig
  const stepX = w / across,
    stepY = h / down
  const from = new Uint32Array(x1 - x0),
    fraction = new Float64Array(x1 - x0)
  for (let i = x0; i < x1; i++) {
    const pos = Math.min(w - 1, Math.max(0, (i - left) * stepX))
    const low = Math.floor(pos)
    from[i - x0] = low * 3
    fraction[i - x0] = pos - low
  }
  const row = w * 3
  for (let j = y0; j < y1; j++) {
    const pos = Math.min(h - 1, Math.max(0, (j - top) * stepY))
    const low = Math.floor(pos),
      v = pos - low
    const first = low * row,
      second = Math.min(h - 1, low + 1) * row
    let at = (j * width + x0) * 3
    for (let i = 0; i < x1 - x0; i++) {
      const p = from[i] ?? 0,
        q = Math.min(p + 3, row - 3),
        u = fraction[i] ?? 0
      for (let c = 0; c < 3; c++) {
        const t = (pixels[first + p + c] ?? 0) * (1 - u) + (pixels[first + q + c] ?? 0) * u
        const b = (pixels[second + p + c] ?? 0) * (1 - u) + (pixels[second + q + c] ?? 0) * u
        out[at++] = Math.round(t * (1 - v) + b * v)
      }
    }
  }
}
