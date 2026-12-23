import { blur, type Gray, reduce } from './features.ts'
import type { Matrix } from './fit.ts'
import { rescale } from './verify.ts'

// Blocks of 16 by 16 pixels, and the margin that a block needs to move by up to three pixels.
const side = 16
const margin = 5
const reach = 3

export interface Shift {
  /** Blocks with enough detail to measure. */
  blocks: number
  /**
   * Median distance in compared pixels between the place of a block and a smooth map, less what
   * other exposures and scans of one page cause.
   */
  moved: number
}

/** The whole under each pixel of the part, or -1 outside. */
function under({ width, height }: Gray, w: Gray, m: Matrix) {
  const { a, b, c, d, tx, ty, g = 0, h = 0 } = m
  const { data, width: pitch } = w
  const right = pitch - 1,
    bottom = w.height - 1
  const out = new Float32Array(width * height).fill(-1)
  for (let j = 0, k = 0; j < height; j++) {
    const y = j + 0.5
    for (let i = 0; i < width; i++, k++) {
      const x = i + 0.5,
        z = 1 + g * x + h * y,
        u = (a * x + b * y + tx) / z - 0.5,
        v = (c * x + d * y + ty) / z - 0.5
      if (!(u >= 0 && v >= 0 && u < right && v < bottom)) continue
      const column = Math.floor(u),
        line = Math.floor(v),
        s = u - column,
        t = v - line,
        at = line * pitch + column
      out[k] =
        (Number(data[at]) * (1 - s) + Number(data[at + 1]) * s) * (1 - t) +
        (Number(data[at + pitch]) * (1 - s) + Number(data[at + pitch + 1]) * s) * t
    }
  }
  return out
}

function covered(r: Float32Array, width: number, left: number, top: number) {
  const size = side + 2 * margin
  if (left < 0 || top < 0 || left + size > width || (top + size) * width > r.length) return false
  for (let i = 0; i < size; i++) {
    const row = (top + i) * width + left,
      column = top * width + left + i
    if (
      Number(r[row]) < 0 ||
      Number(r[row + size - 1]) < 0 ||
      Number(r[column]) < 0 ||
      Number(r[column + (size - 1) * width]) < 0
    )
      return false
  }
  return true
}

// Values of one block: its center, its move, the variance of the move, and the correlation. The
// correlation is 0 for a block that was not measured.
const fields = 7

// Go from the middle to both ends: 0, 1, -1, 2, -2 and so on.
const outward = (i: number) => (i % 2 ? (i + 1) / 2 : -i / 2)

