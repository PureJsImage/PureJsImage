export interface Samples {
  width: number
  height: number
  pixels: Uint8Array
  alpha: Uint8Array | undefined
}
/** Cells of equal size along one side of a picture. `start` and `step` count samples. */
export interface Grid {
  count: number
  start: number
  step: number
  /** Cells before the first one that is made. The others are made only if they are needed. */
  skip?: number
}
/**
 * The samples of each cell. `head` is the part of the first sample that lies in the cell and
 * `tail` that of the last. A cell within one sample has no tail. `size` is the sum of all parts.
 */
interface Cells {
  first: Int32Array
  last: Int32Array
  head: Float64Array
  tail: Float64Array
  size: Float64Array
}

/** Cells can begin before the first sample or end after the last. That part does not count. */
function cells({ count, start, step, skip = 0 }: Grid, size: number): Cells {
  const first = new Int32Array(count),
    last = new Int32Array(count),
    head = new Float64Array(count),
    tail = new Float64Array(count),
    sizes = new Float64Array(count)
  const edge = (i: number) => {
    const at = Math.min(size, Math.max(0, start + (skip + i) * step)),
      whole = Math.round(at)
    return Math.abs(at - whole) < 1e-6 ? Math.min(size, whole) : at
  }
  const end = Math.ceil(size) - 1
  for (let i = 0; i < count; i++) {
    const a = edge(i),
      b = edge(i + 1)
    const from = Math.min(end, Math.floor(a)),
      to = Math.max(from, Math.ceil(b) - 1)
    // Nothing of a cell outside of the picture is left. It repeats the nearest sample.
    const inside = b > a ? b - a : 1
    first[i] = from
    last[i] = to
    head[i] = to > from ? from + 1 - a : inside
    tail[i] = to > from ? b - to : 0
    sizes[i] = inside
  }
  return { first, last, head, tail, size: sizes }
}

/** Add one row of samples to the sums of its cells, for 1 or 3 channels. */
function sumRow(data: Uint8Array, at: number, channels: number, c: Cells, line: Float64Array) {
  const { first, last, head, tail } = c
  const n = first.length
  if (channels === 1) {
    for (let i = 0; i < n; i++) {
      const from = at + Number(first[i]),
        to = at + Number(last[i])
      let sum = 0
      for (let k = from + 1; k < to; k++) sum += Number(data[k])
      line[i] =
        Number(line[i]) +
        sum +
        Number(head[i]) * Number(data[from]) +
        Number(tail[i]) * Number(data[to])
    }
    return
  }
  for (let i = 0, p = 0; i < n; i++, p += 3) {
    const from = at + 3 * Number(first[i]),
      to = at + 3 * Number(last[i])
    const h = Number(head[i]),
      t = Number(tail[i])
    let r = 0,
      g = 0,
      b = 0
    for (let k = from + 3; k < to; k += 3) {
      r += Number(data[k])
      g += Number(data[k + 1])
      b += Number(data[k + 2])
    }
    line[p] = Number(line[p]) + r + h * Number(data[from]) + t * Number(data[to])
    line[p + 1] = Number(line[p + 1]) + g + h * Number(data[from + 1]) + t * Number(data[to + 1])
    line[p + 2] = Number(line[p + 2]) + b + h * Number(data[from + 2]) + t * Number(data[to + 2])
  }
}
/** The same with opacity as the weight of the colors. The sum of the weights comes fourth. */
function sumSeen(data: Uint8Array, alpha: Uint8Array, at: number, c: Cells, line: Float64Array) {
  const { first, last, head, tail } = c
  for (let i = 0, p = 0; i < first.length; i++, p += 4) {
    const from = at + Number(first[i]),
      to = at + Number(last[i])
    let r = 0,
      g = 0,
      b = 0,
      sum = 0
    for (let k = from; k <= to; k++) {
      const part = k === from ? Number(head[i]) : k === to ? Number(tail[i]) : 1
      const a = part * Number(alpha[k])
      if (!a) continue
      r += a * Number(data[3 * k])
      g += a * Number(data[3 * k + 1])
      b += a * Number(data[3 * k + 2])
      sum += a
    }
    line[p] = Number(line[p]) + r
    line[p + 1] = Number(line[p + 1]) + g
    line[p + 2] = Number(line[p + 2]) + b
    line[p + 3] = Number(line[p + 3]) + sum
  }
}

/**
 * Makes a picture smaller while its rows arrive from top to bottom. Each cell gets the mean of the
 * samples under it, and a sample on an edge counts for both cells with its part in each. So all of
 * the picture stays in its place. It keeps two rows of sums. The mean is weighted by opacity,
 * which avoids white fringes.
 */
export class Shrinker {
  readonly pixels: Uint8Array
  readonly alpha: Uint8Array | undefined
  private readonly columns: Cells
  private readonly rows: Cells
  private readonly channels: number
  private readonly line: Float64Array
  private readonly sums: Float64Array
  /** The next row of samples and of cells. */
  private y = 0
  private j = 0

