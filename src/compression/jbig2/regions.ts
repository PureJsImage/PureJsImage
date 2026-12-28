import { atOnce } from '../../turns.ts'
import { decodeCcittGroup4 } from '../ccitt.ts'
import { Bitmap, type Budget, bad, bound, type Input, type MQ } from './core.ts'

export function offsets(r: Input, n: number) {
  const a = new Int16Array(n * 2)
  for (let i = 0; i < a.length; i++) a[i] = r.signed()
  return a
}
export function mmr(b: Budget, w: number, h: number, data: Uint8Array, planes?: Input) {
  const image = new Bitmap(b, w, h)
  b.spend(w * h)
  b.reserve(8 * (w + 2))
  const plane = { output: image.data, consumed: 0 }
  decodeCcittGroup4(data, w, h, image.stride, 1, false, plane)
  if (planes) {
    planes.pos += Math.floor(plane.consumed / 8)
    planes.bit = plane.consumed & 7
    if (planes.bits(24) !== 0x1001) bad('a missing halftone plane marker')
    planes.align()
  }
  return image
}

// With the usual template 0 offsets the three runs of neighbors are
// contiguous. Shift all three together. Only the incoming bits at
// positions 0, 4 and 11 need to change. Padding beyond a row is white.
function* standardSymbols(mq: MQ, c: Uint8Array, out: Bitmap) {
  const { w, h, stride, data } = out
  for (let y = 0; y < h; y++) {
    if (y % 64 === 63) yield
    const start = y * stride
    let mid = y ? (data[start - stride] ?? 0) : 0
    let high = y > 1 ? (data[start - 2 * stride] ?? 0) : 0
    let context = ((mid >> 5) << 4) | ((high >> 6) << 11)
    let left = 0
    for (let j = 0; j < stride; j++) {
      const next = start + j + 1
      mid = ((mid & 255) << 8) | (y && j + 1 < stride ? (data[next - stride] ?? 0) : 0)
      high = ((high & 255) << 8) | (y > 1 && j + 1 < stride ? (data[next - 2 * stride] ?? 0) : 0)
      let byte = 0
      const count = Math.min(8, w - 8 * j)
      for (let i = 0; i < count; i++) {
        context =
          ((context << 1) & 0xf7ee) |
          left |
          ((mid >> (8 - i)) & 16) |
          (((high >> (13 - i)) & 1) << 11)
        left = mq.read(c, context)
        byte = (byte << 1) | left
      }
      data[start + j] = byte << (8 - count)
    }
  }
  return out
}

