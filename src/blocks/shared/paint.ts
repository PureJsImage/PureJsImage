import type { Tile } from '../../engine/types.ts'
import type { OutputOptions } from '../../programs/types.ts'
import { colors, type Range, type Step } from '../step.ts'
import { type Markers, readWindow, scratch } from './window.ts'

/** How values become colors. */
export interface Look {
  /** Three bytes for each of 256 grays. */
  readonly palette?: Uint8Array
  /** Color of missing samples, and black without it. */
  readonly background?: OutputOptions['background']
}

/** Counted while painting. */
export interface Painted {
  present: number
  missing: number
  /** Samples below black or above white. */
  clipped: number
}

/** `#ff8000` as three bytes. */
const colorOf = (text: string) => {
  const value = Number.parseInt(text.slice(1), 16)
  return [value >> 16, (value >> 8) & 255, value & 255] as const
}

/** One value for each pixel, with an opacity next to it. */
const hasOpacity = (step: Step) =>
  step.image.kind === 'values' && step.components.length === 2 && colors(step).length === 1

/** Colors keep their channels. Values and masks are gray, and each numbered object has a color. */
export const shownChannels = (step: Step, { palette, background = '#000000' }: Look = {}) => {
  const { kind, channels } = step.image
  if (kind === 'color') return channels === 4 ? 4 : 3
  if (hasOpacity(step)) return 4
  const [red, green, blue] = colorOf(background)
  return kind === 'labels' || palette || red !== green || red !== blue ? 3 : 1
}

/** Drawn in gray between a black and a white value. */
export const isGray = ({ image: { kind } }: Step) => kind === 'values' || kind === 'mask'

/** The values that become black and white. In some files 0 is white. */
export const blackAndWhite = ({ components }: Step, low: number, high: number): Range =>
  components[0]?.whiteIsZero ? [high, low] : [low, high]

/** A bright color for each number. Zero is the background. */
function paintNumbers({ data, width, height, stride }: Tile, output: Uint8Array, missing: Markers) {
  for (let row = 0, to = 0; row < height; row++)
    for (let x = 0; x < width; x++, to += 3) {
      const value = data[row * stride + x]
      if (!value || (missing.length && missing.includes(value))) continue
      // Mix both halves before converting a label to a 32-bit color key.
      const number =
        typeof value === 'bigint' ? Number(BigInt.asUintN(32, value ^ (value >> 32n))) : value
      // Neighbouring numbers get colors that are far apart.
      const mixed = Math.imul(number, 0x9e3779b1) >>> 0
      output[to] = 64 + ((mixed >>> 24) & 0xbf)
      output[to + 1] = 64 + ((mixed >>> 16) & 0xbf)
      output[to + 2] = 64 + ((mixed >>> 8) & 0xbf)
    }
}

/**
 * Turn samples into display bytes, row by row without gaps. `range` holds black and white of each
 * component, or white and black in a file where 0 is white.
 */
