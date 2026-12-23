// ISO 32000-1, 11.3.5. Components here run from zero to 255.
export const modes = [
  'Normal',
  'Multiply',
  'Screen',
  'Overlay',
  'Darken',
  'Lighten',
  'ColorDodge',
  'ColorBurn',
  'HardLight',
  'SoftLight',
  'Difference',
  'Exclusion',
  'Hue',
  'Saturation',
  'Color',
  'Luminosity',
]
function component(mode: number, b: number, s: number) {
  switch (mode) {
    case 1:
      return (b * s) / 255
    case 2:
      return b + s - (b * s) / 255
    case 3:
      return b <= 127.5 ? (2 * b * s) / 255 : 255 - (2 * (255 - b) * (255 - s)) / 255
    case 4:
      return Math.min(b, s)
    case 5:
      return Math.max(b, s)
    case 6:
      return !b ? 0 : s === 255 ? 255 : Math.min(255, (b * 255) / (255 - s))
    case 7:
      return b === 255 ? 255 : !s ? 0 : 255 - Math.min(255, ((255 - b) * 255) / s)
    case 8:
      return s <= 127.5 ? (2 * b * s) / 255 : 255 - (2 * (255 - b) * (255 - s)) / 255
    case 9: {
      const x = b / 255
      if (s <= 127.5) return b - (255 - 2 * s) * x * (1 - x)
      const d = x <= 0.25 ? ((16 * x - 12) * x + 4) * x : Math.sqrt(x)
      return b + (2 * s - 255) * (d - x)
    }
    case 10:
      return Math.abs(b - s)
    default:
      return b + s - (2 * b * s) / 255
  }
}
const lum = (r: number, g: number, b: number) => 0.3 * r + 0.59 * g + 0.11 * b
export function blend(mode: number, r: number, g: number, b: number, src: number) {
  const x = (src >> 16) & 255,
    y = (src >> 8) & 255,
    z = src & 255
  if (mode < 12)
    return (
      (Math.round(component(mode, r, x)) << 16) |
      (Math.round(component(mode, g, y)) << 8) |
      Math.round(component(mode, b, z))
    )
  // SetSat and SetLum preserve the ratios of the channel differences.
  // Scale about the luminance, then shorten the interval to fit the gamut.
  const source = mode === 12 || mode === 14
  const u = source ? x : r,
    v = source ? y : g,
    w = source ? z : b
  const target = mode === 15 ? lum(x, y, z) : lum(r, g, b)
  const l = lum(u, v, w),
    lo = Math.min(u, v, w),
    hi = Math.max(u, v, w)
  const sat =
    mode === 12 ? Math.max(r, g, b) - Math.min(r, g, b) : Math.max(x, y, z) - Math.min(x, y, z)
  const k =
    hi === lo
      ? 0
      : Math.min(mode < 14 ? sat / (hi - lo) : 1, target / (l - lo), (255 - target) / (hi - l))
  return (
    (Math.round(target + k * (u - l)) << 16) |
    (Math.round(target + k * (v - l)) << 8) |
    Math.round(target + k * (w - l))
  )
}
