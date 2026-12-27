import type { Gray } from '../pdf-pages/marks.ts'

/** Rows of a picture, from the first to the one after the last. */
export interface Strip {
  readonly from: number
  readonly to: number
}
const share = 0.25
/** JPEG files change flat areas a little. */
const same = 14

/**
 * Microscopes print a caption on a strip of one color below or above the picture. A program that reads
 * the whole picture often misses it.
 */
function strip({ data, width, height }: Gray, last: boolean): Strip | undefined {
  const most = Math.floor(height * share)
  const row = (n: number) => (last ? height - 1 - n : n) * width
  // The first rows can hold a frame. Take the color that most pixels of the first ten rows have.
  const counts = new Uint32Array(256)
  for (let n = 0; n < Math.min(10, most); n++)
    for (let x = 0, i = row(n); x < width; x++, i++) {
      const value = data[i] ?? 0
      counts[value] = Number(counts[value]) + 1
    }
  let paper = 0
  for (const [value, count] of counts.entries()) if (count > (counts[paper] ?? 0)) paper = value
  let ink = 0,
    end = 0
  for (let n = 0; n <= most; n++) {
    let other = 0
    for (let x = 0, i = row(n); x < width; x++, i++)
      if (Math.abs((data[i] ?? 0) - paper) > same) other++
    if (other > width / 2) break
    if (other > 2) ink++
    end = n + 1
  }
  if (end > most || end < 12 || ink < 6) return
  return last ? { from: height - end, to: height } : { from: 0, to: end }
}

/** One strip of ink on white paper, separated from the picture by a clear gap. */
function separated({ data, width, height }: Gray): Strip | undefined {
  let ink = false,
    gap = 0
  for (let y = height - 1; y > height * (1 - share); y--) {
    let dark = 0
    for (let x = 0, i = y * width; x < width; x++, i++) if ((data[i] ?? 255) < 205) dark++
    if (dark > 2) {
      if (dark > width / 2) return
      ink = true
      gap = 0
    } else if (ink && ++gap >= 10) return { from: y, to: height }
  }
}

export function captions(gray: Gray): readonly Strip[] {
  const below = strip(gray, true) ?? separated(gray)
  const above = strip(gray, false)
  return [above, below].filter((one) => one !== undefined)
}

/** The strip alone, at twice its size when it is small. Programs read letters of 30 pixels best. */
export function cut({ data, width }: Gray, { from, to }: Strip): Gray & { readonly scale: number } {
  const height = to - from
  const part = data.subarray(from * width, to * width)
  if (height > 120) return { data: part, width, height, scale: 1 }
  const out = new Uint8Array(4 * width * height)
  for (let y = 0, o = 0; y < 2 * height; y++) {
    const a = (y >> 1) * width
    const b = y & 1 && y < 2 * height - 1 ? a + width : a
    for (let x = 0; x < width; x++) {
      const here = Number(part[a + x]) + Number(part[b + x])
      const z = x < width - 1 ? x + 1 : x
      out[o++] = here >> 1
      out[o++] = (here + Number(part[a + z]) + Number(part[b + z])) >> 2
    }
  }
  return { data: out, width: 2 * width, height: 2 * height, scale: 2 }
}
