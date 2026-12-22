import type { Area, Tile } from '../../engine/types.ts'

export interface Turn {
  readonly swap: boolean
  readonly flipX: boolean
  readonly flipY: boolean
}

/** Write stored pixels as they are shown. `stored` holds exactly the pixels of `area`. */
export function orient(stored: Tile, { width, height }: Area, turn: Turn, output: Uint8Array) {
  const { data, channels } = stored
  const size = channels * data.BYTES_PER_ELEMENT
  const input = new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
  const row = stored.stride * data.BYTES_PER_ELEMENT
  // Bytes from one shown pixel to the next one, and from one shown row to the next one.
  const across = (turn.swap ? row : size) * (turn.flipX ? -1 : 1)
  const down = (turn.swap ? size : row) * (turn.flipY ? -1 : 1)
  const start = (turn.flipX ? -across * (width - 1) : 0) + (turn.flipY ? -down * (height - 1) : 0)
  if (across === size) {
    for (let y = 0; y < height; y++) {
      const from = start + y * down
      output.set(input.subarray(from, from + width * size), y * width * size)
    }
    return
  }
  // Small squares, so that a turned picture is not read across the whole memory for every pixel.
  const side = 64
  for (let top = 0; top < height; top += side)
    for (let left = 0; left < width; left += side)
      for (let y = top; y < Math.min(height, top + side); y++) {
        let from = start + y * down + left * across
        let to = (y * width + left) * size
        const end = (y * width + Math.min(width, left + side)) * size
        for (; to < end; from += across, to += size)
          for (let b = 0; b < size; b++) output[to + b] = input[from + b] ?? 0
      }
}
