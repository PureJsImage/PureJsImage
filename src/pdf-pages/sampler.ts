import type { Picture } from './pictures.ts'

function mix(data: Uint8Array, at: number, dx: number, dy: number, u: number, v: number) {
  return (
    (Number(data[at]) * (1 - u) + Number(data[at + dx]) * u) * (1 - v) +
    (Number(data[at + dy]) * (1 - u) + Number(data[at + dy + dx]) * u) * v
  )
}

/** One sample with its opacity in the high byte. `paint` is the color of a stencil. */
function sample({ pixels, alpha, stencil }: Picture, at: number, paint: number) {
  const k = at * 3
  return stencil
    ? (Number(pixels[k]) << 24) | paint
    : ((alpha ? Number(alpha[at]) : 255) << 24) |
        (Number(pixels[k]) << 16) |
        (Number(pixels[k + 1]) << 8) |
        Number(pixels[k + 2])
}
/** The same between four samples. `dx` and `dy` lead to the next sample in both directions. */
function between(
  { pixels, alpha, stencil }: Picture,
  at: number,
  dx: number,
  dy: number,
  u: number,
  v: number,
  paint: number,
) {
  const k = at * 3
  const r = mix(pixels, k, 3 * dx, 3 * dy, u, v)
  if (stencil) return (Math.round(r) << 24) | paint
  const opacity = alpha ? mix(alpha, at, dx, dy, u, v) : 255
  const factor = 255 / (opacity || 1)
  return (
    (Math.round(opacity) << 24) |
    (Math.round(r * factor) << 16) |
    (Math.round(mix(pixels, k + 1, 3 * dx, 3 * dy, u, v) * factor) << 8) |
    Math.round(mix(pixels, k + 2, 3 * dx, 3 * dy, u, v) * factor)
  )
}

/** One row of a picture without its separate mask. Each pixel shows the picture at its center. */
function plain(pic: Picture, x: number, count: number, paint: number) {
  const { width, height, smooth, back } = pic
  const [a, b, c, d, e, f] = back
  // Between the centers of two samples, each counts by its distance.
  const half = smooth ? 0.5 : 0
  const across = (px: number, y: number) =>
    Math.max(0, Math.min(width - 1, px * a + y * c + e - half))
  const down = (px: number, y: number) =>
    Math.max(0, Math.min(height - 1, px * b + y * d + f - half))
  if ((!b && !c) || (!a && !d)) {
    // The columns are the same in each row, or the rows after a quarter turn.
    const upright = !b && !c
    const along = upright ? across : down,
      other = upright ? down : across
    // Only a part of a large picture can be in memory.
    const made = pic.part ?? { x: 0, y: 0, width, height }
    const base = -(made.y * made.width + made.x)
    const [step, size] = upright ? [1, width] : [made.width, height],
      [rowStep, rows] = upright ? [made.width, height] : [1, width]
    const at = new Int32Array(count),
      next = new Int32Array(count),
      part = new Float64Array(count)
    for (let i = 0; i < count; i++) {
      const u = along(x + i + 0.5, 0),
        col = Math.floor(u)
      at[i] = col * step
      next[i] = col === size - 1 ? 0 : step
      part[i] = u - col
    }
    // Most pictures have three colors and no opacity.
    const { pixels } = pic
    const opaque = !pic.stencil && !pic.alpha
    // Between two samples there is nothing to mix if each pixel lies on one of them.
    const aligned = part.every((u) => u < 1e-6)
    return (y: number, line: Int32Array) => {
      const v = other(0, y),
        row = Math.floor(v)
      const start = base + row * rowStep,
        below = row === rows - 1 ? 0 : rowStep
      const w = v - row
      if (!smooth || (opaque && aligned && w < 1e-6)) {
        if (!opaque)
          for (let i = 0; i < count; i++) line[i] = sample(pic, start + Number(at[i]), paint)
        else
          for (let i = 0; i < count; i++) {
            const k = 3 * (start + Number(at[i]))
            line[i] =
              0xff000000 |
              (Number(pixels[k]) << 16) |
              (Number(pixels[k + 1]) << 8) |
              Number(pixels[k + 2])
          }
      } else if (!opaque)
        for (let i = 0; i < count; i++) {
          const from = start + Number(at[i])
          line[i] = between(pic, from, Number(next[i]), below, Number(part[i]), w, paint)
        }
      else
        for (let i = 0; i < count; i++) {
          const u = Number(part[i]),
            k = 3 * (start + Number(at[i])),
            dx = 3 * Number(next[i]),
            dy = 3 * below
          line[i] =
            0xff000000 |
            ((mix(pixels, k, dx, dy, u, w) + 0.5) << 16) |
            ((mix(pixels, k + 1, dx, dy, u, w) + 0.5) << 8) |
            (mix(pixels, k + 2, dx, dy, u, w) + 0.5)
        }
    }
  }
  return (y: number, line: Int32Array) => {
    for (let i = 0; i < count; i++) {
      const u = across(x + i + 0.5, y),
        v = down(x + i + 0.5, y)
      const col = Math.floor(u),
        row = Math.floor(v),
        at = row * width + col
      line[i] = smooth
        ? between(
            pic,
            at,
            col === width - 1 ? 0 : 1,
            row === height - 1 ? 0 : width,
            u - col,
            v - row,
            paint,
          )
        : sample(pic, at, paint)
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
