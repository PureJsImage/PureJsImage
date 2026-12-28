import type { Area } from '../engine/types.ts'

/**
 * How much of each pixel a shape covers, row by row, without the empty pixels. A row is a list of
 * runs: the empty pixels before the run, how many pixels it has, and one byte for each of them. A
 * run of full pixels needs no bytes.
 */
export interface Cover {
  readonly y: number
  /** Where the first pixel of each row is counted from. */
  readonly x: number
  /** Where each row starts in the data, and the end of the last one. */
  readonly rows: Int32Array
  readonly data: Uint8Array
}

/** A larger gap than this takes three more bytes. */
export const longGap = 255
export const mostRun = 127
/** Marks a run of full pixels. */
export const full = 128

/** Write the pixels of a box, and in `from` and `to` the columns of each row with any cover. */
export function unpack(
  { x, y, rows, data }: Cover,
  box: Area,
  mask: Uint8Array,
  from: Int32Array,
  to: Int32Array,
) {
  const { width } = box
  mask.fill(0, 0, width * box.height)
  for (let j = 0; j < box.height; j++) {
    const row = box.y + j - y
    const end = Number(rows[row + 1])
    let first = width,
      last = 0,
      k = x - box.x
    for (let p = Number(rows[row]); p < end && k < width; ) {
      let gap = Number(data[p++])
      if (gap === longGap) {
        gap = (Number(data[p]) << 16) | (Number(data[p + 1]) << 8) | Number(data[p + 2])
        p += 3
      }
      const size = Number(data[p++])
      const count = size & mostRun
      k += gap
      const a = Math.max(0, k),
        b = Math.min(width, k + count)
      if (a < b) {
        const at = j * width
        if (size & full) mask.fill(255, at + a, at + b)
        else for (let i = a; i < b; i++) mask[at + i] = Number(data[p + i - k])
        first = Math.min(first, a)
        last = b
      }
      if (!(size & full)) p += count
      k += count
    }
    from[j] = first
    to[j] = last
  }
}
