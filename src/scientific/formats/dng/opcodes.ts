import { invalidInput, limitExceeded } from '../../../errors.ts'
import type { Dng } from './header.ts'

const names = [
  '',
  'WarpRectilinear',
  'WarpFisheye',
  'FixVignetteRadial',
  'FixBadPixelsConstant',
  'FixBadPixelsList',
  'TrimBounds',
  'MapTable',
  'MapPolynomial',
  'GainMap',
  'DeltaPerRow',
  'DeltaPerColumn',
  'ScalePerRow',
  'ScalePerColumn',
  'WarpRectilinear2',
]
/** Gain maps and polynomials together can visit each sample this often. Phones need one or two. */
const mostVisits = 8
const mostPoints = 1_000_000
function invalid(): never {
  throw invalidInput('Malformed DNG opcode list.')
}
function area(b: DataView, d: Dng) {
  if (b.byteLength < 32) invalid()
  const y = b.getUint32(0),
    x = b.getUint32(4),
    bottom = b.getUint32(8),
    right = b.getUint32(12)
  const plane = b.getUint32(16),
    planes = b.getUint32(20),
    dy = b.getUint32(24),
    dx = b.getUint32(28)
  if (
    !dx ||
    !dy ||
    !planes ||
    plane + planes > d.channels ||
    x >= right ||
    y >= bottom ||
    right > d.width ||
    bottom > d.height
  )
    invalid()
  return { x, y, bottom, right, plane, planes, dx, dy }
}
function gainMap(b: DataView, d: Dng) {
  const a = area(b, d)
  if (b.byteLength < 76) invalid()
  const h = b.getUint32(32),
    w = b.getUint32(36),
    sy = b.getFloat64(40),
    sx = b.getFloat64(48),
    oy = b.getFloat64(56),
    ox = b.getFloat64(64),
    n = b.getUint32(72)
  if (
    !w ||
    !h ||
    !(sx > 0 && sy > 0) ||
    ![sx, sy, ox, oy].every(Number.isFinite) ||
    !(n === 1 || n === a.planes) ||
    76 + w * h * n * 4 !== b.byteLength
  )
    invalid()
  const values = new Float32Array(w * h * n)
  for (let i = 0; i < values.length; i++) {
    const v = b.getFloat32(76 + i * 4)
    if (!Number.isFinite(v) || v < 0) invalid()
    values[i] = v
  }
  return { ...a, w, h, sx, sy, ox, oy, n, values }
}
function polynomial(b: DataView, d: Dng) {
  const a = area(b, d)
  if (b.byteLength < 36) invalid()
  const degree = b.getUint32(32)
  if (degree > 8 || b.byteLength !== 44 + degree * 8) invalid()
  const coeff = new Float64Array(degree + 1)
  for (let i = 0; i <= degree; i++) coeff[i] = b.getFloat64(36 + 8 * i)
  if (!coeff.every(Number.isFinite)) invalid()
  return { ...a, degree, coeff }
}
function lens(b: DataView) {
  if (b.byteLength !== 68 || b.getUint32(0) !== 1) return
  const k = Float64Array.from({ length: 8 }, (_, i) => b.getFloat64(4 + 8 * i))
  if (!k.every(Number.isFinite)) invalid()
  const [a = 1, b1 = 0, c = 0, e = 0, p = 0, q = 0, x = 0, y = 0] = k
  if (x < 0 || x > 1 || y < 0 || y > 1) invalid()
  return { a, b: b1, c, e, p, q, x, y }
}
function vignette(b: DataView, d: Dng, beforeWarp: boolean) {
  if (b.byteLength !== 56) invalid()
  const k = Float64Array.from({ length: 7 }, (_, i) => b.getFloat64(8 * i))
  const [a = 0, b1 = 0, c = 0, e = 0, f = 0, x = 0, y = 0] = k
  if (!k.every(Number.isFinite) || x < 0 || x > 1 || y < 0 || y > 1) invalid()
  const width = d.right - d.left,
    height = d.bottom - d.top
  const cx = x * width,
    cy = y * height
  const scale = 1 / (Math.max(cx, width - cx) ** 2 + Math.max(cy, height - cy) ** 2)
  return { a, b: b1, c, e, f, cx, cy, scale, beforeWarp }
}

