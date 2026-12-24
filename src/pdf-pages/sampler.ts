import type { Picture } from './pictures.ts'

function mix(data: Uint8Array, at: number, dx: number, dy: number, u: number, v: number) {
  return (
    (Number(data[at]) * (1 - u) + Number(data[at + dx]) * u) * (1 - v) +
    (Number(data[at + dy]) * (1 - u) + Number(data[at + dy + dx]) * u) * v
  )
}

/** One row of a picture without its separate mask. */
function plain(pic: Picture, x: number, count: number, paint: number) {
  const { width, height, pixels, alpha, stencil, smooth, back } = pic
  const [a, b, c, d, e, f] = back
  const across = (px: number, y: number) =>
    Math.max(0, Math.min(width - 1, (px * a + y * c + e) * width))
  const down = (px: number, y: number) =>
    Math.max(0, Math.min(height - 1, (1 - px * b - y * d - f) * height))
  // Without rotation the columns are the same in each row, and all of a row has one height.
  const upright = !b && !c
  const columns = new Float64Array(count)
  if (upright) for (let i = 0; i < count; i++) columns[i] = across(x + i + 0.5, 0)
  if (upright && !smooth) {
    const cells = Int32Array.from(columns, Math.floor)
    return (y: number, line: Int32Array) => {
      const start = Math.floor(down(0, y)) * width
      for (let i = 0; i < count; i++) {
        const at = start + Number(cells[i]),
          k = at * 3
        line[i] = stencil
          ? (Number(pixels[k]) << 24) | paint
          : ((alpha ? Number(alpha[at]) : 255) << 24) |
            (Number(pixels[k]) << 16) |
            (Number(pixels[k + 1]) << 8) |
            Number(pixels[k + 2])
      }
    }
  }
  return (y: number, line: Int32Array) => {
    let v = upright ? down(0, y) : 0
    for (let i = 0; i < count; i++) {
      const u = upright ? Number(columns[i]) : across(x + i + 0.5, y)
      if (!upright) v = down(x + i + 0.5, y)
      const col = Math.floor(u),
        row = Math.floor(v),
        at = row * width + col,
        k = at * 3
      if (!smooth) {
        line[i] = stencil
          ? (Number(pixels[k]) << 24) | paint
          : ((alpha ? Number(alpha[at]) : 255) << 24) |
            (Number(pixels[k]) << 16) |
            (Number(pixels[k + 1]) << 8) |
            Number(pixels[k + 2])
        continue
      }
      const dx = col === width - 1 ? 0 : 1,
        dy = row === height - 1 ? 0 : width
      const r = mix(pixels, k, 3 * dx, 3 * dy, u - col, v - row)
      if (stencil) {
        line[i] = (Math.round(r) << 24) | paint
        continue
      }
      const opacity = alpha ? mix(alpha, at, dx, dy, u - col, v - row) : 255
      const factor = 255 / (opacity || 1)
      line[i] =
        (Math.round(opacity) << 24) |
        (Math.round(r * factor) << 16) |
        (Math.round(mix(pixels, k + 1, 3 * dx, 3 * dy, u - col, v - row) * factor) << 8) |
        Math.round(mix(pixels, k + 2, 3 * dx, 3 * dy, u - col, v - row) * factor)
    }
  }
}

/**
 * Rows of a placed picture from column `x`. Each pixel has its opacity in the high byte. `paint`
 * is the color of a stencil. The next row replaces the last one.
 */
export function pictureRows(pic: Picture, x: number, count: number, paint: number) {
  const line = new Int32Array(count)
  const own = plain(pic, x, count, paint)
  const cover = pic.mask && plain(pic.mask, x, count, 0)
  const opacity = new Int32Array(cover ? count : 0)
  return (y: number) => {
    own(y + 0.5, line)
    if (cover) {
      cover(y + 0.5, opacity)
      for (let i = 0; i < count; i++)
        line[i] = (Number(line[i]) & 0xffffff) | (Number(opacity[i]) & 0xff000000)
    }
    return line
  }
}
