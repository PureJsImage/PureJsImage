import type { SampleType } from '../../engine/types.ts'
import { invalidInput } from '../../errors.ts'
import type { OperationJsonObject } from '../../operations/descriptor.ts'
import { bins, Histogram, histogramOf, opaque } from '../shared/histogram.ts'
import { digitsNote } from '../shared/measured.ts'
import { readWindow, scratch } from '../shared/window.ts'
import {
  type Context,
  colors,
  derived,
  given,
  kindNames,
  pixelImage,
  type Step,
  stepKey,
  withoutObjects,
} from '../step.ts'

/** The new value at the lower end of every bin of a histogram, and at the upper end of the last. */
class Curve {
  readonly first: number
  readonly width: number
  readonly values: Float64Array
  constructor(first: number, width: number, values: Float64Array) {
    this.first = first
    this.width = width
    this.values = values
  }
}

/**
 * The value that has the same share of samples below it in the other image. Between two values of
 * the other image it follows a straight line, so whole numbers get the exact answer.
 */
function curveOf(from: Histogram, to: Histogram, scale: number) {
  const values = new Float64Array(bins + 1)
  const mean = (bin: number) => (to.sums[bin] ?? 0) / (to.counts[bin] ?? 1)
  let bin = 0
  while (bin < bins - 1 && !to.counts[bin]) bin++
  // The last bin that is passed, and the one that `bin` stands for.
  let low = mean(bin)
  let below = 0
  let high = low
  let above = (to.counts[bin] ?? 0) / to.total
  let counted = to.counts[bin] ?? 0
  let count = 0
  values[0] = low * scale
  for (let i = 0; i < bins; i++) {
    count += from.counts[i] ?? 0
    const share = count / from.total
    while (above < share && counted < to.total) {
      bin++
      const here = to.counts[bin] ?? 0
      if (!here) continue
      counted += here
      ;[low, below, high, above] = [high, above, mean(bin), counted / to.total]
    }
    const part = above > below ? Math.max(0, (share - below) / (above - below)) : 1
    values[i + 1] = (share >= above ? high : low + (high - low) * part) * scale
  }
  return new Curve(from.first, from.width, values)
}

const small = /^u?int(?:8|16)$/u

/** Give each channel the histogram of the same channel in another image. */
export function connect(input: Step, values: OperationJsonObject, context: Context): Step {
  const other = context.others?.get('with')
  if (!other) throw invalidInput('Set "with" to an image.')
  const { image, components, notes } = input
  const { type, channels, kind } = image
  const own = colors(input)
  const wanted = colors(other)
  if (own.length !== wanted.length || kind !== other.image.kind) {
    const describe = (count: number, step: Step) =>
      `${kindNames[step.image.kind]} with ${count} ${count === 1 ? 'channel' : 'channels'}`
    throw invalidInput(
      `This image holds ${describe(own.length, input)}, and "with" holds ${describe(wanted.length, other)}. Use gray or component on one of them.`,
    )
  }
  const color = kind === 'color'
  const [, white] = opaque(type)
  // Colors of 8 and of 16 bits have another white.
  const scale = color ? white / opaque(other.image.type)[1] : 1
  const key = stepKey(input, context, values)
  const curves = own.map(({ missing }, channel) => {
    const theirs = { channel, missing: wanted[channel]?.missing ?? [] }
    return derived(
      context,
      `${key}:curve ${channel}`,
      [
        histogramOf(context, image, [{ channel, missing }]),
        histogramOf(context, other.image, [theirs]),
      ],
      ([from, to]) => curveOf(given(from, Histogram), given(to, Histogram), scale),
      8 * (bins + 1),
    )
  })
  const float: SampleType = small.test(type) || type === 'float32' ? 'float32' : 'float64'
  const whole = color && !type.startsWith('float')
  const buffer = scratch()
  const { ranges, ...rest } = withoutObjects(input)
  return {
    ...rest,
    ...(ranges && color ? { ranges } : {}),
    components: color
      ? components
      : components.map(({ conversion: _own, ...item }, channel) => {
          // The samples now follow those of the other image, so they stand for its values.
          const { conversion } = wanted[channel] ?? {}
          return { ...item, missing: [], ...(conversion ? { conversion } : {}) }
        }),
    notes: [...notes, ...digitsNote(image, context)],
    image: pixelImage(
      context,
      image,
      {
        key,
        type: color ? type : float,
        kind,
        channels,
        keep: false,
        values: curves,
        scratch: 8,
      },
      (tile, area, output, made) => {
        const { width, height } = area
        for (const [channel, { missing }] of components.entries()) {
          const { samples } = readWindow(tile, area, { channel, missing }, 0, 0, buffer)
          const curve = channel < own.length ? given(made[channel], Curve) : undefined
          for (let row = 0, i = 0, to = channel; row < height; row++) {
            let from = row * tile.stride + channel
            for (let x = 0; x < width; x++, i++, to += channels, from += channels) {
              const value = samples[i] ?? 0
              if (!curve || Number.isNaN(value)) {
                output[to] = whole ? Number(tile.data[from]) : value
                continue
              }
              const at = value / curve.width - curve.first
              const bin = Math.max(0, Math.ceil(at) - 1)
              const low = curve.values[bin] ?? 0
              const high = curve.values[bin + 1] ?? 0
              const part = at - bin
              const result = part === 1 ? high : low + (high - low) * part
              output[to] = whole ? Math.round(result) : result
            }
          }
        }
      },
    ),
  }
}
