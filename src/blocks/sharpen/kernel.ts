import type { SampleType } from '../../engine/types.ts'
import type { OperationJsonObject } from '../../operations/descriptor.ts'
import { blur, blurKernels } from '../blur/kernel.ts'
import { opaque } from '../shared/histogram.ts'
import { digitsNote } from '../shared/measured.ts'
import { skippedNote } from '../shared/reach.ts'
import { readWindow, scratch } from '../shared/window.ts'
import {
  type Context,
  filteredOutput,
  pixelImage,
  type Step,
  stepKey,
  withoutObjects,
} from '../step.ts'

const small = /^u?int(?:8|16)$/u

/** Add `amount` times the difference from a blurred copy, to each channel on its own. */
export function connect(input: Step, values: OperationJsonObject, context: Context): Step {
  const { image, components, layout, notes } = input
  const { type, channels } = image
  const amount = Number(values.amount)
  const sigma = Number(values.sigma)
  const kernels = blurKernels(layout, sigma)
  if (kernels.every(({ length }) => length === 1))
    return { ...input, notes: [...notes, skippedNote(context, 'sigma', sigma)] }
  const [across = new Float64Array(1), down = across] = kernels
  const color = image.kind === 'color'
  const float: SampleType = small.test(type) || type === 'float32' ? 'float32' : 'float64'
  // Colors stay between black and white. Measured values have no such limits.
  const [black, white] = color ? opaque(type) : [-Infinity, Infinity]
  const whole = color && !type.startsWith('float')
  const reachX = across.length - 1
  const reachY = down.length - 1
  const [read, work, smooth] = [scratch(), scratch(), scratch()]
  const { ranges, ...rest } = withoutObjects(input)
  return {
    ...rest,
    ...(ranges && color ? { ranges } : {}),
    components: color ? components : components.map((item) => ({ ...item, missing: [] })),
    notes: [...notes, ...digitsNote(image, context)],
    image: pixelImage(
      context,
      image,
      {
        key: stepKey(input, context, values),
        type: color ? type : float,
        ...filteredOutput(image),
        kind: color ? 'color' : 'values',
        channels,
        keep: true,
        reach: [reachX, reachY],
        scratch: 48,
      },
      (tile, area, output) => {
        const { width, height } = area
        const blurred = smooth(width * height)
        for (const [channel, { kind, missing }] of components.entries()) {
          const stored = (area.y - tile.y) * tile.stride + (area.x - tile.x) * channels + channel
          const window = readWindow(tile, area, { channel, missing }, reachX, reachY, read)
          const { samples, stride, start } = window
          const change = kind === 'alpha' ? 0 : amount
          if (change) blur(window, across, down, blurred, work)
          for (let row = 0, i = 0, to = channel; row < height; row++)
            for (let x = 0; x < width; x++, i++, to += channels) {
              const value = samples[start + row * stride + x] ?? 0
              const made = change ? value + change * (value - (blurred[i] ?? 0)) : value
              // A marker of a missing sample stays as it is.
              if (whole && Number.isNaN(made))
                output[to] = Number(tile.data[stored + row * tile.stride + x * channels])
              else output[to] = Math.max(black, Math.min(white, whole ? Math.round(made) : made))
            }
        }
      },
    ),
  }
}
