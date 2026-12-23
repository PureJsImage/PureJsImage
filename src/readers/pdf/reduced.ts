import { throwIfAborted } from '../../abort.ts'
import { Turns } from '../../turns.ts'
import { paint, rgb, spaceOf } from './colors.ts'
import type { File } from './file.ts'
import { bounds, type Figure, info, type Page, pageSize } from './pages.ts'
import { compose, compressedRgb, decode, packedBits, type Scale } from './pixels.ts'
import { placeRgb } from './place.ts'
import type { openRows } from './rows.ts'
import { bad, bound, stream } from './syntax.ts'

/** The samples `from` up to `to` along one side of a layer, for each pixel of the smaller page. */
interface Cells {
  from: Uint32Array
  to: Uint32Array
}

/** `at` takes an edge between two pixels of the smaller page to its place in the layer, 0 to 1. */
function cells(samples: number, start: number, end: number, at: (edge: number) => number): Cells {
  const from = new Uint32Array(end - start),
    to = new Uint32Array(end - start)
  const inside = (value: number) => Math.min(1, Math.max(0, value)) * samples
  const last = Math.ceil(samples)
  for (let i = start; i < end; i++) {
    const p = inside(at(i)),
      q = inside(at(i + 1))
    let first = Math.round(Math.min(p, q)),
      stop = Math.round(Math.max(p, q))
    // A layer with larger samples than the page.
    if (stop <= first) {
      first = Math.min(last - 1, Math.floor((p + q) / 2))
      stop = first + 1
    }
    from[i - start] = first
    to[i - start] = stop
  }
  return { from, to }
}

/** Writes the mean color of each cell in one row of cells. */
type Row = (row: number, out: Float64Array) => void

const ones = Uint8Array.from({ length: 256 }, (_, byte) => {
  let count = 0
  for (let rest = byte; rest; rest >>= 1) count += rest & 1
  return count
})

/** Means of a layer with one bit a sample, from the number of set bits in each cell. */
function bitMeans(data: Uint8Array, stride: number, colors: Uint8Array, u: Cells, v: Cells): Row {
  const before = new Uint32Array(stride + 1)
  const n = u.from.length
  const counts = new Uint32Array(n)
  return (row, out) => {
    counts.fill(0)
    const first = Number(v.from[row]),
      stop = Number(v.to[row])
    for (let y = first; y < stop; y++) {
      const at = y * stride
      let sum = 0
      for (let i = 0; i < stride; i++) {
        before[i] = sum
        sum += Number(ones[Number(data[at + i])])
      }
      before[stride] = sum
      for (let k = 0; k < n; k++) {
        const a = Number(u.from[k]),
          b = Number(u.to[k])
        const left = Number(before[a >> 3]) + (a & 7 ? part(data, at + (a >> 3), a & 7) : 0),
          right = Number(before[b >> 3]) + (b & 7 ? part(data, at + (b >> 3), b & 7) : 0)
        counts[k] = Number(counts[k]) + right - left
      }
    }
    for (let k = 0, p = 0; k < n; k++) {
      const share = Number(counts[k]) / ((stop - first) * (Number(u.to[k]) - Number(u.from[k])))
      for (let c = 0; c < 3; c++, p++)
        out[p] = Number(colors[c]) + share * (Number(colors[3 + c]) - Number(colors[c]))
    }
  }
}
/** The set bits among the first ones of a byte. */
const part = (data: Uint8Array, at: number, bits: number) =>
  Number(ones[Number(data[at]) >> (8 - bits)])

function colorMeans(pixels: Uint8Array, width: number, u: Cells, v: Cells): Row {
  const n = u.from.length
  return (row, out) => {
    out.fill(0)
    const first = Number(v.from[row]),
      stop = Number(v.to[row])
    for (let y = first; y < stop; y++)
      for (let k = 0, p = 0; k < n; k++, p += 3) {
        const end = (y * width + Number(u.to[k])) * 3
        let r = 0,
          g = 0,
          b = 0
        for (let i = (y * width + Number(u.from[k])) * 3; i < end; i += 3) {
          r += Number(pixels[i])
          g += Number(pixels[i + 1])
          b += Number(pixels[i + 2])
        }
        out[p] = Number(out[p]) + r
        out[p + 1] = Number(out[p + 1]) + g
        out[p + 2] = Number(out[p + 2]) + b
      }
    for (let k = 0, p = 0; k < n; k++) {
      const count = (stop - first) * (Number(u.to[k]) - Number(u.from[k]))
      for (let c = 0; c < 3; c++, p++) out[p] = Number(out[p]) / count
    }
  }
}

