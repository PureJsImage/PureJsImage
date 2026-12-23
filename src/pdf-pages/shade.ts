import { noInk, spaceOf } from '../readers/pdf/colors.ts'
import type { File } from '../readers/pdf/file.ts'
import { tintFunction } from '../readers/pdf/functions.ts'
import { type Matrix, multiply } from '../readers/pdf/pages.ts'
import { bad, type Dict, dict, integer, stream, type Value } from '../readers/pdf/syntax.ts'
import { group, type Paint, type Target } from './layers.ts'
import { inverse, type Room, rectangle } from './path.ts'
import { colorConverter, pageColors } from './state.ts'

export function pixel(dst: Target, k: number, color: number) {
  dst.alpha[k] = dst.shape[k] = 255
  dst.rgb[k * 3] = color >> 16
  dst.rgb[k * 3 + 1] = color >> 8
  dst.rgb[k * 3 + 2] = color
}

function gradient(
  file: File,
  d: Dict,
  m: Matrix,
  type: number,
  values: Float64Array,
  color: () => number,
  room: Room,
): Paint {
  const back =
    inverse(type === 1 && d.has('Matrix') ? multiply(m, file.nums(d.get('Matrix'), 6)) : m) ?? bad()
  const domain = file.nums(
    d.get('Domain') ?? (type === 1 ? [0, 1, 0, 1] : [0, 1]),
    type === 1 ? 4 : 2,
  )
  const [lo = 0, hi = 1, bottom = 0, top = 1] = domain
  const extend = file.get(d.get('Extend')) ?? [false, false]
  if (!Array.isArray(extend) || extend.length !== 2) bad()
  const before = file.get(extend[0]) === true,
    after = file.get(extend[1]) === true
  const radial = type === 3
  const coords = type === 1 ? [] : file.nums(d.get('Coords'), radial ? 6 : 4)
  const x0 = Number(coords[0]),
    y0 = Number(coords[1]),
    r0 = radial ? Number(coords[2]) : 0
  const dx = Number(coords[radial ? 3 : 2]) - x0,
    dy = Number(coords[radial ? 4 : 3]) - y0,
    dr = radial ? Number(coords[5]) - r0 : 0
  if (r0 < 0 || r0 + dr < 0) bad()
  const a = dx * dx + dy * dy - dr * dr
  function valid(t: number) {
    return Number.isFinite(t) && (t >= 0 || before) && (t <= 1 || after) && r0 + t * dr >= 0
  }
  // Axis-aligned ramps repeat the same input on each row or column.
  // Keep exact inputs so a sharp transition never moves to a nearby sample.
  const slots = type === 2 ? 2048 : 0
  room.take(slots * 12)
  const keys = new Float64Array(slots).fill(NaN),
    colors = new Uint32Array(slots)
  return (_, dst) => {
    const { x, y, width, height } = dst.area
    for (let j = 0, k = 0; j < height; j++) {
      const u = (y + j + 0.5) * back[2] + back[4],
        v = (y + j + 0.5) * back[3] + back[5]
      for (let i = 0; i < width; i++, k++) {
        const px = u + (x + i + 0.5) * back[0],
          py = v + (x + i + 0.5) * back[1]
        if (type === 1) {
          if (px < lo || px > hi || py < bottom || py > top) continue
          values[0] = px
          values[1] = py
        } else {
          const xx = px - x0,
            yy = py - y0
          const b = xx * dx + yy * dy + r0 * dr
          let t = b / a
          if (radial) {
            // Solve |p-c(t)|²=r(t)². The last valid circle covers earlier ones.
            const c = xx * xx + yy * yy - r0 * r0
            if (!a) t = c / (2 * b)
            else {
              const det = b * b - a * c
              if (det < 0) continue
              const q = b + (b < 0 ? -1 : 1) * Math.sqrt(det)
              const first = q / a,
                second = q ? c / q : first
              t = Math.max(first, second)
              if (!valid(t)) t = Math.min(first, second)
            }
          }
          if (!valid(t)) continue
          values[0] = lo + (hi - lo) * Math.min(1, Math.max(0, t))
        }
        if (type === 2) {
          const key = Number(values[0])
          const slot =
            ((dy === 0 && back[0] === 0) || (dx === 0 && back[2] === 0) ? y + j : x + i) &
            (slots - 1)
          if (keys[slot] !== key) {
            colors[slot] = color()
            keys[slot] = key
          }
          pixel(dst, k, Number(colors[slot]))
        } else pixel(dst, k, color())
      }
    }
  }
}

export async function shading(
  file: File,
  res: Dict,
  value: Value,
  m: Matrix,
  pattern: boolean,
  room: Room,
) {
  const obj = stream(value)
  const d = pageColors(file, res, obj?.dict ?? dict(value))
  const type = integer(file.get(d.get('ShadingType')), 1)
  if (type > 7) bad()
  const layer = group([], true, false)
  if (noInk(file, res, d.get('ColorSpace'))) return layer
  const { budget } = file
  const start = budget.bytes
  const spec = await spaceOf(file, d, res)
  const convert = colorConverter(spec)
  const fn = file.get(d.get('Function'))
  const n = type === 1 ? 2 : fn ? 1 : spec.channels
  const evaluate = fn ? await tintFunction(file, fn, n, spec.channels) : undefined
  if (type < 4 && !evaluate) bad()
  const values = new Float64Array(n),
    out = new Float64Array(spec.channels)
  function color() {
    if (!evaluate) return convert(values)
    evaluate(values, out)
    return convert(out)
  }
  room.take(1024 + start - budget.bytes)
  const background =
    pattern && d.has('Background')
      ? convert(Float64Array.from(file.nums(d.get('Background'), spec.channels)))
      : undefined
  const bbox = d.has('BBox') ? file.nums(d.get('BBox'), 4) : undefined
  const [x = 0, y = 0, r = 0, t = 0] = bbox ?? []
  const shape = bbox ? rectangle(m, x, y, r - x, t - y).fill(room) : undefined
  const paint =
    type <= 3
      ? gradient(file, d, m, type, values, color, room)
      : await (await import('./mesh.ts')).mesh(file, obj ?? bad(), m, type, values, color, room)
  layer.paint = (painter, dst, space) => {
    const { width, height, x, y } = dst.area
    if (background !== undefined) for (let k = 0; k < width * height; k++) pixel(dst, k, background)
    // The functions charge their PDF budget. Move this cost to the current
    // read so a second region read has the same allowance as the first.
    const available = budget.bytes
    try {
      paint(painter, dst, space)
    } finally {
      const spent = available - budget.bytes
      budget.bytes = available
      painter.scanner.spend(spent)
    }
    if (shape) {
      const box = painter.scanner.scan(shape, dst.area, painter.mask)
      for (let j = 0, k = 0; j < height; j++)
        for (let i = 0; i < width; i++, k++) {
          if (!dst.alpha[k]) continue
          const dx = x + i - (box?.x ?? 0),
            dy = y + j - (box?.y ?? 0)
          dst.shape[k] = dst.alpha[k] =
            box && dx >= 0 && dy >= 0 && dx < box.width && dy < box.height
              ? Number(painter.mask[dy * box.width + dx])
              : 0
        }
    }
  }
  return layer
}
