import type { File } from '../readers/pdf/file.ts'

export interface Samples {
  width: number
  height: number
  pixels: Uint8Array
  alpha: Uint8Array | undefined
}

/** The first source sample of each cell, and the end of the last one. */
export function cells(count: number, size: number, edge: number) {
  // Keep the last samples in the last visible cell, even when the grid
  // includes a sample on the right or bottom edge of the picture.
  const total = edge && size % count !== 0 ? count + 1 : count
  const starts = new Int32Array(count + 1)
  for (let i = 0; i < count; i++) starts[i] = Math.floor((i * size) / total)
  starts[count] = size
  return starts
}

// Average source cells before transforming them. Weight colors by opacity to avoid white fringes.
export async function shrink(file: File, src: Samples, w: number, h: number, edges: number) {
  const { width, height, pixels, alpha } = src
  const columns = cells(w, width, edges & 1),
    rows = cells(h, height, edges & 2)
  const out = new Uint8Array(w * h * 3),
    matte = alpha && new Uint8Array(w * h)
  // One row of sums, so that the source is read in its own order. Whole numbers are faster, as
  // long as a cell of white samples fits.
  const Sums = !alpha && width * height <= 16_000_000 ? Uint32Array : Float64Array
  const sums = new Sums(3 * w),
    weights = new Float64Array(alpha ? w : 0)
  for (let j = 0, p = 0; j < h; j++) {
    if (file.budget.turns.due) await file.budget.turns.next()
    const top = Number(rows[j]),
      bottom = Number(rows[j + 1])
    sums.fill(0)
    weights.fill(0)
    for (let y = top; y < bottom; y++) {
      let k = y * width * 3
      for (let i = 0, x = 0; i < w; i++) {
        const end = Number(columns[i + 1])
        let r = 0,
          g = 0,
          b = 0
        if (alpha) {
          let sum = 0
          for (; x < end; x++, k += 3) {
            const a = Number(alpha[y * width + x])
            sum += a
            r += a * Number(pixels[k])
            g += a * Number(pixels[k + 1])
            b += a * Number(pixels[k + 2])
          }
          weights[i] = Number(weights[i]) + sum
        } else
          for (; x < end; x++, k += 3) {
            r += Number(pixels[k])
            g += Number(pixels[k + 1])
            b += Number(pixels[k + 2])
          }
        sums[3 * i] = Number(sums[3 * i]) + r
        sums[3 * i + 1] = Number(sums[3 * i + 1]) + g
        sums[3 * i + 2] = Number(sums[3 * i + 2]) + b
      }
    }
    for (let i = 0; i < w; i++, p++) {
      const count = (bottom - top) * (Number(columns[i + 1]) - Number(columns[i]))
      const sum = matte ? Number(weights[i]) : count
      if (matte) matte[p] = Math.round(sum / count)
      out[p * 3] = Number(sums[3 * i]) / sum
      out[p * 3 + 1] = Number(sums[3 * i + 1]) / sum
      out[p * 3 + 2] = Number(sums[3 * i + 2]) / sum
    }
  }
  return { pixels: out, alpha: matte, width: w, height: h }
}

/** The same for a picture with one bit for each pixel. It needs no intermediate RGB bitmap. */
export async function shrinkBits(
  file: File,
  { width, height, row, data }: { width: number; height: number; row: number; data: Uint8Array },
  table: Uint8Array,
  w: number,
  h: number,
  edges: number,
) {
  const columns = cells(w, width, edges & 1),
    rows = cells(h, height, edges & 2)
  // The cell of each bit in a row. The last bytes can have bits after the picture.
  const cell = new Uint32Array(row * 8).fill(w)
  for (let i = 0; i < w; i++) cell.fill(i, columns[i], columns[i + 1])
  // Most bytes of a scan are paper. Count the bits that differ from it.
  let white = 0
  for (let i = 0; i < data.length; i += 61) white += data[i] === 255 ? 1 : data[i] ? 0 : -1
  const paper = white > 0 ? 255 : 0
  const common = paper ? 3 : 0,
    other = 3 - common
  const out = new Uint8Array(w * h * 3)
  const sums = new Uint32Array(w + 1)
  for (let j = 0, p = 0; j < h; j++) {
    if (file.budget.turns.due) await file.budget.turns.next()
    const top = Number(rows[j]),
      bottom = Number(rows[j + 1])
    sums.fill(0)
    for (let y = top; y < bottom; y++) {
      const start = y * row
      for (let i = 0; i < row; i++) {
        let bits = Number(data[start + i]) ^ paper
        for (let x = 8 * i; bits; x++, bits = (bits << 1) & 255)
          if (bits & 128) {
            const at = Number(cell[x])
            sums[at] = Number(sums[at]) + 1
          }
      }
    }
    for (let i = 0; i < w; i++) {
      const count = (bottom - top) * (Number(columns[i + 1]) - Number(columns[i]))
      const set = Number(sums[i])
      for (let c = 0; c < 3; c++)
        out[p++] =
          ((count - set) * Number(table[common + c]) + set * Number(table[other + c])) / count
    }
  }
  return { pixels: out, alpha: undefined, width: w, height: h }
}

/** The same with the exact part of each sample that a cell covers. */
export async function shrinkExactly(file: File, src: Samples, w: number, h: number) {
  const { width, height, pixels } = src
  const out = new Uint8Array(w * h * 3)
  for (let j = 0, p = 0; j < h; j++) {
    if (file.budget.turns.due) await file.budget.turns.next()
    const y0 = (j * height) / h,
      y1 = ((j + 1) * height) / h
    const bottom = j + 1 === h ? height : Math.ceil(y1)
    for (let i = 0; i < w; i++, p += 3) {
      const x0 = (i * width) / w,
        x1 = ((i + 1) * width) / w
      const right = i + 1 === w ? width : Math.ceil(x1)
      let r = 0,
        g = 0,
        b = 0,
        sum = 0
      for (let y = Math.floor(y0); y < bottom; y++) {
        const dy = Math.min(y + 1, y1) - Math.max(y, y0)
        for (let x = Math.floor(x0); x < right; x++) {
          const a = dy * (Math.min(x + 1, x1) - Math.max(x, x0))
          const k = 3 * (y * width + x)
          sum += a
          r += a * Number(pixels[k])
          g += a * Number(pixels[k + 1])
          b += a * Number(pixels[k + 2])
        }
      }
      out[p] = r / sum
      out[p + 1] = g / sum
      out[p + 2] = b / sum
    }
  }
  return { pixels: out, alpha: undefined, width: w, height: h }
}