export function painter(step: Step, look: Look = {}, contentOf?: Step['grayContent']) {
  const { image, components, window } = step
  const channels = shownChannels(step, look)
  // The marker of a file is a value, and an opacity can have the same number.
  const missing: readonly Markers[] = components.map(({ kind, missing }) =>
    kind === 'alpha' ? [] : missing,
  )
  const plain =
    missing.every((markers) => !markers.length) &&
    !window?.curve &&
    !components.some((item) => item.whiteIsZero || item.grayCurve)
  const { palette } = look
  const behind = colorOf(look.background ?? '#000000')
  const buffer = scratch()

  /**
   * One component as bytes, every `step` bytes from `first`. A missing sample gets `empty`. The
   * answer holds the samples, or nothing when none can be missing.
   */
  function shade(
    tile: Tile,
    channel: number,
    range: Float64Array,
    output: Uint8Array,
    first: number,
    step: number,
    empty: number,
    counts: Painted | undefined,
  ) {
    const { data, width, height, stride, channels: apart } = tile
    const low = range[2 * channel] ?? 0
    const high = range[2 * channel + 1] ?? 1
    // The colors of a palette follow the numbers.
    const reversed = !palette && components[channel]?.whiteIsZero
    const black = reversed ? high : low
    const own = channel ? undefined : window?.curve
    const curve = palette ? undefined : (own ?? components[channel]?.grayCurve)
    const last = curve ? curve.length - 1 : 255
    const scale = last / (reversed ? low - high : high - low)
    const shown = (value: number) => {
      const shade = Math.max(0, Math.min(last, Math.round((value - black) * scale)))
      return curve?.[shade] ?? shade
    }
    if (data instanceof Uint8Array && !missing[channel]?.length) {
      const shades = Uint8Array.from({ length: 256 }, (_, value) => shown(value))
      let clipped = 0
      for (let row = 0, to = first; row < height; row++)
        for (let x = 0, from = row * stride + channel; x < width; x++, from += apart, to += step) {
          const value = data[from] ?? 0
          if (value < low || value > high) clipped++
          output[to] = shades[value] ?? 0
        }
      if (counts) {
        counts.present += width * height
        counts.clipped += clipped
      }
      return undefined
    }
    const reading = { channel, missing: missing[channel] ?? [] }
    const { samples } = readWindow(tile, tile, reading, 0, 0, buffer)
    let present = 0
    let clipped = 0
    for (let i = 0, to = first; i < samples.length; i++, to += step) {
      const value = samples[i] ?? 0
      if (Number.isNaN(value)) {
        output[to] = empty
        continue
      }
      present++
      if (value < low || value > high) clipped++
      output[to] = shown(value)
    }
    if (counts) {
      counts.present += present
      counts.missing += samples.length - present
      counts.clipped += clipped
    }
    return samples
  }

  /** Give each gray its color, and each missing sample the background. */
  function color(gray: Uint8Array, samples: Float64Array | undefined, output: Uint8Array) {
    const [red, green, blue] = behind
    for (let i = 0, to = 0; i < gray.length; i++, to += channels) {
      const value = gray[i] ?? 0
      if (samples && Number.isNaN(samples[i])) {
        output[to] = red
        output[to + 1] = green
        output[to + 2] = blue
        continue
      }
      output[to] = palette ? (palette[3 * value] ?? 0) : value
      output[to + 1] = palette ? (palette[3 * value + 1] ?? 0) : value
      output[to + 2] = palette ? (palette[3 * value + 2] ?? 0) : value
    }
  }

  return (tile: Tile, range: Float64Array, counts?: Painted): Uint8Array => {
    const { width, height, stride, data } = tile
    const output = new Uint8Array(width * height * channels)
    if (image.kind === 'labels') {
      paintNumbers(tile, output, missing[0] ?? [])
      return output
    }
    if (image.kind !== 'color' && channels > 1) {
      const gray = new Uint8Array(width * height)
      color(gray, shade(tile, 0, range, gray, 0, 1, 0, counts), output)
      if (channels === 4) shade(tile, 1, range, output, 3, 4, 0, undefined)
      return output
    }
    const same = range.every((value, i) => value === (i % 2 ? 255 : 0))
    if (data instanceof Uint8Array && tile.channels === channels && plain && same) {
      const row = width * channels
      for (let y = 0; y < height; y++)
        output.set(data.subarray(y * stride, y * stride + row), y * row)
      if (counts) counts.present += width * height * channels
      return output
    }
    if (counts && contentOf) {
      // Count each gray sample once. Use the output as scratch for the gray pass.
      // The channels below overwrite it with the full tile, including the border.
      shade(contentOf(tile), 0, range, output, 0, 1, 0, counts)
      counts = undefined
    }
    for (let channel = 0; channel < channels; channel++)
      shade(tile, channel, range, output, channel, channels, behind[channel] ?? 255, counts)
    return output
  }
}
