import { type Gray, reduce } from '../locate/features.ts'
import type { Entry } from './types.ts'

interface Packed {
  readonly width: number
  readonly height: number
  readonly bits: Uint8Array
}
// A folder of photos keeps one gray picture of up to 800 pixels a side for each file. Packed, it takes
// about half. The key is the small picture that stands in for it.
const shelf = new WeakMap<Gray, { readonly picture: Packed; readonly patches?: Packed }>()

/** What the samples to the left and above say about the next one. */
function guess(data: Uint8Array, width: number, x: number, at: number) {
  const left = data[at - 1] ?? 0
  if (at < width) return x ? left : 0
  const above = data[at - width] ?? 0
  if (!x) return above
  const corner = data[at - width - 1] ?? 0
  if (corner >= Math.max(left, above)) return Math.min(left, above)
  if (corner <= Math.min(left, above)) return Math.max(left, above)
  return left + above - corner
}

/** Write each difference from the guess with few bits. Runs of 16 share the number of low bits. */
export function pack({ width, height, data }: Gray): Packed {
  const run = new Uint8Array(16)
  // The largest case is 8 bits a sample and 4 bits for each run.
  let out = new Uint8Array(Math.ceil(data.length * 0.6) + 16)
  let at = 0
  let held = 0
  let count = 0
  function write(value: number, bits: number) {
    held = (held << bits) | value
    count += bits
    while (count >= 8) {
      count -= 8
      if (at === out.length) {
        const larger = new Uint8Array(Math.ceil(out.length * 1.5))
        larger.set(out)
        out = larger
      }
      out[at++] = held >> count
      held &= (1 << count) - 1
    }
  }
  for (let y = 0, i = 0; y < height; y++)
    for (let x = 0; x < width; ) {
      const length = Math.min(16, width - x)
      let sum = 0
      for (let j = 0; j < length; j++, x++, i++) {
        const apart = (((data[i] ?? 0) - guess(data, width, x, i) + 128) & 255) - 128
        const value = apart < 0 ? -2 * apart - 1 : 2 * apart
        run[j] = value
        sum += value
      }
      let low = 0
      while (low < 7 && length << (low + 1) < sum) low++
      let cost = 0
      for (let j = 0; j < length; j++) cost += (Number(run[j]) >> low) + 1 + low
      const plain = cost >= 8 * length
      write(plain ? 8 : low, 4)
      for (let j = 0; j < length; j++) {
        const value = Number(run[j])
        if (plain) write(value, 8)
        else {
          for (let ones = value >> low; ones; ) {
            const some = Math.min(ones, 16)
            write((1 << some) - 1, some)
            ones -= some
          }
          write(value & ((1 << low) - 1), low + 1)
        }
      }
    }
  write(0, 7)
  return { width, height, bits: out.slice(0, at) }
}

export function unpack({ width, height, bits }: Packed): Gray {
  const data = new Uint8Array(width * height)
  let at = 0
  let held = 0
  let count = 0
  function read(wanted: number) {
    while (count < wanted) {
      held = (held << 8) | (bits[at++] ?? 0)
      count += 8
    }
    count -= wanted
    const value = held >> count
    held &= (1 << count) - 1
    return value
  }
  for (let y = 0, i = 0; y < height; y++)
    for (let x = 0; x < width; ) {
      const low = read(4)
      for (const end = Math.min(width, x + 16); x < end; x++, i++) {
        let value = 0
        if (low === 8) value = read(8)
        else {
          while (read(1)) value++
          value = (value << low) | read(low)
        }
        const apart = value & 1 ? -(value + 1) / 2 : value / 2
        data[i] = guess(data, width, x, i) + apart
      }
    }
  return { width, height, data }
}

type Kept = Entry['gray']

/** A small picture that stands in for a large one. `whole` gives the large one back, sample for sample. */
export function shelve(gray: Kept): Kept {
  if (gray.data.length <= 64 * 64) return gray
  const small = reduce(gray, 64)
  const { detail } = gray
  // The patches are 24 samples wide and lie below each other.
  const patches = detail && pack({ width: 24, height: detail.length / 24, data: detail })
  shelf.set(small, { picture: pack(gray), ...(patches ? { patches } : {}) })
  return small
}
export function whole(gray: Kept): Kept {
  const packed = shelf.get(gray)
  if (!packed) return gray
  const { picture, patches } = packed
  return { ...unpack(picture), ...(patches ? { detail: unpack(patches).data } : {}) }
}
