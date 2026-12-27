import { invalidInput, limitExceeded } from '../errors.ts'
import type { CropOptions } from '../pipeline.ts'
import type { RawPixels } from '../raw-output.ts'

export interface SheetCell {
  readonly cell: number
  readonly area: Readonly<CropOptions>
}

/** One fixed output canvas. Copy one fitted panel at a time, then drop the panel. */
export function sheetGrid(count: number, width: number, height: number, maxBytes: number) {
  const columns = Math.ceil(Math.sqrt(count))
  const rows = Math.ceil(count / columns)
  const w = Math.floor(width / columns)
  const h = Math.floor(height / rows)
  if (!Number.isSafeInteger(count) || count < 1 || count > 16 || w < 4 || h < 4)
    throw invalidInput('Choose up to sixteen cells and a larger sheet size')
  if (width * height * 3 > maxBytes)
    throw limitExceeded('Choose a smaller sheet to fit maxWorkingBytes')
  const data = new Uint8Array(width * height * 3).fill(30)
  function place(cell: number, pixels?: RawPixels, damaged = false): SheetCell {
    const left = (cell % columns) * w
    const top = Math.floor(cell / columns) * h
    if (damaged) {
      for (let row = 0; row < h; row++) {
        const start = ((top + row) * width + left) * 3
        if (row === 0 || row === h - 1) {
          for (let i = start; i < start + w * 3; i += 3) data[i] = 248
        } else {
          data[start] = 248
          data[start + (w - 1) * 3] = 248
        }
      }
    }
    if (!pixels) {
      // Red cross for an unavailable member. Exact reason travels in the map.
      for (let y = 1; y < h - 1; y++) {
        const x = Math.floor((y * w) / h)
        data[((top + y) * width + left + x) * 3] = 248
        data[((top + y) * width + left + w - 1 - x) * 3] = 248
      }
      return { cell, area: { x: left, y: top, width: w, height: h } }
    }
    if (pixels.format !== 'rgb8' || pixels.width > w || pixels.height > h)
      throw invalidInput('Invalid contact sheet panel')
    const x = left + Math.floor((w - pixels.width) / 2)
    const y = top + Math.floor((h - pixels.height) / 2)
    for (let row = 0; row < pixels.height; row++) {
      const start = row * pixels.stride
      data.set(pixels.data.subarray(start, start + pixels.width * 3), ((y + row) * width + x) * 3)
    }
    return { cell, area: { x, y, width: pixels.width, height: pixels.height } }
  }
  return { width, height, data, bounds: { width: w - 2, height: h - 2 }, place }
}
