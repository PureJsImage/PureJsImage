import { checkedBackground } from '../../canvas-color.ts'
import { change } from '../../convert/report.ts'
import type { EngineValue, Tile } from '../../engine/types.ts'
import { invalidInput, limitExceeded } from '../../errors.ts'
import type { CropOptions } from '../../pipeline.ts'
import type { Change } from '../../programs/types.ts'
import { readWindow, scratch } from '../shared/window.ts'
import { count, percent, short } from '../shared/words.ts'
import {
  type Context,
  colors,
  isWide,
  ownValue,
  type Step,
  sourceArea,
  wholeArea,
} from '../step.ts'
import type { ModelOptions } from './model-options.ts'

/** The numbers of one image, in the order that a model takes. */
export interface ModelNumbers {
  readonly data: Float32Array | Uint8Array
  /** Length of each axis, in the order of `layout`. */
  readonly shape: readonly number[]
  readonly type: ModelOptions['type']
  readonly layout: NonNullable<ModelOptions['layout']>
  readonly width: number
  readonly height: number
  readonly components: readonly { readonly id: string; readonly unit?: string }[]
  /** How many of the numbers have no sample in the image. */
  readonly missing: number
  /** The area covered, in full-resolution pixels of the source image. */
  readonly region: Readonly<CropOptions>
  readonly changes: readonly Change[]
}

const upper = (text: string) => `${text[0]?.toUpperCase()}${text.slice(1)}`

function isBlank(data: ModelNumbers['data']) {
  for (let i = 1; i < data.length; i++) if (data[i] !== data[0]) return false
  return true
}

const types = ['float32', 'uint8'] as const
const layouts = ['hwc', 'chw', 'nhwc', 'nchw'] as const

function oneOf<T extends string>(name: string, value: T, all: readonly T[]): T {
  if (all.includes(value)) return value
  throw invalidInput(`Set "${name}" to one of ${all.join(', ')}.`)
}

function finite(name: string, value: number, zero = true) {
  if (typeof value === 'number' && Number.isFinite(value) && (zero || value !== 0)) return value
  throw invalidInput(`Set "${name}" to a finite number${zero ? '' : ' other than 0'}.`)
}

/** One number for each component. */
function each(
  name: string,
  value: number | readonly number[],
  ids: readonly string[],
  zero?: boolean,
) {
  const list = typeof value === 'number' ? ids.map(() => value) : value
  if (!Array.isArray(list) || list.length !== ids.length)
    throw invalidInput(
      `Set "${name}" to one number${ids.length > 1 ? `, or to ${ids.length} numbers, for ${ids.join(', ')}` : ''}.${Array.isArray(list) ? ` It has ${list.length}.` : ''}`,
    )
  return Float64Array.from(list, (item: number) => finite(name, item, zero))
}

function backgroundOf(text = '#ffffff') {
  const value = Number.parseInt(checkedBackground(text).slice(1), 16)
  return [value >> 16, (value >> 8) & 255, value & 255] as const
}

/**
 * Every sample as `(sample * scale - mean) / std`, in one array for a model. It is computed with 64
 * bits and stored once, so NumPy gives the same numbers.
 */
