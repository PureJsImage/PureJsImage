// CIEDE2000 with the three parametric factors set to one.
const rad = Math.PI / 180
const [cos30, sin30] = [Math.cos(30 * rad), Math.sin(30 * rad)]
const [cos6, sin6] = [Math.cos(6 * rad), Math.sin(6 * rad)]
const [cos63, sin63] = [Math.cos(63 * rad), Math.sin(63 * rad)]
function hue(a: number, b: number) {
  const angle = Math.atan2(b, a) / rad
  return angle < 0 ? angle + 360 : angle
}
// Math.hypot and ** take several times longer than these in V8, and this runs for each pixel.
const length = (a: number, b: number) => Math.sqrt(a * a + b * b)
function ratio(chroma: number) {
  const r = chroma / 25,
    cube = r * r * r,
    t = cube * cube * r
  return Math.sqrt(t / (1 + t))
}
export function deltaE2000(l1: number, a1: number, b1: number, l2: number, a2: number, b2: number) {
  const gain = 1 + 0.5 * (1 - ratio((length(a1, b1) + length(a2, b2)) / 2))
  const u = a1 * gain,
    v = a2 * gain
  const c1 = length(u, b1),
    c2 = length(v, b2)
  const h1 = hue(u, b1),
    h2 = hue(v, b2)
  let dh = h2 - h1,
    h = (h1 + h2) / 2
  if (!c1 || !c2) {
    dh = 0
    h = h1 + h2
  } else if (Math.abs(dh) > 180 + 1e-12) {
    dh += dh > 0 ? -360 : 360
    h += h < 180 ? 180 : -180
  }
  const c = (c1 + c2) / 2,
    s = ((l1 + l2) / 2 - 50) ** 2
  // The cosines of 2, 3 and 4 times the hue follow from one sine and one cosine.
  const cos = Math.cos(h * rad),
    sin = Math.sin(h * rad)
  const cos2 = 2 * cos * cos - 1,
    sin2 = 2 * sin * cos
  const t =
    1 -
    0.17 * (cos * cos30 + sin * sin30) +
    0.24 * cos2 +
    0.32 * ((cos * cos2 - sin * sin2) * cos6 - (sin * cos2 + cos * sin2) * sin6) -
    0.2 * ((2 * cos2 * cos2 - 1) * cos63 + 2 * sin2 * cos2 * sin63)
  const light = (l2 - l1) / (1 + (0.015 * s) / Math.sqrt(20 + s))
  const chroma = (c2 - c1) / (1 + 0.045 * c)
  const angle = (2 * Math.sqrt(c1 * c2) * Math.sin((dh * rad) / 2)) / (1 + 0.015 * c * t)
  const rotation = -2 * ratio(c) * Math.sin(60 * rad * Math.exp(-(((h - 275) / 25) ** 2)))
  return Math.sqrt(light * light + chroma * chroma + angle * angle + rotation * chroma * angle)
}

const curve = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
const bytes = Float64Array.from({ length: 256 }, (_, i) => curve(i / 255))
/** Light for a stored sRGB value from 0 to 1. Whole 8-bit values come from the table. */
function linear(v: number) {
  const byte = Math.round(v * 255)
  return byte >= 0 && byte < 256 && Math.abs(byte / 255 - v) < 1e-12
    ? Number(bytes[byte])
    : curve(v)
}
const root = (v: number) => (v > 216 / 24389 ? Math.cbrt(v) : (v * 841) / 108 + 4 / 29)
function lab(out: Float64Array, i: number, r: number, g: number, b: number) {
  const x = root((0.4124564 * r + 0.3575761 * g + 0.1804375 * b) / 0.95047)
  const y = root(0.2126729 * r + 0.7151522 * g + 0.072175 * b)
  const z = root((0.0193339 * r + 0.119192 * g + 0.9503041 * b) / 1.08883)
  out[i] = 116 * y - 16
  out[i + 1] = 500 * (x - y)
  out[i + 2] = 200 * (y - z)
}

export function colorDifference(values: Float64Array) {
  lab(values, 0, linear(Number(values[0])), linear(Number(values[1])), linear(Number(values[2])))
  lab(values, 3, linear(Number(values[3])), linear(Number(values[4])), linear(Number(values[5])))
  return deltaE2000(
    Number(values[0]),
    Number(values[1]),
    Number(values[2]),
    Number(values[3]),
    Number(values[4]),
    Number(values[5]),
  )
}