// Move each block until its brightness fits best. A gain and an offset allow for another exposure.
// A block starts where the one before it ended, so a bent page can move the edges by many pixels.
function moves(p: Gray, r: Float32Array, rows: number, columns: number) {
  const { width } = p
  const data = blur(p)
  const n = side * side
  const out = new Float64Array(rows * columns * fields)
  for (let i = 0; i < rows; i++)
    for (let j = 0; j < columns; j++) {
      const down = outward(i),
        across = outward(j)
      const cell = (((rows - 1) >> 1) + down) * columns + ((columns - 1) >> 1) + across
      const top = margin + side * Math.floor(cell / columns),
        left = margin + side * (cell % columns)
      let from = across ? cell - Math.sign(across) : cell
      if (!out[from * fields + 6]) from = cell - Math.sign(down) * columns
      const startX = Math.round(Number(out[from * fields + 2])),
        startY = Math.round(Number(out[from * fields + 3]))
      if (!covered(r, width, left + startX - margin, top + startY - margin)) continue
      let sum = 0,
        squares = 0,
        gx = 0,
        gy = 0,
        xx = 0,
        yy = 0,
        xy = 0,
        px = 0,
        py = 0
      for (let y = top; y < top + side; y++)
        for (let k = y * width + left, end = k + side; k < end; k++) {
          const v = Number(data[k]),
            dx = (Number(data[k + 1]) - Number(data[k - 1])) / 2,
            dy = (Number(data[k + width]) - Number(data[k - width])) / 2
          sum += v
          squares += v * v
          gx += dx
          gy += dy
          xx += dx * dx
          yy += dy * dy
          xy += dx * dy
          px += dx * v
          py += dy * v
        }
      xx -= (gx * gx) / n
      yy -= (gy * gy) / n
      xy -= (gx * gy) / n
      px -= (gx * sum) / n
      py -= (gy * sum) / n
      const energy = squares - (sum * sum) / n
      const weakest = (xx + yy) / 2 - Math.sqrt(((xx - yy) / 2) ** 2 + xy * xy)
      // A flat block has no place. A straight edge can slide along itself.
      if (energy < 18 * n || weakest < 0.3 * n) continue
      const det = xx * yy - xy * xy
      let dx = startX,
        dy = startY,
        best = 0,
        bestX = 0,
        bestY = 0,
        noise = 0
      for (let pass = 0; pass < 6; pass++) {
        const column = Math.floor(dx),
          line = Math.floor(dy),
          s = dx - column,
          t = dy - line
        const w00 = (1 - s) * (1 - t),
          w10 = s * (1 - t),
          w01 = (1 - s) * t,
          w11 = s * t
        let other = 0,
          otherSquares = 0,
          both = 0,
          ex = 0,
          ey = 0
        for (let y = top; y < top + side; y++)
          for (let k = y * width + left, end = k + side; k < end; k++) {
            const at = k + line * width + column
            const q =
              Number(r[at]) * w00 +
              Number(r[at + 1]) * w10 +
              Number(r[at + width]) * w01 +
              Number(r[at + width + 1]) * w11
            const v = Number(data[k])
            other += q
            otherSquares += q * q
            both += q * v
            ex += (Number(data[k + 1]) - Number(data[k - 1])) * q
            ey += (Number(data[k + width]) - Number(data[k - width])) * q
          }
        const energy2 = otherSquares - (other * other) / n,
          joint = both - (sum * other) / n
        const likeness = joint / Math.sqrt(energy * energy2)
        if (!(joint > 0)) break
        if (likeness > best) {
          best = likeness
          bestX = dx
          bestY = dy
          noise = energy * (1 - likeness * likeness)
        }
        const gain = joint / energy
        // What the other picture lacks along the two slopes of this one.
        const u = px * gain - (ex / 2 - (gx * other) / n),
          v = py * gain - (ey / 2 - (gy * other) / n)
        const mx = (yy * u - xy * v) / det / gain,
          my = (xx * v - xy * u) / det / gain
        dx += Math.max(-1, Math.min(1, mx))
        dy += Math.max(-1, Math.min(1, my))
        if (Math.abs(dx - startX) > reach || Math.abs(dy - startY) > reach) break
        if (Math.abs(mx) < 0.01 && Math.abs(my) < 0.01) break
      }
      const sx = (noise / n) * (yy / det),
        sy = (noise / n) * (xx / det)
      if (best < 0.9 || sx > 0.09 || sy > 0.09) continue
      const at = cell * fields
      out[at] = left + side / 2
      out[at + 1] = top + side / 2
      out[at + 2] = bestX
      out[at + 3] = bestY
      out[at + 4] = sx
      out[at + 5] = sy
      out[at + 6] = best
    }
  return out
}

// Fit a cubic, or less with few blocks, to the moves. It follows a lens, a bent page and a small
// error of the position. Blocks far from it count less. Returns the distances from it.
function distances(list: Float64Array, count: number, width: number, height: number) {
  const terms = count >= 40 ? 10 : count >= 20 ? 6 : count >= 8 ? 3 : 1
  const stride = terms + 1
  const powers = new Float64Array(count * terms),
    system = new Float64Array(terms * stride),
    left = new Float64Array(count),
    weight = new Float64Array(count),
    out = new Float64Array(count)
  for (let i = 0; i < count; i++) {
    const x = (2 * Number(list[i * fields])) / width - 1,
      y = (2 * Number(list[i * fields + 1])) / height - 1
    const row = [1, x, y, x * x, x * y, y * y, x * x * x, x * x * y, x * y * y, y * y * y]
    for (let k = 0; k < terms; k++) powers[i * terms + k] = Number(row[k])
  }
  for (const axis of [2, 3]) {
    const spread = (i: number) => Number(list[i * fields + axis + 2]) + 0.0025
    for (let i = 0; i < count; i++) weight[i] = 1 / spread(i)
    for (let pass = 0; pass < 6; pass++) {
      system.fill(0)
      for (let i = 0; i < count; i++)
        for (let r = 0; r < terms; r++) {
          const v = Number(weight[i]) * Number(powers[i * terms + r])
          for (let c = 0; c < terms; c++)
            system[r * stride + c] =
              Number(system[r * stride + c]) + v * Number(powers[i * terms + c])
          system[r * stride + terms] =
            Number(system[r * stride + terms]) + v * Number(list[i * fields + axis])
        }
      // The matrix is symmetric and positive. Elimination needs no exchange of rows.
      for (let r = 0; r < terms; r++) {
        const pivot = Number(system[r * stride + r]) * (1 + 1e-6) || 1
        for (let c = r; c <= terms; c++)
          system[r * stride + c] = Number(system[r * stride + c]) / pivot
        for (let q = 0; q < terms; q++) {
          if (q === r) continue
          const f = Number(system[q * stride + r])
          for (let c = r; c <= terms; c++)
            system[q * stride + c] =
              Number(system[q * stride + c]) - f * Number(system[r * stride + c])
        }
      }
      for (let i = 0; i < count; i++) {
        let v = Number(list[i * fields + axis])
        for (let k = 0; k < terms; k++)
          v -= Number(powers[i * terms + k]) * Number(system[k * stride + terms])
        left[i] = v
      }
      const scaled = left.map((v, i) => Math.abs(v) / Math.sqrt(spread(i))).sort()
      const usual = 2.5 * Math.max(1, Number(scaled[count >> 1]))
      for (let i = 0; i < count; i++)
        weight[i] =
          1 / spread(i) / Math.max(1, Math.abs(Number(left[i])) / Math.sqrt(spread(i)) / usual)
    }
    for (let i = 0; i < count; i++) out[i] = Number(out[i]) + Number(left[i]) ** 2
  }
  return out.map((v) => Math.sqrt(v)).sort()
}

