import { noInk, spaceOf } from '../readers/pdf/colors.ts'
import type { File } from '../readers/pdf/file.ts'
import { tintFunction } from '../readers/pdf/functions.ts'
import { type Matrix, multiply } from '../readers/pdf/pages.ts'
import type { Area } from '../readers/pdf/pixels.ts'
import { bad, type Dict, dict, integer, stream, type Value } from '../readers/pdf/syntax.ts'
import { group, type Paint, type Target } from './layers.ts'
import { inverse, type Room, rectangle } from './path.ts'
import { ramp } from './ramp.ts'
import { clipBand, covers, type Scanner } from './scan.ts'
import { colorConverter, pageColors } from './state.ts'

export function pixel(dst: Target, k: number, color: number) {
  dst.alpha[k] = dst.shape[k] = 255
  dst.rgb[k * 3] = color >> 16
  dst.rgb[k * 3 + 1] = color >> 8
  dst.rgb[k * 3 + 2] = color
}

/** The colors of a gradient in one row of a box. A pixel without a color, or without cover, is 0. */
type Row = (y: number, cover: Uint8Array | undefined, k: number) => Int32Array
const opaque = 0xff000000

function gradient(
  file: File,
  d: Dict,
  m: Matrix,
  type: number,
  values: Float64Array,
  color: () => number,
): (area: Area) => Row {
  const back =
    inverse(type === 1 && d.has('Matrix') ? multiply(m, file.nums(d.get('Matrix'), 6)) : m) ?? bad()
  const [xx, xy, yx, yy, left, above] = back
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
  if (type === 1)
    return ({ x, width }) => {
      const line = new Int32Array(width)
      return (y, cover, k) => {
        const u = (y + 0.5) * yx + left,
          v = (y + 0.5) * yy + above
        for (let i = 0; i < width; i++) {
          line[i] = 0
          if (cover && !cover[k + i]) continue
          const px = u + (x + i + 0.5) * xx,
            py = v + (x + i + 0.5) * xy
          if (px < lo || px > hi || py < bottom || py > top) continue
          values[0] = px
          values[1] = py
          line[i] = opaque | color()
        }
        return line
      }
    }
  const exact = (t: number) => {
    values[0] = t
    return color()
  }
  const length = (Math.hypot(dx, dy) + Math.abs(dr)) * Math.hypot(m[0], m[1], m[2], m[3])
  if (radial)
    return ({ x, width, height }) => {
      const line = new Int32Array(width)
      const at = ramp(exact, lo, hi, width * height, length)
      // The part of the line with a color. Outside of it, only an extended end has one.
      const valid = (t: number) =>
        (t >= 0 || before) && (t <= 1 || after) && r0 + t * dr >= 0 && Number.isFinite(t)
      return (y, cover, k) => {
        const u = (y + 0.5) * yx + left,
          v = (y + 0.5) * yy + above
        for (let i = 0; i < width; i++) {
          line[i] = 0
          if (cover && !cover[k + i]) continue
          const px = u + (x + i + 0.5) * xx - x0,
            py = v + (x + i + 0.5) * xy - y0
          // Solve |p-c(t)|²=r(t)². The last valid circle covers earlier ones.
          const b = px * dx + py * dy + r0 * dr,
            c = px * px + py * py - r0 * r0
          let t = c / (2 * b)
          if (a) {
            const det = b * b - a * c
            if (det < 0) continue
            const q = b + (b < 0 ? -1 : 1) * Math.sqrt(det)
            const first = q / a,
              second = q ? c / q : first
            t = Math.max(first, second)
            if (!valid(t)) t = Math.min(first, second)
          }
          if (valid(t))
            line[i] = opaque | at(t <= 0 ? lo : t >= 1 ? lo + (hi - lo) : lo + (hi - lo) * t)
        }
        return line
      }
    }
  // Ramps along an axis of the page repeat the same input on each row or column.
  const rows = (dy === 0 && xx === 0) || (dx === 0 && xy === 0)
  const columns = (dy === 0 && yx === 0) || (dx === 0 && yy === 0)
  return ({ x, width, height }) => {
    const line = new Int32Array(width),
      known = new Int32Array(columns ? width : 0)
    const at = ramp(exact, lo, hi, rows || columns ? 0 : width * height, length)
    function find(px: number, py: number) {
      const t = (px * dx + py * dy) / a
      if (!Number.isFinite(t) || (t < 0 && !before) || (t > 1 && !after)) return 0
      return opaque | at(t <= 0 ? lo : t >= 1 ? lo + (hi - lo) : lo + (hi - lo) * t)
    }
    return (y, cover, k) => {
      const u = (y + 0.5) * yx + left,
        v = (y + 0.5) * yy + above
      if (rows) return line.fill(find(u + (x + 0.5) * xx - x0, v + (x + 0.5) * xy - y0))
      for (let i = 0; i < width; i++) {
        line[i] = 0
        if (cover && !cover[k + i]) continue
        if (columns && known[i]) {
          line[i] = Number(known[i])
          continue
        }
        line[i] = find(u + (x + i + 0.5) * xx - x0, v + (x + i + 0.5) * xy - y0)
        if (columns) known[i] = Number(line[i])
      }
      return line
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
  const colors = type <= 3 ? gradient(file, d, m, type, values, color) : undefined
  // The functions charge their PDF budget. Move this cost to the current
  // read so a second region read has the same allowance as the first.
  function charged<T>(scanner: Scanner, action: () => T) {
    const available = budget.bytes
    try {
      return action()
    } finally {
      const spent = available - budget.bytes
      budget.bytes = available
      scanner.spend(spent)
    }
  }
  if (shape) layer.extent = shape
  if (colors && background === undefined)
    layer.rows = (scanner, area, cover, space) => {
      const row = colors(area)
      const n = area.width * area.height
      // The coverage of the box around the gradient becomes the opacity of its colors.
      const box = shape && !covers(shape, area) ? space.subarray(0, n) : undefined
      if (
        box &&
        shape &&
        clipBand(scanner, { shape, parent: undefined }, area, space.subarray(n, 2 * n), box)
      )
        for (let k = 0; k < n; k++) if (!box[k]) cover[k] = 0
      return (y, k) =>
        charged(scanner, () => {
          const line = row(y, cover, k)
          if (box)
            for (let i = 0; i < area.width; i++)
              if (line[i]) line[i] = (Number(line[i]) & 0xffffff) | (Number(box[k + i]) << 24)
          return line
        })
    }
  const paint: Paint = colors
    ? (_, dst) => {
        const { y, width, height } = dst.area
        const row = colors(dst.area)
        for (let j = 0, k = 0; j < height; j++) {
          const line = row(y + j, undefined, k)
          for (let i = 0; i < width; i++, k++) if (line[i]) pixel(dst, k, Number(line[i]))
        }
      }
    : await (await import('./mesh.ts')).mesh(file, obj ?? bad(), m, type, values, color, room)
  layer.paint = (painter, dst, space) => {
    const { width, height, x, y } = dst.area
    if (background !== undefined) for (let k = 0; k < width * height; k++) pixel(dst, k, background)
    charged(painter.scanner, () => paint(painter, dst, space))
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
