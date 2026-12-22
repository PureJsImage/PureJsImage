// CIEDE2000 with the three parametric factors set to one.
const rad = Math.PI / 180
function hue(a: number, b: number) {
  const angle = Math.atan2(b, a) / rad
  return angle < 0 ? angle + 360 : angle
}
function ratio(chroma: number) {
  const t = (chroma / 25) ** 7
  return Math.sqrt(t / (1 + t))
}
export function deltaE2000(l1: number, a1: number, b1: number, l2: number, a2: number, b2: number) {
  const gain = 1 + 0.5 * (1 - ratio((Math.hypot(a1, b1) + Math.hypot(a2, b2)) / 2))
  const u = a1 * gain,
    v = a2 * gain
  const c1 = Math.hypot(u, b1),
    c2 = Math.hypot(v, b2)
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
  const t =
    1 -
    0.17 * Math.cos((h - 30) * rad) +
    0.24 * Math.cos(2 * h * rad) +
    0.32 * Math.cos((3 * h + 6) * rad) -
    0.2 * Math.cos((4 * h - 63) * rad)
  const light = (l2 - l1) / (1 + (0.015 * s) / Math.sqrt(20 + s))
  const chroma = (c2 - c1) / (1 + 0.045 * c)
  const angle = (2 * Math.sqrt(c1 * c2) * Math.sin((dh * rad) / 2)) / (1 + 0.015 * c * t)
  const rotation = -2 * ratio(c) * Math.sin(60 * rad * Math.exp(-(((h - 275) / 25) ** 2)))
  return Math.sqrt(light * light + chroma * chroma + angle * angle + rotation * chroma * angle)
}

const linear = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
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
