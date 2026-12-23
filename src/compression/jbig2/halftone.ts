import { arithmetic, Bitmap, type Budget, bad, bound, type Input } from './core.ts'
import { generic, mmr } from './regions.ts'

export interface Patterns {
  tiles: Bitmap[]
}
export function patterns(b: Budget, r: Input): Patterns {
  const f = r.byte(),
    w = r.byte(),
    h = r.byte(),
    count = r.u32() + 1
  const t = (f >> 1) & 3
  if (f & 248 || !w || !h) bad('invalid pattern parameters')
  b.symbols -= count
  b.area -= w * h * count
  bound(b.symbols >= 0 && b.area >= 0)
  const data = r.rest()
  const a = new Int16Array(t ? [-w, 0] : [-w, 0, -3, -1, 2, -2, -2, -2])
  b.reserve(65536)
  const sheet =
    f & 1
      ? mmr(b, w * count, h, data)
      : generic(b, arithmetic(data), new Uint8Array(65536), w * count, h, t, a)
  const tiles: Bitmap[] = []
  for (let i = 0; i < count; i++) {
    const tile = new Bitmap(b, w, h)
    tile.draw(b, sheet, -i * w, 0, 4)
    tiles.push(tile)
  }
  return { tiles }
}

export function halftone(b: Budget, r: Input, w: number, h: number, { tiles }: Patterns) {
  const f = r.byte(),
    t = (f >> 1) & 3,
    op = (f >> 4) & 7
  const cols = r.u32(),
    rows = r.u32(),
    gx = r.u32() | 0,
    gy = r.u32() | 0,
    rx = r.u16(),
    ry = r.u16()
  const first = tiles[0] ?? bad()
  if (!cols || !rows || op > 4 || (f & 1 && f & 14)) bad('invalid halftone parameters')
  const out = new Bitmap(b, w, h, f >> 7)
  bound(cols <= 100000 && rows <= 100000 && cols * rows <= 8_000_000)
  b.spend(cols * rows * 4)
  const skip = f & 8 ? new Bitmap(b, cols, rows) : undefined
  // Grid coordinates have eight fractional bits. Keep the products
  // as numbers until after division so large rotations cannot wrap.
  if (skip)
    for (let i = 0; i < rows; i++)
      for (let j = 0; j < cols; j++) {
        const x = Math.floor((gx + i * ry + j * rx) / 256),
          y = Math.floor((gy + i * rx - j * ry) / 256)
        if (x + first.w <= 0 || x >= w || y + first.h <= 0 || y >= h) skip.set(j, i)
      }
  const bits = Math.ceil(Math.log2(tiles.length))
  b.reserve(65536 + 2 * cols * rows)
  const indexes = new Uint16Array(cols * rows)
  const mq = f & 1 || bits === 0 ? undefined : arithmetic(r.rest())
  const contexts = new Uint8Array(65536)
  const a = new Int16Array(t ? [t === 1 ? 3 : 2, -1] : [3, -1, -3, -1, 2, -2, -2, -2])
  for (let k = bits - 1; k >= 0; k--) {
    const plane = mq
      ? generic(b, mq, contexts, cols, rows, t, a, false, skip)
      : mmr(b, cols, rows, r.data.subarray(r.pos), r)
    let index = 0
    for (let i = 0; i < rows; i++)
      for (let j = 0; j < cols; j++, index++) {
        const prev = indexes[index] ?? 0
        indexes[index] = prev * 2 + ((prev & 1) ^ plane.get(j, i))
      }
  }
  let index = 0
  for (let i = 0; i < rows; i++)
    for (let j = 0; j < cols; j++, index++) {
      const x = Math.floor((gx + i * ry + j * rx) / 256),
        y = Math.floor((gy + i * rx - j * ry) / 256)
      const tile = tiles[indexes[index] ?? 0] ?? bad('an unknown halftone pattern')
      out.draw(b, tile, x, y, op)
    }
  return out
}
