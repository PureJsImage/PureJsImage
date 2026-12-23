import type { Matrix } from '../locate/fit.ts'
import type { Patch, Row, Size } from './types.ts'

/** Three numbers for each pixel of a panel. NaN where the picture has none. */
export type Panel = Float32Array

/** Draw a part of a picture on the pixels of a panel, turned and scaled as the matrix says. */
export function drawPanel(
  { view, box, framed, zoom, flipped }: Row,
  { width, height }: Size,
  patch: Patch | undefined,
  matrix: Matrix | undefined,
): Panel {
  const output = new Float32Array(width * height * 3).fill(Number.NaN)
  if (!patch) return output
  const { data, x: left, y: top, stepX, stepY } = patch
  const [right, bottom] = [patch.width - 1, patch.height - 1]
  const { a, b, c, d, tx, ty, g = 0, h = 0 } = matrix ?? { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 }
  // A panel pixel can still cover a little more than one pixel of the patch.
  const each = Math.hypot(a, c) / zoom / Math.min(stepX, stepY)
  const parts = Math.max(1, Math.min(4, Math.ceil(each - 0.1)))
  const share = 1 / (parts * parts)
  for (let row = 0, to = 0; row < height; row++)
    for (let column = 0; column < width; column++, to += 3) {
      let red = 0
      let green = 0
      let blue = 0
      let missing = false
      for (let n = 0; n < parts * parts && !missing; n++) {
        const x = view.x + (column + ((n % parts) + 0.5) / parts) / zoom
        const down = (row + (Math.floor(n / parts) + 0.5) / parts) / zoom
        const y = flipped ? view.y + view.height - down : view.y + down
        if (
          !framed &&
          (x < box.x || y < box.y || x > box.x + box.width || y > box.y + box.height)
        ) {
          missing = true
          break
        }
        const z = 1 + g * x + h * y
        const u = ((a * x + b * y + tx) / z - left) / stepX
        const v = ((c * x + d * y + ty) / z - top) / stepY
        if (!(u >= 0 && v >= 0 && u <= right + 1 && v <= bottom + 1)) {
          missing = true
          break
        }
        const s = Math.max(0, Math.min(right, u - 0.5))
        const t = Math.max(0, Math.min(bottom, v - 0.5))
        const i = Math.floor(s)
        const j = Math.floor(t)
        const p = s - i
        const q = t - j
        const from = (j * patch.width + i) * 3
        const next = p ? 3 : 0
        const under = q ? patch.width * 3 : 0
        const first = (1 - p) * (1 - q) * share
        const second = p * (1 - q) * share
        const third = (1 - p) * q * share
        const fourth = p * q * share
        red +=
          first * Number(data[from]) +
          second * Number(data[from + next]) +
          third * Number(data[from + under]) +
          fourth * Number(data[from + under + next])
        green +=
          first * Number(data[from + 1]) +
          second * Number(data[from + next + 1]) +
          third * Number(data[from + under + 1]) +
          fourth * Number(data[from + under + next + 1])
        blue +=
          first * Number(data[from + 2]) +
          second * Number(data[from + next + 2]) +
          third * Number(data[from + under + 2]) +
          fourth * Number(data[from + under + next + 2])
      }
      if (missing) continue
      output[to] = red
      output[to + 1] = green
      output[to + 2] = blue
    }
  return output
}
