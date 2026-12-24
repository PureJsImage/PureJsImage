import type { File } from '../readers/pdf/file.ts'
import type { Matrix } from '../readers/pdf/pages.ts'
import type { Area } from '../readers/pdf/pixels.ts'
import { bad, bound, type Dict } from '../readers/pdf/syntax.ts'
import { group, Painter, put, type Target } from './layers.ts'
import { inverse, point, type Room, rectangle } from './path.ts'
import { type Group, type Mark, Scanner } from './scan.ts'
import { numeric } from './state.ts'

function copy(src: Target, q: number, dst: Target, p: number) {
  const a = Number(src.alpha[q])
  if (!a) return
  const rgb =
    (Number(src.rgb[q * 3]) << 16) | (Number(src.rgb[q * 3 + 1]) << 8) | Number(src.rgb[q * 3 + 2])
  put(dst, p, rgb, a / 255, Number(src.shape[q]) / 255, 0)
}

// A continuous tile wraps at the opposite edge. Interpolate premultiplied
// colors so transparent samples do not add a border to the next tile.
function smooth(src: Target, u: number, v: number, dst: Target, p: number) {
  const { width, height } = src.area
  const left = Math.floor(u),
    top = Math.floor(v)
  let alpha = 0,
    shape = 0,
    r = 0,
    g = 0,
    b = 0
  for (let j = 0; j < 2; j++) {
    const y = (height + top + j) % height
    const wy = j ? v - top : 1 - (v - top)
    for (let i = 0; i < 2; i++) {
      const q = y * width + ((width + left + i) % width)
      const weight = wy * (i ? u - left : 1 - (u - left)),
        a = Number(src.alpha[q]) * weight
      shape += Number(src.shape[q]) * weight
      alpha += a
      r += Number(src.rgb[3 * q]) * a
      g += Number(src.rgb[3 * q + 1]) * a
      b += Number(src.rgb[3 * q + 2]) * a
    }
  }
  if (alpha)
    put(
      dst,
      p,
      (Math.round(r / alpha) << 16) | (Math.round(g / alpha) << 8) | Math.round(b / alpha),
      alpha / 255,
      shape / 255,
      0,
    )
}