/** The mean of each square of pixels. The squares at the right and the bottom can be cut. */
async function shrink(
  pixels: Uint8Array,
  width: number,
  height: number,
  scale: Scale,
  turns: Turns,
) {
  const across = Math.ceil(width / scale),
    down = Math.ceil(height / scale)
  const edge = (length: number) => (at: number) => (at * scale) / length
  const means = colorMeans(
    pixels,
    width,
    cells(width, 0, across, edge(width)),
    cells(height, 0, down, edge(height)),
  )
  const out = new Uint8Array(across * down * 3),
    row = new Float64Array(across * 3)
  for (let y = 0; y < down; y++) {
    if (turns.due) await turns.next()
    means(y, row)
    for (let i = 0; i < row.length; i++) out[y * row.length + i] = Math.round(Number(row[i]))
  }
  return out
}

/** The mean of each square of a picture that is read by row, without a copy of the whole picture. */
export async function reduceRows(
  rows: Awaited<ReturnType<typeof openRows>>,
  { width, height }: Pick<Figure, 'width' | 'height'>,
  scale: Scale,
  signal?: AbortSignal,
) {
  try {
    bound(width * height <= 24000000)
    const across = Math.ceil(width / scale)
    const out = new Uint8Array(across * Math.ceil(height / scale) * 3)
    const turns = new Turns(signal)
    for (let y = 0; y < height; y += 32) {
      throwIfAborted(signal)
      if (turns.due) await turns.next()
      const count = Math.min(32, height - y)
      const band = await rows.read(0, y, width, count, signal)
      out.set(await shrink(band, width, count, scale, turns), (y / scale) * across * 3)
    }
    return out
  } finally {
    await rows.close()
  }
}

/** The smallest decoded size of a layer that still has a sample for each pixel of the page. */
async function decodedScale(file: File, fig: Figure, across: number, down: number): Promise<Scale> {
  if (fig.encoding !== 'DCTDecode' && fig.encoding !== 'JPXDecode') return 1
  const { kind } = await spaceOf(file, fig.source.dict, fig.resources)
  // The mean of two entries of a palette is another color.
  if (kind === 'palette' || kind === 'tint' || kind === 'cmyk') return 1
  const fits = (by: number) => fig.width >= by * across && fig.height >= by * down
  return fits(8) ? 8 : fits(4) ? 4 : fits(2) ? 2 : 1
}

/**
 * Whether a smaller ink still has its own colors. Scanners fill the hidden part of the ink with
 * similar colors. When they differ, they mix, and the smaller ink changes together with the mask.
 */
function plainInk(ink: Row, cover: Row, n: number, m: number) {
  const colors = new Float64Array(3 * n),
    shares = new Float64Array(3 * n)
  let changes = 0,
    steps = 0
  for (let j = 0; j < m; j++) {
    ink(j, colors)
    cover(j, shares)
    for (let p = 3; p < colors.length; p++) {
      const step = Math.abs(Number(shares[p]) - Number(shares[p - 3]))
      if (step < 64) continue
      steps += step
      changes += Math.abs(Number(colors[p]) - Number(colors[p - 3]))
    }
  }
  // In scans of books and reports they differ by 7 to 42 of 255. With the whole page as ink, by 140.
  return changes <= steps / 4
}