// Figures 3 to 6. The low bits are the pixels immediately to the left.
// Shift the fixed rows one bit at a time, then insert the adaptive pixels.
export function* genericSteps(
  b: Budget,
  mq: MQ,
  c: Uint8Array,
  w: number,
  h: number,
  t: number,
  a: Int16Array,
  typical = false,
  skip?: Bitmap,
  page?: Bitmap,
): Generator<undefined, Bitmap> {
  const out = page ?? new Bitmap(b, w, h)
  b.spend(w * h)
  const ltp = [0x9b25, 0x0795, 0xe5, 0x195][t] ?? bad()
  const bits = t === 0 ? 4 : t === 1 ? 3 : t === 2 ? 2 : 4
  const middle = t === 0 ? 7 : t === 1 ? 6 : t === 2 ? 5 : 6
  const mMask = (1 << (middle - (t === 0 ? 2 : 1))) - 1
  const highMask = t === 0 ? 7 : t === 1 ? 15 : t === 2 ? 7 : 0
  const highX = t === 1 ? 2 : 1
  const ax = a[0] ?? 0,
    ay = a[1] ?? 0,
    bx = a[2] ?? 0,
    by = a[3] ?? 0,
    cx = a[4] ?? 0,
    cy = a[5] ?? 0,
    dx = a[6] ?? 0,
    dy = a[7] ?? 0
  if (
    !t &&
    !typical &&
    !skip &&
    ax === 3 &&
    ay === -1 &&
    bx === -3 &&
    by === -1 &&
    cx === 2 &&
    cy === -2 &&
    dx === -2 &&
    dy === -2
  )
    return yield* standardSymbols(mq, c, out)
  bound(!page)
  for (let i = 0; i < a.length; i += 2) {
    const y = a[i + 1] ?? 0
    if (y > 0 || (!y && (a[i] ?? 0) >= 0)) bad('an adaptive pixel after the current pixel')
  }
  let copy = 0
  for (let y = 0; y < h; y++) {
    if (y % 64 === 63) yield
    if (typical) copy ^= mq.read(c, ltp)
    if (copy) {
      if (y) out.data.copyWithin(y * out.stride, (y - 1) * out.stride, y * out.stride)
      continue
    }
    let left = 0,
      mid = 0,
      high = 0
    for (let x = 0; x < (t <= 1 ? 2 : 1); x++) mid = mid * 2 + out.get(x, y - 1)
    for (let x = 0; x < highX; x++) high = high * 2 + out.get(x, y - 2)
    for (let x = 0; x < w; x++) {
      mid = ((mid << 1) | out.get(x + (t <= 1 ? 2 : 1), y - 1)) & mMask
      high = ((high << 1) | out.get(x + highX, y - 2)) & highMask
      let context = left | (out.get(x + ax, y + ay) << bits) | (mid << (bits + 1))
      if (!t)
        context |=
          (out.get(x + bx, y + by) << 10) |
          (out.get(x + cx, y + cy) << 11) |
          (high << 12) |
          (out.get(x + dx, y + dy) << 15)
      else context |= high << (bits + middle)
      const value = skip?.get(x, y) ? 0 : mq.read(c, context)
      if (value) out.set(x, y)
      left = ((left << 1) | value) & ((1 << bits) - 1)
    }
  }
  return out
}

export const generic = (...input: Parameters<typeof genericSteps>) => atOnce(genericSteps(...input))

export function* refineSteps(
  b: Budget,
  mq: MQ,
  c: Uint8Array,
  w: number,
  h: number,
  t: number,
  a: Int16Array,
  ref: Bitmap,
  dx: number,
  dy: number,
  typical = false,
): Generator<undefined, Bitmap> {
  const out = new Bitmap(b, w, h)
  // Each pixel reads up to 13 others.
  b.spend(3 * w * h)
  const ax = a[0] ?? -1,
    ay = a[1] ?? -1,
    bx = a[2] ?? -1,
    by = a[3] ?? -1
  if (ay > 0 || (!ay && ax >= 0)) bad('an invalid refinement offset')
  let predict = 0
  for (let y = 0; y < h; y++) {
    if (y % 64 === 63) yield
    if (typical) predict ^= mq.read(c, t ? 0x80 : 0x100)
    for (let x = 0; x < w; x++) {
      const u = x - dx,
        v = y - dy
      const above = ref.get(u - 1, v - 1) * 4 + ref.get(u, v - 1) * 2 + ref.get(u + 1, v - 1)
      const here = ref.get(u - 1, v) * 4 + ref.get(u, v) * 2 + ref.get(u + 1, v)
      const below = ref.get(u - 1, v + 1) * 4 + ref.get(u, v + 1) * 2 + ref.get(u + 1, v + 1)
      if (predict && above === here && here === below && (here === 0 || here === 7)) {
        if (here) out.set(x, y)
        continue
      }
      const previous =
        out.get(x + ax, y + ay) * 8 +
        out.get(x, y - 1) * 4 +
        out.get(x + 1, y - 1) * 2 +
        out.get(x - 1, y)
      const reference = t
        ? ((above & 2) << 4) | (here << 2) | (below & 3)
        : (ref.get(u + bx, v + by) << 8) | ((above & 3) << 6) | (here << 3) | below
      if (mq.read(c, (reference << 4) | previous)) out.set(x, y)
    }
  }
  return out
}
export const refine = (...input: Parameters<typeof refineSteps>) => atOnce(refineSteps(...input))
