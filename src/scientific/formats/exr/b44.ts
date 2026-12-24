import { invalidInput } from '../../../errors.ts'
import { halfFloat } from '../../../float16.ts'
import type { Plane } from './unpack.ts'

// B44 stores a logarithmic channel through exp(value / 8).
function logarithm(bits: number) {
  const x = halfFloat(bits)
  if (!(x > 0) || !Number.isFinite(x)) return 0
  const value = Math.fround(8 * Math.log(x))
  if (!value) return 0
  const a = Math.abs(value)
  const e = Math.floor(Math.log2(a))
  const scaled = a * 2 ** (10 - e)
  const rounded = Math.round(scaled)
  return (
    (value < 0 ? 32768 : 0) +
    1024 * (e + 14) +
    rounded -
    (rounded - scaled === 0.5 ? rounded & 1 : 0)
  )
}
export function b44(data: Uint8Array, planes: Plane[], size: number) {
  const out = new Uint8Array(size)
  const view = new DataView(out.buffer)
  let pos = 0
  const block = new Uint16Array(16)
  for (const { width, height, offset, channel } of planes) {
    if (channel.type !== 'HALF') {
      const n = width * height * 4
      if (pos + n > data.length) throw invalidInput('Short OpenEXR B44 channel')
      out.set(data.subarray(pos, pos + n), offset)
      pos += n
      continue
    }
    for (let y = 0; y < height; y += 4)
      for (let x = 0; x < width; x += 4) {
        const shift = (data[pos + 2] ?? 0) >>> 2
        const flat = shift === 63
        if (pos + (flat ? 3 : 14) > data.length || (!flat && shift > 12))
          throw invalidInput('Invalid OpenEXR B44 block')
        block[0] = ((data[pos] ?? 0) << 8) | (data[pos + 1] ?? 0)
        if (flat) block.fill(block[0] ?? 0)
        else {
          // The first column runs down, followed by three columns of horizontal differences.
          for (let i = 0; i < 15; i++) {
            const bit = 22 + i * 6
            const j = pos + (bit >>> 3)
            const code = ((((data[j] ?? 0) << 8) | (data[j + 1] ?? 0)) >>> (10 - (bit & 7))) & 63
            const k = i < 3 ? (i + 1) * 4 : ((i - 3) % 4) * 4 + 1 + ((i - 3) >>> 2)
            block[k] = (block[k - (i < 3 ? 4 : 1)] ?? 0) + ((code - 32) << shift)
          }
        }
        pos += flat ? 3 : 14
        for (let dy = 0; dy < 4 && y + dy < height; dy++)
          for (let dx = 0; dx < 4 && x + dx < width; dx++) {
            const ordered = block[dy * 4 + dx] ?? 0
            const bits = ordered & 32768 ? ordered ^ 32768 : 65535 - ordered
            view.setUint16(
              offset + 2 * ((y + dy) * width + x + dx),
              channel.linear ? logarithm(bits) : bits,
              true,
            )
          }
      }
  }
  if (pos !== data.length) throw invalidInput('Unexpected OpenEXR B44 byte count')
  return out
}
