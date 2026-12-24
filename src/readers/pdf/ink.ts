/**
 * Device CMYK to sRGB, with inks from 0 to 1. The end points are the sixteen combinations of solid
 * inks as pdfimages shows them, and the colors between them mix in proportion. Written out, that is
 * one polynomial for each channel. The half rounds to the nearest level.
 */
export function ink(c: number, m: number, y: number, k: number, out: Uint8Array, p: number) {
  const cm = c * m,
    cy = c * y,
    my = m * y,
    cmy = cm * y
  out[p] =
    255.5 -
    255 * c -
    19 * m +
    65 * cm +
    my +
    7 * cmy +
    k * (-220 + 220 * c + 20 * m - 66 * cm - 7 * y + 7 * cy + 4 * my - 12 * cmy)
  out[p + 1] =
    255.5 -
    82 * c -
    255 * m +
    131 * cm -
    13 * y +
    6 * cy +
    41 * my -
    29 * cmy +
    k * (-224 + 66 * c + 224 * m - 115 * cm + 8 * y + 3 * cy - 36 * my + 20 * cmy)
  out[p + 2] =
    255.5 -
    16 * c -
    115 * m +
    22 * cm -
    255 * y +
    96 * cy +
    151 * my -
    81 * cmy +
    k * (-223 + 20 * c + 83 * m - 24 * cm + 223 * y - 100 * cy - 119 * my + 83 * cmy)
}

/** Rows of 8-bit inks. `levels` has 256 values from 0 to 1 for each ink. */
export function inkRows(data: Uint8Array, levels: Float64Array, out: Uint8Array) {
  let last = -1
  for (let i = 0, p = 0; p < out.length; i += 4, p += 3) {
    const c = data[i] ?? 0,
      m = data[i + 1] ?? 0,
      y = data[i + 2] ?? 0,
      k = data[i + 3] ?? 0
    // Paper and solid areas repeat the color of the pixel before.
    const next = (c << 24) | (m << 16) | (y << 8) | k
    if (next === last && p) {
      out[p] = Number(out[p - 3])
      out[p + 1] = Number(out[p - 2])
      out[p + 2] = Number(out[p - 1])
      continue
    }
    last = next
    ink(
      Number(levels[c]),
      Number(levels[256 + m]),
      Number(levels[512 + y]),
      Number(levels[768 + k]),
      out,
      p,
    )
  }
}
