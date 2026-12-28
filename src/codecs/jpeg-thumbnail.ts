import { invalidInput } from '../errors.ts'
import type { BaselineJpeg, ThumbnailDecoder } from './jpeg-baseline.ts'
import { byte } from './jpeg-codestream.ts'

type HuffmanTable = BaselineJpeg['components'][number]['dcTable']

// At 1/8 scale luma needs just the DC value. Matched chroma needs three AC values too.
// The low six bits store how many bits to consume, including the magnitude
const endOfBlock = 0x8000
const zeroRun = 0x4000

// Each 16-bit prefix covers a complete code, but may only cover part of its magnitude
const blockPrefixes = (
  table: HuffmanTable,
  single: Uint16Array | Int32Array,
  lengths?: Uint8Array,
): void => {
  let symbol = 0
  for (let i = 0; i < 16; i++) {
    const span = 1 << (15 - i)
    let start = byte(table.firstCodes, i) * span
    for (let j = 0; j < byte(table.counts, i); j++) {
      const value = byte(table.symbols, symbol++)
      lengths?.fill(i + 1, start, start + span)
      const magnitude = lengths ? value & 15 : value
      if (magnitude <= 16) {
        const end = !magnitude && value !== 0xf0
        // Count the end marker as one slot so a full block never consumes the next block's code
        const slots = lengths ? (end ? 1 : (value >>> 4) + 1) : magnitude
        const flag = lengths ? (end ? endOfBlock : value === 0xf0 ? zeroRun : 0) : 0
        single.fill(flag | (slots << 6) | (i + 1 + magnitude), start, start + span)
      }
      start += span
    }
  }
}

// Combine short AC codes when the codes fit, even if their amplitudes extend beyond the prefix
const groupedAc = (single: Uint16Array, lengths: Uint8Array): Uint16Array => {
  const runs = new Uint16Array(single.length)
  for (let prefix = 0; prefix < single.length; prefix++) {
    let entry = byte(single, prefix) & ~zeroRun
    while (entry && entry < endOfBlock && (entry & 63) < 16) {
      const bits = entry & 63
      const pos = (prefix << bits) & 65535
      const next = byte(single, pos) & ~zeroRun
      if (!next || bits + byte(lengths, pos) > 16) break
      entry += next
    }
    runs[prefix] = entry
  }
  return runs
}

const dcTable = (table: HuffmanTable) => {
  const deltas = new Int32Array(65536)
  blockPrefixes(table, deltas)
  // Store the signed difference directly whenever it fits in the prefix
  for (let i = 0; i < deltas.length; i++) {
    const code = byte(deltas, i)
    const size = code >>> 6
    const bits = code & 63
    if (bits <= 16 && size) {
      const raw = (i >>> (16 - bits)) & ((1 << size) - 1)
      const delta = raw < 1 << (size - 1) ? raw + 1 - (1 << size) : raw
      deltas[i] = (delta << 6) | bits
    }
  }
  return deltas
}

const thumbnailTables = (jpeg: BaselineJpeg, lengths: Uint8Array) => {
  const dc = new Map<HuffmanTable, Int32Array>()
  const ac = new Map<
    HuffmanTable,
    { single: Uint16Array; runs: Uint16Array; lengths: Uint8Array }
  >()
  return jpeg.components.map((c, index) => {
    let differences = dc.get(c.dcTable)
    if (!differences) {
      differences = dcTable(c.dcTable)
      dc.set(c.dcTable, differences)
    }
    let lookup = ac.get(c.acTable)
    if (!lookup) {
      const single = new Uint16Array(65536)
      // The entropy window reuses lengths. Keep a separate copy for chroma.
      const codes =
        jpeg.matchChroma &&
        jpeg.components.some((chroma, i) => i !== 0 && chroma.acTable === c.acTable)
          ? new Uint8Array(65536)
          : lengths
      blockPrefixes(c.acTable, single, codes)
      lookup = { single, runs: groupedAc(single, codes), lengths: codes }
      ac.set(c.acTable, lookup)
    }
    const width = c.horizontalSampling
    return {
      dc: differences,
      chroma: jpeg.matchChroma && index !== 0,
      quantization: c.quantization,
      ...lookup,
      scale: byte(c.quantization, 0),
      width,
      height: c.verticalSampling,
      stride: jpeg.mcusPerLine * width,
    }
  })
}

