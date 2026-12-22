import type { Tile } from '../../engine/types.ts'
import { invalidInput } from '../../errors.ts'
import { colors, given, type Step } from '../step.ts'
import { painter, shownChannels } from './paint.ts'

/** Copy the displayed colors of a tile into a picture at the given offset. */
export function panel(step: Step, background = 0) {
  if (step.image.kind === 'values' && colors(step).length !== 1)
    throw invalidInput('This image has several values per pixel. Use component or merge first.')
  const paint = painter(step)
  const channels = shownChannels(step)
  const r = background >> 16,
    g = (background >> 8) & 255,
    b = background & 255
  return (tile: Tile, levels: unknown, output: Tile, x = 0, y = 0) => {
    const shown = paint(tile, given(levels, Float64Array))
    if (!(output.data instanceof Uint8Array)) throw invalidInput('A picture needs bytes.')
    const data = output.data
    for (let row = 0, from = 0; row < tile.height; row++) {
      let to = (tile.y + y - output.y + row) * output.stride + 3 * (tile.x + x - output.x)
      if (channels === 3) {
        const end = from + 3 * tile.width
        data.set(shown.subarray(from, end), to)
        from = end
      } else if (channels === 1) {
        for (let i = 0; i < tile.width; i++, to += 3)
          data[to] = data[to + 1] = data[to + 2] = shown[from++] ?? 0
      } else {
        for (let i = 0; i < tile.width; i++, to += 3, from += 4) {
          const a = (shown[from + 3] ?? 0) / 255
          data[to] = Math.round((shown[from] ?? 0) * a + r * (1 - a))
          data[to + 1] = Math.round((shown[from + 1] ?? 0) * a + g * (1 - a))
          data[to + 2] = Math.round((shown[from + 2] ?? 0) * a + b * (1 - a))
        }
      }
    }
  }
}
