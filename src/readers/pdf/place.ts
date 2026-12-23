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
  const row = rgbRow(pixels, fig, sx, sy, x0, x1)
  for (let j = y0; j < y1; j++) row(j, out, (j * width + x0) * 3)
}

export function rgbRow(
  pixels: Uint8Array,
  fig: Figure,
  sx: number,
  sy: number,
  x0: number,
  x1: number,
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
  const samples = (x1 - x0) * 3
  // An enlarged figure uses each of its rows several times. Stretch each one once.
  const spread = (at: number, stretched: Float64Array) => {
    for (let i = 0, k = 0; i < x1 - x0; i++) {
      const p = at + Number(from[i]),
        q = Math.min(p + 3, at + row - 3),
        u = Number(fraction[i])
      for (let c = 0; c < 3; c++)
        stretched[k++] = Number(pixels[p + c]) * (1 - u) + Number(pixels[q + c]) * u
    }
  }
  let upper = new Float64Array(samples),
    lower = new Float64Array(samples)
  let upperRow = -1,
    lowerRow = -1
  return (j: number, out: Uint8Array, at: number) => {
    const pos = Math.min(h - 1, Math.max(0, (j - top) * stepY))
    const low = Math.floor(pos),
      next = Math.min(h - 1, low + 1),
      v = pos - low
    if (low === lowerRow) {
      ;[upper, lower] = [lower, upper]
      ;[upperRow, lowerRow] = [lowerRow, upperRow]
    }
    if (low !== upperRow) spread(low * row, upper)
    upperRow = low
    if (next !== lowerRow) spread(next * row, lower)
    lowerRow = next
    for (let i = 0; i < samples; i++)
      out[at + i] = Math.round(Number(upper[i]) * (1 - v) + Number(lower[i]) * v)
  }
}