const thumbnailMcu = (
  data: DataView,
  bit: number,
  tables: ReturnType<typeof thumbnailTables>,
  predictors: Int32Array,
  renderer: Parameters<ThumbnailDecoder>[2],
  col: number,
  coefficients: Int32Array,
  workspace: Float64Array,
  activeRows: Uint8Array,
): number => {
  for (let j = 0; j < tables.length; j++) {
    const t = tables[j]
    const plane = renderer.planes[j]
    if (!t || !plane) throw invalidInput('JPEG component storage is missing')
    let dc = predictors[j] ?? 0
    const { runs, single } = t
    for (let y = renderer.halo; y < t.height + renderer.halo; y++) {
      const offset = y * t.stride + col * t.width
      for (let x = 0; x < t.width; x++) {
        const window = data.getUint32(bit >>> 3) << (bit & 7)
        const code = t.dc[window >>> 16]
        if (!code) throw invalidInput('JPEG DC coefficient is invalid')
        const length = code & 63
        bit += length
        if (length <= 16) dc = (dc + (code >> 6)) | 0
        else {
          const n = code >>> 6
          const from = bit - n
          const raw = (data.getUint32(from >>> 3) << (from & 7)) >>> (32 - n)
          dc = (dc + (raw < 1 << (n - 1) ? raw + 1 - (1 << n) : raw)) | 0
        }
        let left = 63
        if (t.chroma) {
          const transform = renderer.transforms[j]
          if (!transform) throw invalidInput('JPEG component storage is missing')
          coefficients[0] = dc
          coefficients[1] = coefficients[8] = coefficients[9] = 0
          // The 2x2 IDCT uses zigzag positions 1, 2 and 4.
          while (left >= 60) {
            const prefix = (data.getUint32(bit >>> 3) << (bit & 7)) >>> 16
            const entry = single[prefix]
            if (!entry) throw invalidInput('JPEG Huffman code is invalid')
            const bits = entry & 63
            bit += bits
            if (entry & endOfBlock) {
              left = 0
              break
            }
            left -= (entry & ~zeroRun) >>> 6
            const position = 63 - left
            if (position > 4 || position === 3) continue
            const size = bits - byte(t.lengths, prefix)
            const from = bit - size
            const raw = (data.getUint32(from >>> 3) << (from & 7)) >>> (32 - size)
            coefficients[position === 1 ? 1 : position === 2 ? 8 : 9] =
              raw < 1 << (size - 1) ? raw + 1 - (1 << size) : raw
          }
          transform.inverse(
            coefficients,
            t.quantization,
            workspace,
            activeRows,
            undefined,
            plane,
            transform.width,
            col,
            0,
          )
        } else plane[offset + x] = Math.max(0, Math.min(255, Math.round((dc * t.scale) / 8 + 128)))
        while (left > 0) {
          const prefix = (data.getUint32(bit >>> 3) << (bit & 7)) >>> 16
          let entry = runs[prefix]
          if (!entry) throw invalidInput('JPEG Huffman code is invalid')
          // A full block has no end marker. Never skip a symbol from the next block.
          if ((entry & ~endOfBlock) >>> 6 > left) {
            entry = single[prefix] ?? 0
            // A trailing zero run can go past the block, but a nonzero coefficient cannot
            if (entry < zeroRun && entry >>> 6 > left)
              throw invalidInput('JPEG AC coefficient exceeds its block')
            entry &= ~zeroRun
          }
          bit += entry & 63
          left -= entry >>> 6
        }
      }
    }
    predictors[j] = dc
  }
  return bit
}

// Copy entropy up to the next marker, dropping stuffed zeroes after each 0xff
const copyEntropy = (input: Uint8Array, target: DataView) => {
  const src = new DataView(input.buffer, input.byteOffset, input.byteLength)
  const end = src.byteLength
  let pos = 0
  let size = 0
  while (pos < end) {
    if (pos + 4 <= end) {
      const word = src.getUint32(pos)
      // Detect any 0xff lane by testing the complemented word for zero bytes
      if (((~word - 0x01010101) & word & 0x80808080) === 0) {
        target.setUint32(size, word)
        size += 4
        pos += 4
        continue
      }
    }
    const value = src.getUint8(pos++)
    if (value === 255) {
      if (pos === end || src.getUint8(pos) !== 0) {
        pos--
        break
      }
      pos++
    }
    target.setUint8(size++, value)
  }
  return { pos, size }
}

export const decodeThumbnail: ThumbnailDecoder = async function* (
  jpeg,
  reader,
  renderer,
  predictors,
  counter,
  coefficients,
  workspace,
  activeRows,
) {
  const totalMcus = jpeg.mcusPerLine * jpeg.mcusPerColumn
  const mcuBlocks = jpeg.components.reduce(
    (n, c) => n + c.horizontalSampling * c.verticalSampling,
    0,
  )
  // Building the tables takes longer than it saves below about 1.4 megapixels at 4:2:0
  if (jpeg.restartInterval !== 0 || mcuBlocks > 6 || totalMcus * mcuBlocks < 32768) return 0
  let first = 0
  // Reuse the prefix-length scratch space for unstuffed entropy bytes
  const bytes = new Uint8Array(65536)
  const tables = thumbnailTables(jpeg, bytes)
  const view = new DataView(bytes.buffer)
  let bit = 0
  let row = 0
  let col = 0
  // Six blocks of 64 symbols with up to 32 bits each, plus lookahead
  const reserve = 6 * 64 * 4 + 4
  while (first < totalMcus) {
    await reader.refill()
    const { pos, size } = copyEntropy(reader.window, view)
    const limit = (size - reserve) * 8
    while (bit < limit && first < totalMcus) {
      bit = thumbnailMcu(
        view,
        bit,
        tables,
        predictors,
        renderer,
        col,
        coefficients,
        workspace,
        activeRows,
      )
      first++
      if (++col === jpeg.mcusPerLine) {
        col = 0
        if (counter) counter.tiles++
        const block = renderer.advance(row++)
        if (block) yield block
      }
    }
    // Return any unread bytes to the reader, including their stuffing
    let next = reader.position + pos
    for (let i = bit >>> 3; i < size; i++) next -= bytes[i] === 255 ? 2 : 1
    reader.startScan(next)
    bit &= 7
    if (size <= reserve) break
  }
  // Hand the last partial byte and any short tail back to the regular reader
  reader.skipBits(bit)
  return first
}
