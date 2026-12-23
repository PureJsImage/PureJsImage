import type { SampleType } from '../../engine/types.ts'
import { invalidInput } from '../../errors.ts'
import type { OperationJsonObject } from '../../operations/descriptor.ts'
import { Finding } from '../shared/findings.ts'
import { binEnd, bins, Histogram, histogramOf, opaque, percentile } from '../shared/histogram.ts'
import { digitsNote } from '../shared/measured.ts'
import { absolute, readWindow, scratch } from '../shared/window.ts'
import { count, short } from '../shared/words.ts'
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

/** The new values of the lowest and of the highest sample in every bin of a histogram. */
class Curve {
  readonly origin: number | bigint
  readonly first: number
  readonly width: number
  readonly values: Float64Array
  /** How many samples have only an estimate, and the most that one of them can be off. */
  readonly rough: number
  readonly off: number
  constructor(
    { origin, first, width }: Histogram,
    values: Float64Array,
    rough: number,
    off: number,
  ) {
    this.origin = origin
    this.first = first
    this.width = width
    this.values = values
    this.rough = rough
    this.off = off
  }
}

/** True when a bin holds nothing but copies of its upper end, as with whole numbers. */
const isExact = (histogram: Histogram, bin: number) =>
  (histogram.sums[bin] ?? 0) === (histogram.counts[bin] ?? 0) * binEnd(histogram, bin)

/**
 * The value that has the same share of samples below it in the other image. Between two values of
 * the other image it follows a straight line, so whole numbers get the exact answer. So does a
 * sample that is alone in its bin, as most far ones are.
 */
function curveOf(from: Histogram, to: Histogram, scale: number) {
  const values = new Float64Array(2 * bins)
  const mean = (bin: number) => (to.sums[bin] ?? 0) / (to.counts[bin] ?? 1)
  let bin = 0
  while (bin < bins - 1 && !to.counts[bin]) bin++
  // The last bin that is passed, and the one that `bin` stands for.
  let low = mean(bin)
  let below = 0
  let high = low
  let counted = to.counts[bin] ?? 0
  let above = counted / to.total
  const valueAt = (share: number) => {
    while (above < share && counted < to.total) {
      bin++
      const here = to.counts[bin] ?? 0
      if (!here) continue
      counted += here
      ;[low, below, high, above] = [high, above, mean(bin), counted / to.total]
    }
    const part = above > below ? Math.max(0, (share - below) / (above - below)) : 1
    return absolute(to.origin, share >= above ? high : low + (high - low) * part) * scale
  }
  // A hundredth of what separates the usual values cannot be seen.
  const limit = ((percentile(to, 99) - percentile(to, 1)) * scale) / 100
  const step = to.counts.every((_, i) => isExact(to, i)) ? 0 : to.width * scale
  let passed = 0
  let rough = 0
  let off = 0
  for (let i = 0; i < bins; i++) {
    const here = from.counts[i] ?? 0
    if (!here) continue
    values[2 * i] = valueAt((passed + 1) / from.total)
    passed += here
    values[2 * i + 1] = valueAt(passed / from.total)
    const spread = isExact(from, i) ? 0 : (values[2 * i + 1] ?? 0) - (values[2 * i] ?? 0)
    if (spread + step <= limit) continue
    rough += here
    off = Math.max(off, spread + step)
  }
  return new Curve(from, values, rough, off)
}

/** Samples of one bin get new values between those of its lowest and its highest one. */
function roughness({ step, block }: Context, curves: readonly Curve[]) {
  const rough = curves.reduce((sum, curve) => sum + curve.rough, 0)
  const off = Math.max(...curves.map((curve) => curve.off))
  const text = `Step ${step} (${block}): the new values of ${count(rough)} samples are estimates and can be off by up to ${short(off)}. This happens when a few samples are far brighter or darker than the others.`
  return new Finding('', rough ? [{ kind: 'rough', text }] : [])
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
      16 * bins,
    )
  })
  const float: SampleType = small.test(type) || type === 'float32' ? 'float32' : 'float64'
  const whole = color && !type.startsWith('float')
  const buffer = scratch()
  const { ranges, ...rest } = withoutObjects(input)
  const exact = small.test(type) && small.test(other.image.type)
  const rough = derived(context, `${key}:rough`, curves, (made) =>
    roughness(
      context,
      made.map((curve) => given(curve, Curve)),
    ),
  )
  return {
    ...rest,
    ...(exact
      ? {}
      : {
          counted: [
            ...(input.counted ?? []),
            { step: context.step, value: ({ makes }) => (curves.some(makes) ? rough : undefined) },
          ],
        }),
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
          const curve = channel < own.length ? given(made[channel], Curve) : undefined
          const { samples } = readWindow(
            tile,
            area,
            { channel, missing },
            0,
            0,
            buffer,
            curve?.origin,
          )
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
              const low = curve.values[2 * bin] ?? 0
              const high = curve.values[2 * bin + 1] ?? 0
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
