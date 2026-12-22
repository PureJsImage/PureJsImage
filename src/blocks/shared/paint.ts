import type { EngineImage, Tile } from '../../engine/types.ts'
import type { Step } from '../step.ts'
import { type Markers, readWindow, scratch } from './window.ts'

/** Colors keep their channels. Values and masks are gray, and each numbered object has a color. */
export const shownChannels = ({ kind, channels }: Pick<EngineImage, 'kind' | 'channels'>) =>
  kind === 'color' ? (channels === 4 ? 4 : 3) : kind === 'labels' ? 3 : 1

/** A bright color for each number. Black is the background. */
function paintNumbers({ data, width, height, stride }: Tile, output: Uint8Array) {
  for (let row = 0, to = 0; row < height; row++)
    for (let x = 0; x < width; x++, to += 3) {
      const number = Number(data[row * stride + x])
      if (!number) continue
      // Neighbouring numbers get colors that are far apart.
      const mixed = Math.imul(number, 0x9e3779b1) >>> 0
      output[to] = 64 + ((mixed >>> 24) & 0xbf)
      output[to + 1] = 64 + ((mixed >>> 16) & 0xbf)
      output[to + 2] = 64 + ((mixed >>> 8) & 0xbf)
    }
}

/**
 * Turn samples into display bytes, row by row without gaps. `range` holds black and white of each
 * component. Missing samples are black.
 */
export function painter({ image, components }: Step) {
  const channels = shownChannels(image)
  const missing: readonly Markers[] = components.map((component) => component.missing)
  const plain = missing.every((markers) => !markers.length)
  const buffer = scratch()
  return (tile: Tile, range: Float64Array): Uint8Array => {
    const { width, height, stride, data } = tile
    const output = new Uint8Array(width * height * channels)
    if (image.kind === 'labels') {
      paintNumbers(tile, output)
      return output
    }
    const same = range.every((value, i) => value === (i % 2 ? 255 : 0))
    if (data instanceof Uint8Array && tile.channels === channels && plain && same) {
      const row = width * channels
      for (let y = 0; y < height; y++)
        output.set(data.subarray(y * stride, y * stride + row), y * row)
      return output
    }
    for (let channel = 0; channel < channels; channel++) {
      const reading = { channel, missing: missing[channel] ?? [] }
      const { samples } = readWindow(tile, tile, reading, 0, 0, buffer)
      const black = range[2 * channel] ?? 0
      const scale = 255 / ((range[2 * channel + 1] ?? 1) - black)
      for (let i = 0, to = channel; i < samples.length; i++, to += channels) {
        const value = samples[i] ?? 0
        output[to] = Number.isNaN(value)
          ? 0
          : Math.max(0, Math.min(255, Math.round((value - black) * scale)))
      }
    }
    return output
  }
}