// Keep the blocks that were measured together with two of their four neighbors.
function supported(all: Float64Array, columns: number) {
  const list = new Float64Array(all.length)
  let count = 0
  for (let at = 0; at < all.length; at += fields) {
    if (!all[at + 6]) continue
    const column = (at / fields) % columns
    const near =
      Number(column > 0 && !!all[at - fields + 6]) +
      Number(column < columns - 1 && !!all[at + fields + 6]) +
      Number(!!all[at - columns * fields + 6]) +
      Number(!!all[at + columns * fields + 6])
    if (near >= 2) list.set(all.subarray(at, at + fields), count++ * fields)
  }
  return { list, count }
}

/**
 * Measures how far small blocks of the part lie from a smooth map to the whole. In a copy they lie
 * on it. In another photo, near and far things move by different amounts.
 */
export function shift(part: Gray, whole: Gray, position: Matrix): Shift {
  const zoom = Math.hypot(position.a, position.c)
  const p = reduce(part, zoom * Math.max(part.width, part.height)),
    w = reduce(whole, Math.max(whole.width, whole.height) / zoom)
  const m = rescale(
    position,
    p.width / part.width,
    p.height / part.height,
    w.width / whole.width,
    w.height / whole.height,
  )
  const { width, height } = p
  const rows = Math.max(0, Math.floor((height - 2 * margin) / side)),
    columns = Math.max(0, Math.floor((width - 2 * margin) / side))
  const blurred = { ...w, data: blur(w) }
  const measured = moves(p, under(p, blurred, m), rows, columns)
  const { list, count: blocks } = supported(measured, columns)
  if (blocks < 4) return { blocks, moved: 0 }
  const likeness = Float64Array.from({ length: blocks }, (_, i) =>
    Number(list[i * fields + 6]),
  ).sort()
  // Two scans of a page agree less in each block than two sizes of a file. That noise moves the
  // blocks too. The numbers come from pairs of real and made photos and from copies of them.
  const noise = 6 * Math.max(0, 0.98 - Number(likeness[blocks >> 1]))
  return { blocks, moved: Number(distances(list, blocks, width, height)[blocks >> 1]) - noise }
}

/**
 * Whether a view that is `gain` times larger can change the answer. The moves grow with the view,
 * so a small one matters more when there is much to gain.
 */
export const unsettled = (seen: Shift, gain: number) =>
  gain > 1.25 && (seen.blocks < 20 || seen.moved > Math.max(0.06, 0.2 / gain))

/**
 * What the moves say about a pair with this share of equal blocks. With `little`, there are too few
 * blocks. If only a region matches, some blocks fit by chance, so that needs stronger proof.
 */
export function judge(
  { blocks, moved }: Shift,
  same: number,
  whole = true,
): 'copy' | 'little' | 'doubtful' | 'apart' {
  // A copy that was turned without smoothing moves by up to 0.4 pixels, but its blocks still agree.
  const limit = same > 0.9 ? 0.4 : whole ? 0.32 : 0.35
  if (blocks >= (whole ? 9 : 20) && moved > limit) return 'apart'
  if (blocks < 12) return 'little'
  return moved > 0.15 ? 'doubtful' : 'copy'
}