export async function opcodes(d: Dng, warnings: string[]) {
  const gains: ReturnType<typeof gainMap>[] = []
  const curves: ReturnType<typeof polynomial>[] = []
  let shading: ReturnType<typeof vignette> | undefined
  let warp: ReturnType<typeof lens>
  let bad: number | undefined
  const points = new Set<number>()
  let visits = mostVisits * d.width * d.height * d.channels
  const visit = <T extends ReturnType<typeof area>>(a: T) => {
    visits -= Math.ceil((a.bottom - a.y) / a.dy) * Math.ceil((a.right - a.x) / a.dx) * a.planes
    if (visits < 0)
      throw limitExceeded('DNG has too many gain maps or polynomials. Export a corrected preview.')
    return a
  }
  for (const tag of [51008, 51009, 51022]) {
    const v = await d.raw.getTag(tag)
    if (!v) continue
    if (v.kind !== 'bytes' || v.value.length < 4) invalid()
    const data = new DataView(v.value.buffer, v.value.byteOffset, v.value.length)
    const count = data.getUint32(0)
    if (count > 64) throw limitExceeded('DNG has more than 64 opcodes in one list.')
    let offset = 4
    for (let i = 0; i < count; i++) {
      if (offset + 16 > data.byteLength) invalid()
      const id = data.getUint32(offset),
        length = data.getUint32(offset + 12)
      offset += 16
      if (length > data.byteLength - offset) invalid()
      const b = new DataView(data.buffer, data.byteOffset + offset, length)
      offset += length
      if (id === 9 && tag === 51009 && !curves.length) gains.push(visit(gainMap(b, d)))
      else if (id === 8 && tag === 51009) curves.push(visit(polynomial(b, d)))
      else if (id === 3 && tag === 51022 && !shading) shading = vignette(b, d, !warp)
      else if (id === 1 && tag === 51022 && !warp) {
        warp = lens(b)
        if (!warp) warnings.push('Skipped multi-plane WarpRectilinear.')
      } else if (id === 4 && length === 8 && tag === 51008 && bad === undefined)
        bad = b.getUint32(0)
      else if (id === 5 && tag === 51008 && length >= 12 && b.getUint32(8) === 0) {
        const n = b.getUint32(4)
        if (length !== 12 + n * 8) invalid()
        if (points.size + n > mostPoints)
          throw limitExceeded(
            'DNG lists more than a million bad pixels. Export a corrected preview.',
          )
        for (let j = 0; j < n; j++) {
          const y = b.getUint32(12 + j * 8),
            x = b.getUint32(16 + j * 8)
          if (x >= d.width || y >= d.height) invalid()
          points.add(y * d.width + x)
        }
      } else warnings.push(`Skipped ${names[id] || `opcode ${id}`} in DNG tag ${tag}.`)
    }
    if (offset !== data.byteLength) invalid()
  }
  return { gains, curves, warp, shading, bad, points }
}
export type Opcodes = Awaited<ReturnType<typeof opcodes>>
export function correct(line: Float32Array, y: number, d: Dng, ops: Opcodes) {
  const width = d.right - d.left,
    height = d.bottom - d.top,
    C = d.channels
  for (const m of ops.gains) {
    if (y < m.y || y >= m.bottom || (y - m.y) % m.dy) continue
    const v = Math.min(m.h - 1, Math.max(0, ((y + 0.5) / height - m.oy) / m.sy)),
      j = Math.floor(v),
      fy = v - j
    const next = j + 1 < m.h ? m.w * m.n : 0
    for (let x = m.x; x < Math.min(m.right, width); x += m.dx) {
      const u = Math.min(m.w - 1, Math.max(0, ((x + 0.5) / width - m.ox) / m.sx)),
        i = Math.floor(u),
        fx = u - i
      const east = i + 1 < m.w ? m.n : 0
      for (let c = 0; c < m.planes; c++) {
        const k = (j * m.w + i) * m.n + (m.n === 1 ? 0 : c),
          a = m.values
        const gain =
          ((a[k] ?? 0) * (1 - fx) + (a[k + east] ?? 0) * fx) * (1 - fy) +
          ((a[k + next] ?? 0) * (1 - fx) + (a[k + next + east] ?? 0) * fx) * fy
        const pos = x * C + m.plane + c
        line[pos] = (line[pos] ?? 0) * gain
      }
    }
  }
  for (const m of ops.curves) {
    if (y < m.y || y >= m.bottom || (y - m.y) % m.dy) continue
    for (let x = m.x; x < Math.min(m.right, width); x += m.dx)
      for (let c = 0; c < m.planes; c++) {
        const i = x * C + m.plane + c,
          v = line[i] ?? 0
        let z = 0
        for (let k = m.degree; k >= 0; k--) z = z * v + (m.coeff[k] ?? 0)
        line[i] = z
      }
  }
}

// FixVignetteRadial uses the distance to the farthest corner as one radius.
export function correctShading(
  line: Float32Array,
  y: number,
  lens: NonNullable<Opcodes['shading']>,
) {
  const { a, b, c, e, f, cx, cy, scale } = lens
  const dy2 = (y + 0.5 - cy) ** 2
  for (let i = 0, x = 0.5 - cx; i < line.length; i += 3, x++) {
    const t = (x * x + dy2) * scale
    const gain = 1 + t * (a + t * (b + t * (c + t * (e + t * f))))
    if (!(gain >= 0 && gain <= 3.4e38)) invalid()
    line[i] = (line[i] ?? 0) * gain
    line[i + 1] = (line[i + 1] ?? 0) * gain
    line[i + 2] = (line[i + 2] ?? 0) * gain
  }
}
