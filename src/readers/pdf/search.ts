import { rgb, spaceOf } from './colors.ts'
import type { File } from './file.ts'
import { type Figure, type Page, pageSize } from './pages.ts'
import { compressedRgb, decode, packedBits, type Scale } from './pixels.ts'
import { rgbRow } from './place.ts'
import { bad } from './syntax.ts'

export const ones = Uint8Array.from({ length: 256 }, (_, byte) => {
  let count = 0
  for (let rest = byte; rest; rest >>= 1) count += rest & 1
  return count
})

// At a power of two, a byte holds whole cells. Sum up to four counts in
// separate bytes of one word. Each count is at most 8 * 8.
function coverage(data: Uint8Array, stride: number, width: number, scale: Scale) {
  const table = new Uint32Array(256)
  const mask = (1 << scale) - 1
  for (let i = 0; i < 256; i++) {
    let word = 0
    for (let j = 0; j < 8; j += scale) word = (word << 8) | Number(ones[(i >> j) & mask])
    table[i] = word
  }
  const counts = new Uint8Array(stride * (8 / scale))
  return (start: number, stop: number) => {
    // Four lines of four-bit cells are common on 300 dpi scans.
    if (scale === 4 && stop - start === 4) {
      let p = start * stride
      for (let x = 0, k = 0; x < stride - 1; x++, p++) {
        const word =
          Number(table[Number(data[p])]) +
          Number(table[Number(data[p + stride])]) +
          Number(table[Number(data[p + 2 * stride])]) +
          Number(table[Number(data[p + 3 * stride])])
        counts[k++] = word
        counts[k++] = word >> 8
      }
    }
    const first = scale === 4 && stop - start === 4 ? stride - 1 : 0
    for (let x = first, k = first * (8 / scale); x < stride; x++) {
      let sum = 0
      for (let y = start; y < stop; y++) {
        let byte = Number(data[y * stride + x])
        if (x === stride - 1) byte &= 255 << (stride * 8 - width)
        sum += Number(table[byte])
      }
      for (let j = 0; j < 8; j += scale) {
        counts[k++] = sum
        sum >>>= 8
      }
    }
    return counts
  }
}

/** The smallest decoded size of a layer that still has a sample for each pixel of the page. */
export async function decodedScale(
  file: File,
  fig: Figure,
  across: number,
  down: number,
): Promise<Scale> {
  if (fig.encoding !== 'DCTDecode' && fig.encoding !== 'JPXDecode') return 1
  const { kind } = await spaceOf(file, fig.source.dict, fig.resources)
  // The mean of two entries of a palette is another color.
  if (kind === 'palette' || (fig.encoding === 'JPXDecode' && (kind === 'tint' || kind === 'cmyk')))
    return 1
  const fits = (by: number) => fig.width >= by * across && fig.height >= by * down
  return fits(8) ? 8 : fits(4) ? 4 : fits(2) ? 2 : 1
}

// Search a two-layer scan on the grid of the ink. Count all mask bits,
// including the short last cell. The paper needs one color per cell.
export async function inkView(
  file: File,
  fig: Figure,
  paper: Figure,
  page: Page,
  scale: Scale,
  bits: { data: Uint8Array; row: number },
  rows: number,
) {
  const { width, height } = pageSize(page)
  const across = Math.ceil(width / scale),
    down = Math.ceil(height / scale)
  const w = Math.ceil(fig.width / scale),
    h = Math.ceil(fig.height / scale)
  const count = coverage(bits.data, bits.row, fig.width, scale)
  // The mask supplies the fine detail. Keep at least half the search
  // resolution for both color layers, or their original size if smaller.
  const ratio = Math.min(1, 256 / Math.max(width, height))
  const by = await decodedScale(file, paper, width * ratio, height * ratio)
  const ink =
    scale === 8 || Math.max(fig.width, fig.height) < 512 * scale ? scale : scale === 4 ? 8 : 4
  const step = ink / scale
  const inkWidth = Math.ceil(fig.width / ink)
  const columns = new Uint32Array(across)
  for (let x = 0; x < across; x++) columns[x] = Math.floor(((x + 0.5) * w) / across)
  const background = rgbRow(
    (await decode(file, paper, true, by)).pixels,
    { ...paper, width: Math.ceil(paper.width / by), height: Math.ceil(paper.height / by) },
    across / page.width,
    down / page.height,
    0,
    across,
  )
  const out = new Uint8Array(3 * across * down)
  const { turns } = file.budget
  let top = 0,
    y = 0
  for await (const pixels of compressedRgb(file, fig, ink, undefined, rows)) {
    const end = top + pixels.length / (3 * inkWidth)
    while (y < down) {
      if (turns.due) await turns.next()
      const j = Math.floor(((y + 0.5) * h) / down)
      const row = Math.floor(j / step)
      if (row >= end) break
      const lines = Math.min(scale, fig.height - j * scale)
      const hidden = count(j * scale, j * scale + lines)
      let p = y * across * 3
      background(y, out, p)
      for (let x = 0; x < across; x++, p += 3) {
        const i = Number(columns[x])
        const n = lines * Math.min(scale, fig.width - i * scale)
        const visible = n - Number(hidden[i])
        if (!visible) continue
        const q = ((row - top) * inkWidth + Math.floor(i / step)) * 3
        for (let k = 0; k < 3; k++) {
          const v = Number(out[p + k])
          out[p + k] = Math.round(v + ((Number(pixels[q + k]) - v) * visible) / n)
        }
      }
      y++
    }
    top = end
  }
  if (top !== Math.ceil(fig.height / ink) || y !== down) bad()
  return out
}

// On a plain fax page, one table gives the color for each possible
// number of set bits. The short last row and column have fewer bits.
export async function faxView(file: File, fig: Figure, scale: Scale) {
  const { width, height } = fig
  const { turns } = file.budget
  const across = Math.ceil(width / scale)
  const out = new Uint8Array(across * Math.ceil(height / scale) * 3)
  const bits = (await packedBits(file, fig)) ?? bad()
  const colors = rgb(Uint8Array.of(64), 2, 1, 1, bits.space, bits.decode)
  const counts = coverage(bits.data, bits.row, width, scale)
  const table = new Uint8Array((scale * scale + 1) * 3)
  for (let i = 0; i <= scale * scale; i++)
    for (let c = 0; c < 3; c++)
      table[i * 3 + c] = Math.round(
        Number(colors[c]) + (i / (scale * scale)) * (Number(colors[3 + c]) - Number(colors[c])),
      )
  for (let j = 0, p = 0; j < height; j += scale) {
    if (turns.due) await turns.next()
    const rows = Math.min(scale, height - j)
    const line = counts(j, j + rows)
    for (let i = 0; i < across; i++) {
      const index = Number(line[i])
      if (rows === scale && (i + 1) * scale <= width) {
        out[p++] = Number(table[index * 3])
        out[p++] = Number(table[index * 3 + 1])
        out[p++] = Number(table[index * 3 + 2])
      } else {
        const n = rows * Math.min(scale, width - i * scale)
        for (let c = 0; c < 3; c++)
          out[p++] = Math.round(
            Number(colors[c]) + (index / n) * (Number(colors[3 + c]) - Number(colors[c])),
          )
      }
    }
  }
  return out
}