// A smaller JPEG can mix hidden colors into the ink. Then apply the packed
// mask to native rows and accumulate one output row over the reduced paper.
async function inkRows(
  file: File,
  fig: Figure,
  cover: Figure,
  u: Cells,
  v: Cells,
  out: Uint8Array,
) {
  const bits = (await packedBits(file, cover)) ?? bad()
  const n = u.from.length
  const sums = new Float64Array(3 * n)
  const seen = new Uint32Array(n)
  const { turns } = file.budget
  let top = 0,
    j = 0
  const rows = Math.min(32, Math.floor((1 << 20) / (3 * fig.width)))
  for await (const pixels of compressedRgb(file, fig, 1, undefined, rows)) {
    const end = top + pixels.length / (3 * fig.width)
    while (j < v.from.length && Number(v.from[j]) < end) {
      if (turns.due) await turns.next()
      const first = Number(v.from[j]),
        stop = Number(v.to[j])
      for (let y = Math.max(top, first); y < Math.min(stop, end); y++) {
        const row = (y - top) * fig.width * 3
        for (let i = 0, p = 0; i < n; i++, p += 3) {
          for (let x = Number(u.from[i]); x < Number(u.to[i]); x++) {
            if (Number(bits.data[y * bits.row + (x >> 3)]) & (128 >> (x & 7))) continue
            seen[i] = Number(seen[i]) + 1
            for (let k = 0; k < 3; k++)
              sums[p + k] = Number(sums[p + k]) + Number(pixels[row + x * 3 + k])
          }
        }
      }
      if (stop > end) break
      for (let i = 0, p = 0; i < n; i++) {
        const count = (stop - first) * (Number(u.to[i]) - Number(u.from[i]))
        const paper = count - Number(seen[i])
        for (let k = 0; k < 3; k++, p++) {
          const at = j * 3 * n + p
          out[at] = Math.round((Number(sums[p]) + paper * Number(out[at])) / count)
        }
      }
      sums.fill(0)
      seen.fill(0)
      j++
    }
    top = end
  }
  if (top !== fig.height || j !== v.from.length) bad()
}

