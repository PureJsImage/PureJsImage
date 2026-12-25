import { bad } from './syntax.ts'
export type TintColor = (input: Float64Array, pixel: Uint8Array) => void
/** Converts a band of samples. Pixels that a color key hides get the opacity 0. */
export type Rows = (
  data: Uint8Array,
  height: number,
  left: number,
  width: number,
  alpha?: Uint8Array,
  target?: Uint8Array,
) => Uint8Array

// A single ink has a slot for each possible sample. For several inks,
// check the whole tuple on every hit. A collision only costs another lookup.
// `level` gives the coordinate for a sample of one channel.
export function tintRows(
  across: number,
  bits: number,
  channels: number,
  level: (channel: number, sample: number) => number,
  key: number[] | undefined,
  convert: TintColor,
): Rows {
  const max = (1 << bits) - 1
  const slots = channels === 1 ? max + 1 : 1024
  const keys = new Uint16Array(channels === 1 ? 0 : slots * channels)
  const colors = new Int32Array(slots).fill(-1)
  const samples = new Uint16Array(channels)
  const input = new Float64Array(channels)
  const pixel = new Uint8Array(3)
  const stride = Math.ceil((across * bits * channels) / 8)
  return (data, height, left, width, alpha, target) => {
    if (data.length < stride * height) bad()
    const out = target ?? new Uint8Array(width * height * 3)
    let p = 0
    for (let y = 0; y < height; y++) {
      let bit = y * stride * 8 + left * bits * channels
      for (let x = 0; x < width; x++) {
        let hash = 0,
          clear = !!key
        for (let i = 0; i < channels; i++) {
          const at = bit >>> 3
          const pair = ((data[at] ?? 0) << 8) | (data[at + 1] ?? 0)
          const n = (pair >>> (16 - bits - (bit & 7))) & max
          bit += bits
          samples[i] = n
          hash = Math.imul(hash, 31) + n
          if (key && (n < Number(key[2 * i]) || n > Number(key[2 * i + 1]))) clear = false
        }
        const slot = hash & (slots - 1)
        let packed = Number(colors[slot])
        if (clear) {
          if (alpha) alpha[p / 3] = 0
          packed = 0xffffff
        } else {
          const start = slot * channels
          if (channels > 1 && packed >= 0) {
            for (let i = 0; i < channels; i++)
              if (keys[start + i] !== samples[i]) {
                packed = -1
                break
              }
          }
          if (packed < 0) {
            for (let i = 0; i < channels; i++) {
              const n = Number(samples[i])
              if (channels > 1) keys[start + i] = n
              input[i] = level(i, n)
            }
            convert(input, pixel)
            packed = (Number(pixel[0]) << 16) | (Number(pixel[1]) << 8) | Number(pixel[2])
            colors[slot] = packed
          }
        }
        out[p++] = packed >> 16
        out[p++] = packed >> 8
        out[p++] = packed
      }
    }
    return out
  }
}
