import type { Area, Tile } from '../../engine/types.ts'
import { invalidInput } from '../../errors.ts'
import { rec709Luma } from '../../luma.ts'
import type { SvgClip } from '../../svg/raster.ts'
import { advance, glyph, letterOf, lineHeight } from './letters.ts'

export const rgb = (color: string) => Number.parseInt(color.slice(1), 16)
export const contrast = (color: number) =>
  rec709Luma(color >> 16, (color >> 8) & 255, color & 255) > 128 ? 0 : 0xffffff

/** Paint the part of a rectangle or letter inside the current tile. */
export function draw(tile: Tile, box: Area, color: number, mask?: Uint8Array) {
  const left = Math.max(tile.x, box.x),
    right = Math.min(tile.x + tile.width, box.x + box.width)
  const top = Math.max(tile.y, box.y),
    bottom = Math.min(tile.y + tile.height, box.y + box.height)
  if (left >= right || top >= bottom) return
  const { data } = tile
  const r = color >> 16,
    g = (color >> 8) & 255,
    b = color & 255
  for (let y = top; y < bottom; y++) {
    let to = (y - tile.y) * tile.stride + 3 * (left - tile.x)
    if (!mask) {
      for (let x = left; x < right; x++, to += 3) {
        data[to] = r
        data[to + 1] = g
        data[to + 2] = b
      }
      continue
    }
    let from = (y - box.y) * box.width + left - box.x
    for (let x = left; x < right; x++, to += 3) {
      const a = mask[from++] ?? 0
      const rest = 255 - a
      data[to] = Math.round((r * a + Number(data[to]) * rest) / 255)
      data[to + 1] = Math.round((g * a + Number(data[to + 1]) * rest) / 255)
      data[to + 2] = Math.round((b * a + Number(data[to + 2]) * rest) / 255)
    }
  }
}

export const letterSize = (width: number, height: number) =>
  Math.max(10, Math.min(128, Math.round(Math.min(width, height) / 30)))

/** All labels in a montage share the same letters. */
export function labels() {
  const cache = new Map<string, SvgClip>()
  return (text: string, width: number, height: number, preferred: number, minimum = 8) => {
    if (!text.trim() || text.length > 256) throw invalidInput('Use a label of 1 to 256 characters.')
    const chars = Array.from(text, (char) => {
      const letter = letterOf(char)
      if (!letter)
        throw invalidInput(
          `Cannot draw ${JSON.stringify(char)}. Use Latin letters, digits or common punctuation.`,
        )
      return { char, letter }
    })
    const units = chars.reduce((sum, { letter }) => sum + advance(letter, 1), 0)
    const fits = (size: number) => Math.ceil(size * units) <= width && lineHeight(size) <= height
    let size = preferred
    while (size > minimum && !fits(size)) size--
    if (!fits(size))
      throw invalidInput(
        `"${text}" does not fit. Use a shorter label, smaller letters or a larger picture.`,
      )
    const line = Math.ceil(size * units)
    return {
      width: line,
      height: lineHeight(size),
      size,
      paint(tile: Tile, x: number, y: number, color: number) {
        if (
          y >= tile.y + tile.height ||
          y + lineHeight(size) <= tile.y ||
          x >= tile.x + tile.width ||
          x + line <= tile.x
        )
          return
        let offset = 0
        for (const { char, letter } of chars) {
          const left = x + Math.round(offset)
          offset += advance(letter, size)
          if (!letter.strokes.length || left >= tile.x + tile.width || x + offset < tile.x) continue
          const key = size + char
          const made = cache.get(key) ?? glyph(letter, size)
          if (!made) continue
          cache.set(key, made)
          draw(
            tile,
            { x: left + made.left, y: y + made.top, width: made.width, height: made.height },
            color,
            made.mask,
          )
        }
      },
    }
  }
}
