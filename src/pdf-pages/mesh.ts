import type { File } from '../readers/pdf/file.ts'
import type { Matrix } from '../readers/pdf/pages.ts'
import { bad, bound, integer, type Stream } from '../readers/pdf/syntax.ts'
import type { Paint } from './layers.ts'
import { patch } from './patch.ts'
import type { Room } from './path.ts'
import { pixel } from './shade.ts'

// ISO 32000-1, 8.7.4. Read bit fields without signed shifts on 32-bit coordinates.
// Keep shared vertices once. The indices describe triangles or entire patches.
export async function mesh(
  file: File,
  obj: Stream,
  m: Matrix,
  type: number,
  values: Float64Array,
  color: () => number,
  room: Room,
): Promise<Paint> {
  const d = obj.dict
  const xy = integer(file.get(d.get('BitsPerCoordinate')))
  const bits = integer(file.get(d.get('BitsPerComponent')))
  const flags = type === 5 ? 0 : integer(file.get(d.get('BitsPerFlag')))
  if (
    ![1, 2, 4, 8, 12, 16, 24, 32].includes(xy) ||
    ![1, 2, 4, 8, 12, 16].includes(bits) ||
    (type !== 5 && ![2, 4, 8].includes(flags))
  )
    bad()
  const channels = values.length
  const ranges = file.nums(d.get('Decode'), 4 + channels * 2)
  const data = await file.data(obj, false, undefined, Math.min(room.left, 8 << 20))
  let pos = 0
  const end = data.length * 8
  function read(n: number) {
    if (pos + n > end) bad()
    let v = 0
    while (n) {
      const take = Math.min(n, 8 - (pos & 7))
      v = v * 2 ** take + ((Number(data[pos >>> 3]) >>> (8 - (pos & 7) - take)) & ((1 << take) - 1))
      n -= take
      pos += take
    }
    return v
  }
  function sample(c: number, n: number) {
    const low = Number(ranges[2 * c])
    return low + (read(n) / (2 ** n - 1)) * (Number(ranges[2 * c + 1]) - low)
  }
  const stride = 2 + channels
  const patches = type >= 6
  const points = type === 6 ? 12 : 16
  const row = type === 5 ? integer(file.get(d.get('VerticesPerRow')), 2) : 0
  const record = patches ? points * 2 + 4 * channels : stride
  const minBits = patches
    ? flags + 2 * (points - 4) * xy + 2 * channels * bits
    : flags + 2 * xy + channels * bits
  const count = Math.floor(end / (8 * Math.ceil(minBits / 8)))
  const size = count * record
  bound(count > 0 && count <= 500000)
  room.take(size * 8 + data.length + (patches ? stride * 65 * 16 : 0))
  const v = new Float64Array(size)
  function point(i: number) {
    const x = sample(0, xy),
      y = sample(1, xy)
    const u = m[0] * x + m[2] * y + m[4],
      w = m[1] * x + m[3] * y + m[5]
    bound(Math.abs(u) <= 1e10 && Math.abs(w) <= 1e10)
    v[i] = u
    v[i + 1] = w
  }
  function ink(i: number) {
    for (let j = 0; j < channels; j++) v[i + j] = sample(2 + j, bits)
  }
  const indices = new Uint32Array(type === 4 ? count * 3 : 0)
  room.take(indices.byteLength)
  let n = 0,
    t = 0,
    left = 0
  while (pos < end) {
    room.spend(record)
    const flag = read(flags)
    if (n >= count) bad()
    const i = n++ * record
    if (patches) {
      if (flag > 3 || (flag && !i)) bad()
      const base = i + points * 2
      if (flag) {
        for (let j = 0; j < 8; j++) v[i + j] = Number(v[i - record + ((flag * 6 + j) % 24)])
        for (let j = 0; j < 2 * channels; j++)
          v[base + j] = Number(v[base - record + ((flag * channels + j) % (4 * channels))])
      }
      for (let j = flag ? 4 : 0; j < points; j++) point(i + 2 * j)
      for (let j = flag ? 2 : 0; j < 4; j++) ink(base + j * channels)
    } else {
      point(i)
      ink(i + 2)
      if (type === 4) {
        if (left) left--
        else if (!flag) left = 2
        else {
          if (t < 3 || flag > 2) bad()
          indices[t] = Number(indices[t - (flag === 1 ? 2 : 3)])
          indices[t + 1] = Number(indices[t - 1])
          t += 2
        }
        indices[t++] = i
      }
    }
    pos = Math.ceil(pos / 8) * 8
  }
  if (left || (row && (n % row || n < 2 * row))) bad()
  return (painter, dst) => {
    const { x, y, width, height } = dst.area
    const { scanner } = painter
    scanner.spend(n * record)
    function triangle(data: Float64Array, a: number, b: number, c: number) {
      const ax = Number(data[a]),
        ay = Number(data[a + 1]),
        bx = Number(data[b]),
        by = Number(data[b + 1]),
        cx = Number(data[c]),
        cy = Number(data[c + 1])
      const l = Math.max(x, Math.floor(Math.min(ax, bx, cx))),
        r = Math.min(x + width, Math.ceil(Math.max(ax, bx, cx)))
      const top = Math.max(y, Math.floor(Math.min(ay, by, cy))),
        bottom = Math.min(y + height, Math.ceil(Math.max(ay, by, cy)))
      const det = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax)
      if (!det || r <= l || bottom <= top) return
      scanner.spend((bottom - top) * (r - l) * channels)
      for (let j = top; j < bottom; j++)
        for (let i = l; i < r; i++) {
          const dx = i + 0.5 - ax,
            dy = j + 0.5 - ay
          const u = (dx * (cy - ay) - dy * (cx - ax)) / det,
            v = (dy * (bx - ax) - dx * (by - ay)) / det,
            w = 1 - u - v
          if (Math.min(u, v, w) < -1e-9) continue
          for (let k = 0; k < channels; k++)
            values[k] =
              w * Number(data[a + 2 + k]) +
              u * Number(data[b + 2 + k]) +
              v * Number(data[c + 2 + k])
          pixel(dst, (j - y) * width + i - x, color())
        }
    }
    if (patches) {
      const rows = new Float64Array(stride * 65 * 2)
      for (let i = 0; i < n * record; i += record)
        patch(v, i, points, rows, stride, triangle, dst.area, scanner)
    } else if (row) {
      for (let i = row + 1; i < n; i++) {
        if (i % row === 0) continue
        const a = (i - row - 1) * stride,
          b = a + stride,
          c = (i - 1) * stride
        triangle(v, a, b, c)
        triangle(v, c, b, i * stride)
      }
    } else
      for (let j = 0; j < t; j += 3)
        triangle(v, Number(indices[j]), Number(indices[j + 1]), Number(indices[j + 2]))
  }
}