  constructor(columns: Grid, rows: Grid, width: number, height: number, channels: 1 | 3 | 4) {
    this.columns = cells(columns, width)
    this.rows = cells(rows, height)
    this.channels = channels
    this.pixels = new Uint8Array(columns.count * rows.count * 3)
    this.alpha = channels === 4 ? new Uint8Array(columns.count * rows.count) : undefined
    this.line = new Float64Array(channels * columns.count)
    this.sums = new Float64Array(channels * columns.count)
  }
  /** Add the next `count` rows. Colors with opacity come as RGB. */
  add(data: Uint8Array, count: number, stride: number, alpha?: Uint8Array) {
    const line = this.line,
      sums = this.sums
    const { first, last, head, tail } = this.rows
    for (let r = 0; r < count; r++, this.y++) {
      const { y } = this
      if (this.j === first.length || y < Number(first[this.j])) continue
      // Only a row on the edge of a cell needs sums of its own.
      const inside = y > Number(first[this.j]) && y < Number(last[this.j])
      const to = inside ? sums : line.fill(0)
      if (alpha) sumSeen(data, alpha, r * stride, this.columns, to)
      else sumRow(data, r * stride * this.channels, this.channels, this.columns, to)
      if (inside) continue
      while (this.j < first.length && y >= Number(first[this.j])) {
        const { j } = this
        const end = y === Number(last[j])
        const part = y === Number(first[j]) ? Number(head[j]) : Number(tail[j])
        for (let k = 0; k < sums.length; k++) sums[k] = Number(sums[k]) + part * Number(line[k])
        if (!end) break
        this.finish()
      }
    }
  }
  private finish() {
    const { channels, pixels, alpha } = this
    const sums = this.sums
    const { size } = this.columns
    const down = Number(this.rows.size[this.j])
    for (let i = 0, p = 3 * size.length * this.j, s = 0; i < size.length; i++, p += 3) {
      const count = down * Number(size[i])
      const sum = alpha ? Number(sums[s + 3]) : count
      if (alpha) alpha[p / 3] = Math.round(sum / count)
      const scale = 1 / (sum || 1)
      const step = channels === 1 ? 0 : 1
      // Storing a number in a byte cuts off its fraction.
      pixels[p] = Number(sums[s]) * scale + 0.5
      pixels[p + 1] = Number(sums[s + step]) * scale + 0.5
      pixels[p + 2] = Number(sums[s + 2 * step]) * scale + 0.5
      s += channels
    }
    sums.fill(0)
    this.j++
  }
}

/** A smaller copy of samples in memory. */
export function shrink({ width, height, pixels, alpha }: Samples, columns: Grid, rows: Grid) {
  const small = new Shrinker(columns, rows, width, height, alpha ? 4 : 3)
  small.add(pixels, height, width, alpha)
  return {
    width: columns.count,
    height: rows.count,
    pixels: small.pixels,
    alpha: small.alpha,
  }
}

/** Add the bits that differ from the paper in one row. A bit counts for its cell and the next. */
function sumBits(
  data: Uint8Array,
  start: number,
  end: number,
  paper: number,
  cell: Uint32Array,
  share: Float64Array,
  part: number,
  sums: Float64Array,
) {
  for (let i = start, left = 0; i < end; i++, left += 8) {
    let bits = Number(data[i]) ^ paper
    for (let x = left; bits; x++, bits = (bits << 1) & 255)
      if (bits & 128) {
        const at = Number(cell[x]),
          own = part * Number(share[x])
        sums[at] = Number(sums[at]) + own
        sums[at + 1] = Number(sums[at + 1]) + part - own
      }
  }
}

/** The same for a picture with one bit for each pixel. It needs no intermediate RGB bitmap. */
export function* shrinkBits(
  { width, height, row, data }: { width: number; height: number; row: number; data: Uint8Array },
  table: Uint8Array,
  columns: Grid,
  rows: Grid,
) {
  const w = columns.count,
    h = rows.count
  const across = cells(columns, width),
    down = cells(rows, height)
  // The first cell of each bit in a row, and the part of the bit in it. The rest is in the next
  // cell. Place 0 takes the bits before all cells, and the last places those after them.
  const cell = new Uint32Array(row * 8).fill(w + 1),
    share = new Float64Array(row * 8).fill(1)
  let x = Number(across.first[0])
  cell.fill(0, 0, x)
  if (Number(across.last[0]) > x && Number(across.head[0]) < 1) {
    share[x] = 1 - Number(across.head[0])
    cell[x++] = 0
  }
  for (let i = 0; i < w; i++) {
    const last = Number(across.last[i])
    if (last < x) continue
    cell.fill(i + 1, x, last + 1)
    share[last] = Number(last > Number(across.first[i]) ? across.tail[i] : across.head[i])
    x = last + 1
  }
  // Most bytes of a scan are paper. Count the bits that differ from it.
  let white = 0
  for (let i = 0; i < data.length; i += 61) white += data[i] === 255 ? 1 : data[i] ? 0 : -1
  const paper = white > 0 ? 255 : 0
  const common = paper ? 3 : 0,
    other = 3 - common
  const out = new Uint8Array(w * h * 3)
  const sums = new Float64Array(w + 3)
  for (let j = 0, p = 0; j < h; j++) {
    yield
    const top = Number(down.first[j]),
      bottom = Number(down.last[j])
    sums.fill(0)
    for (let y = top; y <= bottom; y++) {
      const part = y === top ? Number(down.head[j]) : y === bottom ? Number(down.tail[j]) : 1
      sumBits(data, y * row, (y + 1) * row, paper, cell, share, part, sums)
    }
    for (let i = 0; i < w; i++) {
      const set = Number(sums[i + 1]) / (Number(down.size[j]) * Number(across.size[i]))
      for (let c = 0; c < 3; c++) {
        const base = Number(table[common + c])
        out[p++] = base + set * (Number(table[other + c]) - base) + 0.5
      }
    }
  }
  return { pixels: out, alpha: undefined, width: w, height: h }
}
