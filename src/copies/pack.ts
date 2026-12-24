import { type Gray, reduce } from '../locate/features.ts'
import { damaged } from './lists.ts'
import type { Entry } from './types.ts'

interface Packed {
  readonly width: number
  readonly height: number
  readonly bits: Uint8Array
  readonly shift?: number
}
// A folder of photos keeps one gray picture of up to 800 pixels a side for each file. Packed, it takes
// about half. The key is the small picture that stands in for it.
const shelf = new WeakMap<Gray, { readonly picture: Packed; readonly patches?: Packed }>()

/** What the samples to the left, above and between them say about the next one. */
function guess(left: number, above: number, corner: number) {
  const most = Math.max(left, above),
    least = left + above - most
  return corner >= most ? least : corner <= least ? most : left + above - corner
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
  for (let y = 0, i = 0; y < height; y++) {
    let left = 0,
      corner = 0
    for (let x = 0; x < width; ) {
      const length = Math.min(16, width - x)
      let sum = 0
      for (let j = 0; j < length; j++, x++, i++) {
        const above = y ? Number(data[i - width]) : 0,
          own = Number(data[i])
        const apart = ((own - guess(left, above, corner) + 128) & 255) - 128
        left = own
        corner = above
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
          let ones = value >> low
          for (; ones > 15; ones -= 15) write(0x7fff, 15)
          write((((1 << ones) - 1) << (low + 1)) | (value & ((1 << low) - 1)), ones + low + 1)
        }
      }
    }
  }
  write(0, 7)
  return { width, height, bits: out.slice(0, at) }
}

export function unpack({ width, height, bits, shift }: Packed): Gray {
  const data = new Uint8Array(width * height)
  let at = 0
  // The last `count` bits of `held` are still to be read.
  let held = 0
  let count = 0
  for (let y = 0, i = 0; y < height; y++) {
    let left = 0,
      corner = 0
    for (let x = 0; x < width; ) {
      for (; count <= 24; count += 8) held = (held << 8) | Number(bits[at++])
      count -= 4
      const low = (held >>> count) & 15
      if (low > 8) damaged()
      const mask = (1 << low) - 1
      for (const end = Math.min(width, x + 16); x < end; x++, i++) {
        for (; count <= 24; count += 8) held = (held << 8) | Number(bits[at++])
        let value = 0
        if (low < 8) {
          let ones = Math.clz32(~(held << (32 - count)))
          while (ones === count) {
            value += ones
            if (value > 255) damaged()
            for (count = 0; count <= 24; count += 8) held = (held << 8) | Number(bits[at++])
            ones = Math.clz32(~held)
          }
          value += ones
          count -= ones + 1
          for (; count < low; count += 8) held = (held << 8) | Number(bits[at++])
        }
        count -= low
        value = (value << low) | ((held >>> count) & mask)
        if (value > 255) damaged()
        const above = y ? Number(data[i - width]) : 0
        // Even values are up from the guess, and odd ones down.
        left = (guess(left, above, corner) + ((value >>> 1) ^ -(value & 1))) & 255
        corner = above
        data[i] = left
      }
    }
  }
  if (at - (count >> 3) !== bits.length || Number(bits[bits.length - 1]) & ((1 << (count & 7)) - 1))
    damaged()
  if (shift)
    for (let i = 0; i < data.length; i++) {
      const v = Number(data[i]) << shift
      if (v > 255) damaged()
      data[i] = v
    }
  return { width, height, data }
}

export const maxScan = 100 * 1024

// A noisy scan may need fewer shades to fit. Use the same samples for
// the first comparison, the corner lists, and every later question.
export function scanView(gray: Gray) {
  const picture = pack(gray)
  if (picture.bits.length <= maxScan) {
    shelf.set(gray, { picture })
    return
  }
  const data = gray.data.slice()
  for (let shift = 1; shift <= 2; shift++) {
    for (let i = 0; i < data.length; i++) data[i] = Number(data[i]) >> 1
    const smaller = pack({ ...gray, data })
    if (smaller.bits.length > maxScan) continue
    for (let i = 0; i < data.length; i++) gray.data[i] = Number(data[i]) << shift
    shelf.set(gray, { picture: { ...smaller, shift } })
    return
  }
}

export function packedView(gray: Gray) {
  return shelf.get(gray)?.picture
}

type Kept = Entry['gray']

/** A small picture that stands in for a large one. `whole` gives the large one back, sample for sample. */
export function shelve(gray: Kept): Kept {
  if (gray.data.length <= 64 * 64) return gray
  const small = reduce(gray, 64)
  const { detail } = gray
  // The patches are 24 samples wide and lie below each other.
  const patches = detail && pack({ width: 24, height: detail.length / 24, data: detail })
  shelf.set(small, { picture: packedView(gray) ?? pack(gray), ...(patches ? { patches } : {}) })
  return small
}
export function whole(gray: Kept): Kept {
  const packed = shelf.get(gray)
  if (!packed || (packed.picture.width === gray.width && packed.picture.height === gray.height))
    return gray
  const { picture, patches } = packed
  return { ...unpack(picture), ...(patches ? { detail: unpack(patches).data } : {}) }
}
