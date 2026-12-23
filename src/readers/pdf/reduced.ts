import { throwIfAborted } from '../../abort.ts'
import { Turns } from '../../turns.ts'
import { paint, rgb } from './colors.ts'
import type { File } from './file.ts'
import { bounds, type Figure, info, type Page, pageSize } from './pages.ts'
import { compose, compressedRgb, decode, packedBits, plain, type Scale } from './pixels.ts'
import { placeRgb, rgbRow } from './place.ts'
import type { openRows } from './rows.ts'
import { decodedScale, faxView, inkView, ones } from './search.ts'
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

/** Means of a layer with one bit a sample, from the number of set bits in each cell. */
function bitMeans(data: Uint8Array, stride: number, colors: Uint8Array, u: Cells, v: Cells): Row {
  const before = new Uint32Array(stride + 1)
  const n = u.from.length
  const counts = new Uint32Array(n)
  // A cropped fax usually has four or eight bits per cell. Each run
  // fits in two adjacent bytes even when the crop starts within a byte.
  const narrow = u.to.every((end, i) => end - Number(u.from[i]) <= 8)
  const shifts = new Uint8Array(n)
  const masks = new Uint8Array(n)
  if (narrow)
    for (let k = 0; k < n; k++) {
      const a = Number(u.from[k]),
        size = Number(u.to[k]) - a
      shifts[k] = 16 - (a & 7) - size
      masks[k] = (1 << size) - 1
    }
  return (row, out) => {
    counts.fill(0)
    const first = Number(v.from[row]),
      stop = Number(v.to[row])
    for (let y = first; y < stop; y++) {
      const at = y * stride
      if (narrow) {
        for (let k = 0; k < n; k++) {
          const i = at + (Number(u.from[k]) >> 3)
          const pair = (Number(data[i]) << 8) | (data[i + 1] ?? 0)
          const bits = (pair >> Number(shifts[k])) & Number(masks[k])
          counts[k] = Number(counts[k]) + Number(ones[bits])
        }
        continue
      }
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
export async function shrink(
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
  workingBytes: number,
  signal?: AbortSignal,
) {
  try {
    const across = Math.ceil(width / scale)
    bound(across * Math.ceil(height / scale) * 3 + width * Math.min(height, 32) * 8 <= workingBytes)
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

// Apply the mask at the center of each full-size page pixel, just as in compose.
// Keep one row of paper and the sums for one reduced row. Even at 8 by 8 they fit in 16 bits.
async function inkRows(
  file: File,
  fig: Figure,
  paper: Figure | undefined,
  page: Page,
  scale: Scale,
  maxWorkingBytes: number,
  search: boolean,
) {
  const { width, height } = pageSize(page)
  const across = Math.ceil(width / scale)
  const length = 3 * across * Math.ceil(height / scale)
  const rows = Math.min(32, fig.height, Math.floor((1 << 20) / (3 * fig.width)))
  const maskBytes = Math.ceil(fig.width / 8) * fig.height
  // Paper pixels, two interpolated rows, column positions and fractions.
  const paperBytes = paper ? 3 * paper.width * paper.height + 60 * width : 0
  bound(
    length + maskBytes + paperBytes + 7 * width + 6 * across + 4 * rows * fig.width <=
      Math.min(maxWorkingBytes, 110 << 20),
  )
  const mask = stream(file.get(fig.source.dict.get('Mask'))) ?? bad()
  const cover = { ...fig, ...info(file, mask), source: mask }
  const bits = (await packedBits(file, cover)) ?? bad()
  // For search only, sample the ink color at a smaller wavelet level.
  // Each original mask bit still counts, including repeats on a stretched page.
  const by =
    search && fig.encoding === 'JPXDecode'
      ? await decodedScale(
          file,
          fig,
          Math.max(1, fig.width / scale),
          Math.max(1, fig.height / scale),
        )
      : 1
  if (
    paper &&
    paper.encoding === 'JPXDecode' &&
    by === scale &&
    scale >= 2 &&
    [paper, fig].every(
      ({ matrix: [a, , , e, x, y] }) =>
        a === page.width && e === -page.height && x === 0 && y === page.height,
    ) &&
    Math.abs(width - fig.width) <= 2 &&
    Math.abs(height - fig.height) <= 2
  )
    return inkView(file, fig, paper, page, scale, bits, rows)
  const sx = width / page.width,
    sy = height / page.height
  const background = paper
    ? rgbRow((await decode(file, paper, true)).pixels, paper, sx, sy, 0, width)
    : undefined
  const line = new Uint8Array(3 * width).fill(255)
  const out = new Uint8Array(length)
  const sums = new Uint16Array(3 * across)
  const [a, , , e, tx, ty] = fig.matrix
  const det = a * e
  if (!Number.isFinite(det) || !det) bad()
  const inkWidth = Math.ceil(fig.width / by)
  const shift = Math.log2(by)
  const columns = new Uint32Array(width)
  for (let x = 0; x < width; x++) {
    const u = (((x + 0.5) / sx - tx) * e) / det
    if (!(u >= 0 && u < 1)) bad()
    columns[x] = Math.floor(u * fig.width)
  }
  const { turns } = file.budget
  let top = 0,
    y = 0,
    at = 0
  for await (const pixels of compressedRgb(file, fig, by, undefined, rows)) {
    const end = top + pixels.length / (3 * inkWidth)
    while (y < height) {
      if (turns.due) await turns.next()
      const v = 1 - (((y + 0.5) / sy - ty) * a) / det
      if (!(v >= 0 && v < 1)) bad()
      const source = Math.floor(v * fig.height)
      const ink = source >> shift
      if (ink >= end) break
      const row = (ink - top) * inkWidth * 3
      background?.(y, line, 0)
      for (let x = 0, p = 0; x < width; p += 3) {
        const stop = Math.min(width, x + scale)
        let r = 0,
          g = 0,
          b = 0
        for (; x < stop; x++) {
          const i = Number(columns[x])
          const hidden = Number(bits.data[source * bits.row + (i >> 3)]) & (128 >> (i & 7))
          const data = hidden ? line : pixels
          const pos = hidden ? x * 3 : row + (i >> shift) * 3
          r += Number(data[pos])
          g += Number(data[pos + 1])
          b += Number(data[pos + 2])
        }
        sums[p] = Number(sums[p]) + r
        sums[p + 1] = Number(sums[p + 1]) + g
        sums[p + 2] = Number(sums[p + 2]) + b
      }
      y++
      if (y % scale && y < height) continue
      const lines = y % scale || scale
      for (let x = 0, p = 0; x < width; x += scale) {
        const count = lines * Math.min(scale, width - x)
        for (let k = 0; k < 3; k++) out[at++] = Math.round(Number(sums[p++]) / count)
      }
      sums.fill(0)
    }
    top = end
  }
  if (top !== Math.ceil(fig.height / by) || y !== height) bad()
  return out
}

/** Average each visible square. Full-page JPEG backgrounds can use smaller decoder levels. */
export async function composeReduced(
  file: File,
  page: Page,
  layers: Figure[],
  scale: Scale,
  maxWorkingBytes: number,
  search: boolean,
) {
  const { width, height } = pageSize(page)
  const across = Math.ceil(width / scale),
    down = Math.ceil(height / scale)
  bound(across * down * 3 <= file.workingBytes)
  // Place partial layers and apply masks before averaging. Otherwise a strip
  // can disappear, or a hidden color can show through. Keep the smaller JPEG
  // levels and packed JBIG2 text for scans with full-page layers.
  const maskedLayer = layers.find((f) => f.mask)
  // Some scans have solid rectangles painted over them. Place each
  // rectangle on the smaller grid if it spans at least one cell.
  const rectangles =
    search &&
    !maskedLayer &&
    layers.length > 1 &&
    (layers[0]?.encoding === 'CCITTFaxDecode' || layers[0]?.encoding === 'DCTDecode') &&
    layers.slice(1).every((f) => {
      if (!f.stencil || f.encoding !== 'raw' || f.width !== 1 || f.height !== 1) return false
      const [x, y, r, b] = bounds(f)
      return (r - x) * width >= scale * page.width && (b - y) * height >= scale * page.height
    })
  const placeFirst = layers.some((f, i) => {
    if (rectangles && i > 0) return false
    const [x, y, r, bottom] = bounds(f)
    if (x > 0 || y > 0 || r < page.width || bottom < page.height) return true
    const d = f.source.dict
    if (Array.isArray(file.get(d.get('Mask')))) return true
    if (f.encoding !== 'DCTDecode' && f.encoding !== 'JPXDecode') {
      if (f.mask || (layers.length > 1 && !rectangles)) return true
      if (search && f.bits === 1 && f.encoding === 'CCITTFaxDecode') return false
      return f.width * f.height !== width * height
    }
    if (!maskedLayer) return false
    // Stream a single ink layer over white or one upright background.
    const [a, b, c, e] = f.matrix
    if (layers.length > 2 || maskedLayer !== layers.at(-1) || b || c || a <= 0 || e >= 0)
      return true
    if (!f.mask) return false
    const mask = stream(file.get(d.get('Mask')))
    if (!mask || f.mask !== 'JBIG2Decode' || d.has('SMask') || mask.dict.has('Decode')) return true
    const spec = info(file, mask)
    return !spec.stencil || spec.width !== f.width || spec.height !== f.height
  })
  if (placeFirst) {
    bound((width * height + across * down) * 3 <= file.workingBytes)
    return shrink(await compose(file, page, layers), width, height, scale, file.budget.turns)
  }
  if (maskedLayer)
    return inkRows(
      file,
      maskedLayer,
      layers.length === 2 ? layers[0] : undefined,
      page,
      scale,
      maxWorkingBytes,
      search,
    )
  const first = layers[0]
  if (
    search &&
    scale > 1 &&
    layers.length === 1 &&
    first?.encoding === 'CCITTFaxDecode' &&
    plain(page, first)
  )
    return faxView(file, first, scale)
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
      work += wide * high
      bound(work <= 120000000)
      const { u, v } = cellsOf(w / by, h / by)
      const bits = await packedBits(file, layer)
      if (bits) {
        const colors = rgb(Uint8Array.of(64), 2, 1, 1, bits.space, bits.decode)
        return bitMeans(bits.data, bits.row, colors, u, v)
      }
      bound(out.length + 4 * wide * high <= file.workingBytes)
      return colorMeans((await decode(file, layer, true, by)).pixels, wide, u, v)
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