export function modelOf(
  context: Context,
  step: Step,
  options: ModelOptions,
): EngineValue<ModelNumbers> {
  const { image, layout: place, ranges } = step
  const { width, height, channels } = image
  const type = oneOf('type', options.type, types)
  const layout = oneOf('layout', options.layout ?? 'hwc', layouts)
  // Only the alpha of a color picture says how much of the color is there.
  const alpha = image.kind === 'color' && colors(step).length < channels ? channels - 1 : -1
  const components = alpha < 0 ? step.components : colors(step)
  const depth = components.length
  const ids = components.map(({ id }) => id)
  const scale = finite('scale', options.scale ?? 1, false)
  const mean = each('mean', options.mean ?? 0, ids)
  const std = each('std', options.std ?? 1, ids, false)
  const background = backgroundOf(options.background)
  const fill = finite('missing', options.missing ?? 0)
  const instead = options.missing === undefined && type === 'float32' ? Number.NaN : fill
  const length = width * height * depth
  if (length * 4 > 2 ** 32)
    throw limitExceeded(
      `${width} x ${height} x ${depth} numbers are too many for one array. Add resize or crop before.`,
    )
  const planar = layout.endsWith('chw')
  /** From one component, column and row to the next. */
  const [across, down, between] = planar ? [1, width, width * height] : [depth, width * depth, 1]
  const inner = planar ? [depth, height, width] : [height, width, depth]
  const [black = 0, white = 255] = ranges?.[0] ?? []
  const [clear = 0, solid = 255] = ranges?.[alpha] ?? []

  return ownValue(context, {
    key: `${image.key}:model ${JSON.stringify({ ...options, type, layout })}`,
    name: 'pixels',
    needs: [],
    image,
    block: 256,
    bytes: length * (type === 'uint8' ? 1 : 4),
    begin() {
      const data = type === 'uint8' ? new Uint8Array(length) : new Float32Array(length)
      // This view rounds to the nearest number, and to the even one of two, like NumPy.
      const output = data instanceof Float32Array ? data : new Uint8ClampedArray(data.buffer)
      const clips = type === 'uint8'
      const buffer = scratch()
      let least = Number.POSITIVE_INFINITY
      let most = Number.NEGATIVE_INFINITY
      let missing = 0
      let rounded = false
      const wide = isWide(image.type)
      let clipped = 0
      let blended = 0

      /** Put the color of a component over the background. */
      function blend(tile: Tile, samples: Float64Array, channel: number) {
        const { stride, data } = tile
        const behind = black + ((white - black) * (background[channel] ?? 0)) / 255
        let changed = 0
        for (let row = 0, i = 0; row < tile.height; row++) {
          let from = row * stride + alpha
          for (let x = 0; x < tile.width; x++, i++, from += channels) {
            const share = Number(data[from])
            if (share === solid) continue
            const color = samples[i] ?? 0
            samples[i] = (color * (share - clear) + behind * (solid - share)) / (solid - clear)
            changed++
          }
        }
        blended += changed
      }

      function fillFrom(tile: Tile, channel: number) {
        const markers = components[channel]?.missing ?? []
        const { samples } = readWindow(tile, tile, { channel, missing: markers }, 0, 0, buffer)
        if (alpha >= 0) blend(tile, samples, channel)
        const middle = mean[channel] ?? 0
        const spread = std[channel] ?? 1
        let low = least
        let high = most
        for (let row = 0, i = 0; row < tile.height; row++) {
          let to = channel * between + (tile.y + row) * down + tile.x * across
          for (let x = 0; x < tile.width; x++, i++, to += across) {
            const value = ((samples[i] ?? 0) * scale - middle) / spread
            if (Number.isNaN(value)) {
              output[to] = instead
              missing++
              continue
            }
            if (value < low) low = value
            if (value > high) high = value
            if (clips && (value < -0.5 || value >= 255.5)) clipped++
            output[to] = value
            if (wide && !rounded) {
              const raw = tile.data[row * tile.stride + x * channels + channel]
              rounded =
                output[to] !== value || (typeof raw === 'bigint' && BigInt(Number(raw)) !== raw)
            }
          }
        }
        least = low
        most = high
      }

      function changes(): Change[] {
        const scaled =
          options.scale !== undefined || options.mean !== undefined || options.std !== undefined
        const found = length - missing
        const range = found ? `, from ${short(least)} to ${short(most)}` : ''
        const formula = `(sample x ${short(scale)} - mean) / std`
        return [
          ...(rounded
            ? [
                change(
                  'PRECISION_REDUCED',
                  `Some 64-bit values were rounded for ${type}. Use pixels() without a type for the original samples.`,
                ),
              ]
            : []),
          ...(blended
            ? [
                change(
                  'ALPHA_FLATTENED',
                  `${upper(percent(blended, length))} of the pixels are not solid. They were put on ${options.background ?? '#ffffff'}.`,
                ),
              ]
            : []),
          ...(scaled ? [change('VALUES_SCALED', `Each number is ${formula}${range}.`)] : []),
          ...(clipped
            ? [
                change(
                  'VALUES_CLIPPED',
                  `${upper(percent(clipped, found))} of the numbers do not fit in 0 to 255 and were cut off. They go from ${short(least)} to ${short(most)}. Set "scale" and "mean" so that they fit.`,
                ),
              ]
            : []),
          ...(missing
            ? [
                change(
                  'MISSING_SAMPLES',
                  `${count(missing)} of ${count(length)} samples are missing. They are ${Number.isNaN(instead) ? 'NaN. Set "missing" to the number that the model should get' : `${short(instead)} here`}.`,
                ),
              ]
            : []),
          ...(clips && found && !missing && isBlank(data)
            ? [
                change(
                  'BLANK_OUTPUT',
                  `Every number is ${data[0]}. The samples ${scaled ? 'became' : 'are'} ${short(least)} to ${short(most)}. Set "scale" to spread them over 0 to 255.`,
                ),
              ]
            : []),
        ]
      }

      return {
        add(tile) {
          for (let channel = 0; channel < depth; channel++) fillFrom(tile, channel)
        },
        finish: () => ({
          data,
          shape: layout.length > 3 ? [1, ...inner] : inner,
          ...{ type, layout, width, height, missing },
          components: components.map(({ id, unit }) => ({ id, ...(unit ? { unit } : {}) })),
          region: sourceArea(place, wholeArea(image)),
          changes: changes(),
        }),
      }
    },
  })
}