export async function tile(
  file: File,
  d: Dict,
  m: Matrix,
  room: Room,
  compile: (matrix: Matrix, area: Area) => Promise<Mark[]>,
): Promise<Group> {
  const [x = 0, y = 0, r = 0, t = 0] = file.nums(d.get('BBox'), 4)
  const sx = Math.abs(numeric(file.get(d.get('XStep')))),
    sy = Math.abs(numeric(file.get(d.get('YStep'))))
  if (!sx || !sy || r <= x || t <= y) bad()
  const back = inverse(m) ?? bad()
  const w = r - x,
    h = t - y
  const dx = Math.hypot(m[0], m[1]),
    dy = Math.hypot(m[2], m[3])
  const width = Math.max(1, Math.ceil(w * Math.max(dx, dx * sx < 1 ? 8 / sx : 0)))
  const height = Math.max(1, Math.ceil(h * Math.max(dy, dy * sy < 1 ? 8 / sy : 0)))
  const layer = group([], true, false)
  const across = Math.ceil(w / sx),
    down = Math.ceil(h / sy)
  const overlap = across * down
  bound(overlap <= 256 && back.every(Number.isFinite))
  // Cache one cell in its own axes. A gap costs no storage. Sample complete
  // periods when the whole grid is finer than the destination pixels.
  if (width * height <= 65536 && width <= 4096 && height <= 4096) {
    const area = { x: 0, y: 0, width, height }
    const a = width / w,
      b = height / h
    const marks = await compile([a, 0, 0, b, -x * a, -y * b], area)
    const cell = group(marks, true, false)
    const n = width * height
    room.take(n * (2 + cell.scratch) + 8 * (width + 2) + height * 4)
    const scan = new Scanner(width, height)
    scan.work = room.cells
    const painter = new Painter(scan, new Uint8Array(n), new Uint8Array(n))
    const src = painter.layer(cell, area, new Uint8Array(n * cell.scratch))
    room.cells = scan.work
    const tinyX = dx * sx < 1,
      tinyY = dy * sy < 1
    if ((tinyX || tinyY) && overlap === 1) {
      // Replace subpixel stripes by their mean premultiplied color.
      const nx = tinyX ? width : 1,
        ny = tinyY ? height : 1
      const fraction = (tinyX ? w / sx : 1) * (tinyY ? h / sy : 1)
      for (let j = 0; j < height; j += ny)
        for (let i = 0; i < width; i += nx) {
          let red = 0,
            green = 0,
            blue = 0,
            total = 0
          for (let v = j; v < j + ny; v++)
            for (let u = i; u < i + nx; u++) {
              const p = v * width + u,
                alpha = Number(src.alpha[p])
              total += alpha
              red += Number(src.rgb[p * 3]) * alpha
              green += Number(src.rgb[p * 3 + 1]) * alpha
              blue += Number(src.rgb[p * 3 + 2]) * alpha
            }
          const k = j * width + i
          src.alpha[k] = src.shape[k] = Math.round((total * fraction) / (nx * ny))
          src.rgb[3 * k] = Math.round(red / total)
          src.rgb[3 * k + 1] = Math.round(green / total)
          src.rgb[3 * k + 2] = Math.round(blue / total)
        }
    }
    const continuous = sx === w && sy === h && !tinyX && !tinyY
    // Fast constant spacing permits a small change of scale. A whole
    // number of device pixels keeps every copy on the same sample grid.
    const fixed = continuous && file.get(d.get('TilingType')) === 3 && !m[1] && !m[2]
    layer.paint = (painter, dst, _space, bounds) => {
      const area = dst.area
      // Start at the first full cell origin in pattern order. Use the
      // complete fill bounds so the phase stays the same across bands.
      if (fixed && bounds) {
        const left = m[0] > 0 ? bounds.left : bounds.right
        const top = m[3] > 0 ? bounds.top : bounds.bottom
        const col = Math.floor((left * back[0] + back[4] - x) / sx)
        const row = Math.floor((top * back[3] + back[5] - y) / sy)
        const xSign = Math.sign(m[0]),
          ySign = Math.sign(m[3])
        const x0 = xSign * Math.floor(xSign * ((x + col * sx) * m[0] + m[4]))
        const y0 = ySign * Math.floor(ySign * ((y + row * sy) * m[3] + m[5]))
        painter.scanner.spend(area.width * area.height)
        for (let j = 0, p = 0; j < area.height; j++) {
          const v = Math.floor((area.y + j + 0.5 - y0) * ySign)
          const at = (v - height * Math.floor(v / height)) * width
          for (let i = 0; i < area.width; i++, p++) {
            const u = Math.floor((area.x + i + 0.5 - x0) * xSign)
            copy(src, at + u - width * Math.floor(u / width), dst, p)
          }
        }
        return
      }
      // Finding the place in the cell takes longer than drawing the pixel.
      painter.scanner.spend(area.width * area.height * (1 + 4 * overlap))
      for (let j = 0, p = 0; j < area.height; j++) {
        const top = area.y + j + 0.5
        for (let i = 0; i < area.width; i++, p++) {
          const left = area.x + i + 0.5
          const u = left * back[0] + top * back[2] + back[4] - x
          const v = left * back[1] + top * back[3] + back[5] - y
          const first = tinyX && overlap === 1 ? 0 : u - sx * Math.floor(u / sx)
          const second = tinyY && overlap === 1 ? 0 : v - sy * Math.floor(v / sy)
          if (continuous && (m[1] || m[2])) {
            smooth(src, first * a - 0.5, second * b - 0.5, dst, p)
            continue
          }
          for (let k = down - 1; k >= 0; k--) {
            const row = Math.floor((second + k * sy) * b)
            if (row < 0 || row >= height) continue
            for (let l = across - 1; l >= 0; l--) {
              const col = Math.floor((first + l * sx) * a)
              if (col >= 0 && col < width) copy(src, row * width + col, dst, p)
            }
          }
        }
      }
    }
    return layer
  }
  // Large cells stay as paths. Translate the band to each intersecting cell.
  const bounds = rectangle(m, x, y, w, h).fill(room)
  const left = Math.floor(bounds.left),
    top = Math.floor(bounds.top)
  const marks = await compile(m, {
    x: left,
    y: top,
    width: Math.ceil(bounds.right) - left,
    height: Math.ceil(bounds.bottom) - top,
  })
  const cell = group(marks, true, false)
  layer.scratch += cell.scratch
  layer.paint = (painter, dst, space) => {
    const area = dst.area
    // Project the band corners without adding a path to the page budget on each read.
    const x1 = area.x - 1,
      x2 = area.x + area.width + 1
    const y1 = area.y - 1,
      y2 = area.y + area.height + 1
    const tl = point(back, x1, y1),
      tr = point(back, x2, y1)
    const bl = point(back, x1, y2),
      br = point(back, x2, y2)
    const i0 = Math.ceil((Math.min(tl.x, tr.x, bl.x, br.x) - r) / sx),
      j0 = Math.ceil((Math.min(tl.y, tr.y, bl.y, br.y) - t) / sy)
    const cols = Math.floor((Math.max(tl.x, tr.x, bl.x, br.x) - x) / sx) - i0 + 1,
      rows = Math.floor((Math.max(tl.y, tr.y, bl.y, br.y) - y) / sy) - j0 + 1
    bound(Number.isSafeInteger(i0) && Number.isSafeInteger(j0) && rows * cols <= 100000)
    painter.scanner.spend(rows * cols * 32)
    for (let j = 0; j < rows; j++)
      for (let i = 0; i < cols; i++) {
        const u = (i + i0) * sx,
          v = (j + j0) * sy
        const a = area.x - Math.round(m[0] * u + m[2] * v),
          b = area.y - Math.round(m[1] * u + m[3] * v)
        let box = painter.scanner.bounds(bounds, { ...area, x: a, y: b })
        if (box && cell.extent) box = painter.scanner.bounds(cell.extent, box)
        if (!box) continue
        const src = painter.layer(cell, box, space)
        painter.scanner.scan(bounds, box, painter.mask)
        for (let yy = 0, k = 0; yy < box.height; yy++)
          for (let xx = 0; xx < box.width; xx++, k++) {
            src.alpha[k] = Math.round((Number(src.alpha[k]) * Number(painter.mask[k])) / 255)
            copy(src, k, dst, (yy + box.y - b) * area.width + xx + box.x - a)
          }
      }
  }
  return layer
}
