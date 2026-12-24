import { fingerprint, side } from '../fingerprint.ts'
import type { DrawnPage } from '../picture.ts'
import type { CropOptions } from '../pipeline.ts'
import { IncrementalSha256, type Sha256 } from '../source-identity.ts'
import type { CitedPixels } from './types.ts'

/** Pixels that are kept to make one check. A larger part gets none. */
export const mostPixels = 2 ** 24

/** Three bytes for each pixel, without padding between the rows. */
export interface Rgb {
  readonly width: number
  readonly height: number
  readonly data: Uint8Array
}

/** A part of a drawn page. The page paints only the rows that are read. */
export async function readRgb(
  { dataset }: Pick<DrawnPage, 'dataset'>,
  { x, y, width, height }: CropOptions,
  signal?: AbortSignal,
): Promise<Rgb> {
  const data = new Uint8Array(3 * width * height)
  const bands = dataset.readPlane({
    displayAxes: ['x', 'y'],
    fixedIndices: [],
    x,
    y,
    width,
    height,
    ...(signal ? { signal } : {}),
  })
  for await (const band of bands) {
    const bytes = new Uint8Array(band.data.buffer, band.data.byteOffset, band.data.byteLength)
    for (let row = 0; row < band.height; row++)
      data.set(
        bytes.subarray(row * band.stride, row * band.stride + 3 * width),
        3 * width * (band.y - y + row),
      )
    band.release?.()
  }
  return { width, height, data }
}

/** A copy of a part. */
export function cropped({ data, width: across }: Rgb, { x, y, width, height }: CropOptions): Rgb {
  const part = new Uint8Array(3 * width * height)
  for (let row = 0; row < height; row++) {
    const from = 3 * ((y + row) * across + x)
    part.set(data.subarray(from, from + 3 * width), 3 * row * width)
  }
  return { width, height, data: part }
}

/** The mean of each cell of a grid of 32 by 32. Whole numbers give the same result everywhere. */
function reduced({ width, height, data }: Rgb) {
  const rgba = new Uint8Array(4 * side * side)
  for (let v = 0, to = 0; v < side; v++) {
    const top = Math.floor((v * height) / side)
    const bottom = Math.max(top + 1, Math.floor(((v + 1) * height) / side))
    for (let u = 0; u < side; u++, to += 4) {
      const left = Math.floor((u * width) / side)
      const right = Math.max(left + 1, Math.floor(((u + 1) * width) / side))
      let red = 0
      let green = 0
      let blue = 0
      for (let y = top; y < bottom; y++)
        for (let i = 3 * (y * width + left); i < 3 * (y * width + right); i += 3) {
          red += data[i] ?? 0
          green += data[i + 1] ?? 0
          blue += data[i + 2] ?? 0
        }
      const count = (right - left) * (bottom - top)
      rgba[to] = Math.round(red / count)
      rgba[to + 1] = Math.round(green / count)
      rgba[to + 2] = Math.round(blue / count)
      rgba[to + 3] = 255
    }
  }
  return rgba
}

export function pixelsOf(rgb: Rgb, sha256?: () => Sha256): CitedPixels {
  const hash = sha256?.() ?? new IncrementalSha256()
  hash.update(rgb.data)
  return { sha256: hash.digest(), fingerprint: fingerprint(reduced(rgb)) }
}

/** Whether every pixel has the same color. */
export function isEmpty({ data }: Rgb) {
  for (let i = 3; i < data.length; i++) if (data[i] !== data[i - 3]) return false
  return true
}
