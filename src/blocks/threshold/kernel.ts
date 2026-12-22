import type { Area, Tile } from '../../engine/types.ts'
import type { OperationJsonObject } from '../../operations/descriptor.ts'
import { levelOf } from '../shared/histogram.ts'
import { measured } from '../shared/measured.ts'
import { type Reading, readWindow, scratch } from '../shared/window.ts'
import { type Context, isWide, oneComponent, pixelImage, type Step, stepKey } from '../step.ts'

type Buffer = ReturnType<typeof scratch>

/** Mark samples strictly above or below a level. A missing sample is never marked. */
export function mark(
  tile: Tile,
  area: Area,
  reading: Reading,
  above: boolean,
  level: number,
  output: ArrayLike<number> & { [index: number]: number },
  buffer: Buffer,
) {
  const { samples } = readWindow(tile, area, reading, 0, 0, buffer)
  if (above) for (let i = 0; i < samples.length; i++) output[i] = (samples[i] ?? 0) > level ? 1 : 0
  else for (let i = 0; i < samples.length; i++) output[i] = (samples[i] ?? 0) < level ? 1 : 0
}

/** The same for 64-bit whole numbers, which are compared without rounding. */
export function markWide(
  { data, channels, stride }: Tile,
  { width, height }: Area,
  { channel, missing }: Reading,
  above: boolean,
  level: number,
  output: { [index: number]: number },
) {
  for (let row = 0, i = 0; row < height; row++)
    for (let x = 0, at = row * stride + channel; x < width; x++, at += channels, i++) {
      const sample = data[at] ?? 0
      const passes = above ? sample > level : sample < level
      output[i] = passes && !missing.includes(sample) ? 1 : 0
    }
}

export function connect(input: Step, values: OperationJsonObject, context: Context): Step {
  const chosen = measured(input, values, context)
  const { image, channel, missing } = chosen
  const above = values.above !== undefined
  const parameter = above ? 'above' : 'below'
  const wanted = values[parameter]
  const level = typeof wanted === 'number' ? undefined : levelOf(context, chosen, !above)
  const reading = { channel, missing }
  const wide = isWide(image.type)
  const buffer = scratch()
  const mask = pixelImage(
    context,
    image,
    {
      key: stepKey(input, context, values),
      type: 'uint8',
      kind: 'mask',
      values: level ? [level] : [],
      scratch: wide ? 0 : 8,
    },
    (tile, area, output, [found]) => {
      const value = Number(level ? found : wanted)
      if (wide) markWide(tile, area, reading, above, value, output)
      else mark(tile, area, reading, above, value, output, buffer)
    },
  )
  const component = { id: 'mask', kind: 'scalar', missing: [] } as const
  const step = oneComponent(chosen.step, mask, component, [0, 1])
  if (!level) return step
  return {
    ...step,
    automatic: [...step.automatic, { step: context.step, parameter, value: level }],
  }
}