/** Average each visible square. Full-page JPEG backgrounds can use smaller decoder levels. */
export async function composeReduced(
  file: File,
  page: Page,
  layers: Figure[],
  scale: Scale,
  maxWorkingBytes: number,
) {
  const { width, height } = pageSize(page)
  const across = Math.ceil(width / scale),
    down = Math.ceil(height / scale)
  // Place partial layers and apply masks before averaging. Otherwise a strip
  // can disappear, or a hidden color can show through. Keep the smaller JPEG
  // levels and packed JBIG2 text for scans with full-page layers.
  const placeFirst = layers.some((f) => {
    const [x, y, r, bottom] = bounds(f)
    if (x > 0 || y > 0 || r < page.width || bottom < page.height) return true
    const d = f.source.dict
    if (Array.isArray(file.get(d.get('Mask')))) return true
    if (f.encoding !== 'DCTDecode' && f.encoding !== 'JPXDecode')
      return layers.length > 1 || f.mask || f.width * f.height !== width * height
    if (!f.mask) return false
    const [a, b, c, e] = f.matrix
    if (b || c || a <= 0 || e >= 0) return true
    const mask = stream(file.get(d.get('Mask')))
    if (!mask || f.mask !== 'JBIG2Decode' || d.has('SMask') || mask.dict.has('Decode')) return true
    const spec = info(file, mask)
    return !spec.stencil || spec.width !== f.width || spec.height !== f.height
  })
  if (placeFirst) {
    bound((width * height + across * down) * 3 <= maxWorkingBytes)
    return shrink(await compose(file, page, layers), width, height, scale, file.budget.turns)
  }
  const out = new Uint8Array(across * down * 3).fill(255)
  const sx = width / page.width,
    sy = height / page.height
  // Layers that meet inside a pixel share out its row or column.
  const edge = (at: number, full: number, reduced: number) =>
    at >= full ? reduced : Math.round(at / scale)
  const { turns } = file.budget
  let work = 0
  for (const fig of layers) {
    if (turns.due) await turns.next()
    const [left, top, right, bottom] = bounds(fig)
    const x0 = edge(Math.round(left * sx), width, across),
      x1 = edge(Math.round(right * sx), width, across),
      y0 = edge(Math.round(top * sy), height, down),
      y1 = edge(Math.round(bottom * sy), height, down)
    if (x0 >= x1 || y0 >= y1) continue
    const [a, b, c, e, tx, ty] = fig.matrix
    // The layers of a scan are turned by a multiple of 90 degrees.
    const upright = !b && !c
    const n = upright ? x1 - x0 : y1 - y0,
      m = upright ? y1 - y0 : x1 - x0
    const alongX = (at: number) => (Math.min(width, at * scale) / sx - tx) / (upright ? a : c),
      alongY = (at: number) => (Math.min(height, at * scale) / sy - ty) / (upright ? e : b)
    // The rows of a layer go down, and the unit square of a PDF goes up.
    function cellsOf(w: number, h: number) {
      return upright
        ? { u: cells(w, x0, x1, alongX), v: cells(h, y0, y1, (at) => 1 - alongY(at)) }
        : { u: cells(w, y0, y1, alongY), v: cells(h, x0, x1, (at) => 1 - alongX(at)) }
    }
    async function means(layer: Figure, by: Scale): Promise<Row> {
      const { width: w, height: h } = layer
      const wide = Math.ceil(w / by),
        high = Math.ceil(h / by)
      work += w * h
      bound(work <= 120000000)
      const { u, v } = cellsOf(w / by, h / by)
      const bits = await packedBits(file, layer)
      if (bits) {
        const colors = rgb(Uint8Array.of(64), 2, 1, 1, bits.space, bits.decode)
        return bitMeans(bits.data, bits.row, colors, u, v)
      }
      bound(out.length + 4 * wide * high <= 110 << 20)
      return colorMeans((await decode(file, layer, true, by)).pixels, wide, u, v)
    }
    const { dict: d } = fig.source
    const mask = stream(file.get(d.get('Mask')))
    if (mask) {
      work += fig.width * fig.height * 2
      bound(
        work <= 120000000 && out.length + Math.ceil(fig.width / 8) * fig.height <= maxWorkingBytes,
      )
      const cover = { ...fig, ...info(file, mask), source: mask }
      const by = await decodedScale(file, fig, n, m)
      const { length } = await file.data(fig.source, true)
      // Detail finer than a pixel of the smaller ink cannot be seen there, but it takes bytes.
      if (by > 1 && length * 80 < fig.width * fig.height) {
        const ink = await means(fig, by),
          hidden = await means(cover, 1)
        if (plainInk(ink, hidden, n, m)) {
          const row = new Float64Array(3 * n),
            shares = new Float64Array(3 * n)
          for (let j = 0, p = 0; j < m; j++) {
            if (turns.due) await turns.next()
            ink(j, row)
            hidden(j, shares)
            for (let i = 0; i < row.length; i++, p++) {
              const share = Number(shares[i]) / 255
              out[p] = Math.round((1 - share) * Number(row[i]) + share * Number(out[p]))
            }
          }
          continue
        }
      }
      const { u, v } = cellsOf(fig.width, fig.height)
      await inkRows(file, fig, cover, u, v, out)
      continue
    }
    if (!fig.stencil && upright && a > 0 && e < 0 && fig.width < n) {
      // Interpolate a layer with fewer samples than the page, as at full size.
      const { pixels } = await decode(file, fig, true)
      placeRgb(out, across, pixels, fig, sx / scale, sy / scale, x0, y0, x1, y1)
      continue
    }
    const color = await means(fig, await decodedScale(file, fig, n, m))
    const ink = fig.stencil ? paint(fig.color) : 0
    const row = new Float64Array(3 * n)
    for (let j = 0; j < m; j++) {
      if (turns.due) await turns.next()
      color(j, row)
      for (let i = 0; i < n; i++) {
        const p = 3 * (upright ? (y0 + j) * across + x0 + i : (y0 + i) * across + x0 + j)
        const share = fig.stencil ? 1 - Number(row[3 * i]) / 255 : 1
        for (let k = 0; k < 3; k++) {
          const value = fig.stencil ? (ink >>> (16 - 8 * k)) & 255 : Number(row[3 * i + k])
          out[p + k] = Math.round(share * value + (1 - share) * Number(out[p + k]))
        }
      }
    }
  }
  return out
}
