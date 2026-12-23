import type { Entry } from './types.ts'

// Eight rows of eight 24 by 24 patches cost 36 KiB. Keep them only
// while comparing pictures. The disk index holds no patches.
export function patchRow(y: number, height: number) {
  const band = Math.floor((y * 8) / height)
  const offset = y - Math.floor(((band + 0.5) * height) / 8) + 12
  return offset < 0 || offset >= 24 ? -1 : band * 8 * 576 + offset * 24
}

function correlation(a: Uint8Array, b: Uint8Array, start: number, shift: number) {
  let x = 0,
    y = 0,
    xx = 0,
    yy = 0,
    xy = 0
  for (let row = 4; row < 20; row++) {
    for (let i = start + row * 24 + 4, end = i + 16; i < end; i++) {
      const u = Number(a[i]),
        v = Number(b[i + shift])
      x += u
      y += v
      xx += u * u
      yy += v * v
      xy += u * v
    }
  }
  const p = xx - (x * x) / 256,
    q = yy - (y * y) / 256
  if (p < 256 * 36 || q < 256 * 36) return NaN
  return (xy - (x * y) / 256) / Math.sqrt(p * q)
}

export function separate(a: Entry, b: Entry) {
  const x = a.facts,
    y = b.facts
  if (x.originalDate && y.originalDate && x.originalDate !== y.originalDate)
    return 'The camera recorded different original dates.'
  if (x.imageNumber !== undefined && y.imageNumber !== undefined && x.imageNumber !== y.imageNumber)
    return 'The camera recorded different image numbers.'
  if (x.format === 'dng' && y.format === x.format && (x.width !== y.width || x.height !== y.height))
    return 'The raw pictures have different dimensions. Check the original exposures.'
  const p = a.gray.detail,
    q = b.gray.detail
  if (!p || !q || x.width !== y.width || x.height !== y.height || x.reduced !== y.reduced) return
  let textured = 0,
    poor = 0,
    moved = 0
  const shifts = new Map<number, number>()
  for (let start = 0; start < p.length; start += 576) {
    const center = correlation(p, q, start, 0)
    if (!Number.isFinite(center)) continue
    textured++
    if (center >= 0.9) continue
    if (center < 0.55) poor++
    let best = center,
      offset = 0
    for (let dy = -3; dy <= 3; dy++)
      for (let dx = -3; dx <= 3; dx++) {
        const shift = dy * 24 + dx
        const score = correlation(p, q, start, shift)
        if (score > best) {
          best = score
          offset = shift
        }
      }
    if (best > 0.8 && best > center + 0.12) {
      moved++
      shifts.set(offset, (shifts.get(offset) ?? 0) + 1)
    }
  }
  if (moved >= 4 && moved - Math.max(...shifts.values()) >= 2)
    return 'Details shifted by different amounts across the picture.'
  if (poor >= 4 && poor >= textured * 0.25)
    return 'Fine details disagree in several parts of the picture.'
}
